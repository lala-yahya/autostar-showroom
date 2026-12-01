'use strict';
const express = require('express');
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { db, now, ready } = require('./db');
const { hashPassword, verifyPassword, sha256, randomToken } = require('./auth');
const { sendMail, OWNER_EMAIL, mailEnabled } = require('./mailer');
const V = require('./views');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');

/* ---------- security headers ---------- */
app.use(async (req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; " +
    "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d', index: false }));

/* ---------- cookies ---------- */
function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, opts = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (opts.httpOnly) bits.push('HttpOnly');
  if (opts.secure) bits.push('Secure');
  if (opts.maxAge) bits.push(`Max-Age=${opts.maxAge}`);
  res.append('Set-Cookie', bits.join('; '));
}

const secureCookies = () => IS_PROD || process.env.COOKIE_SECURE === '1';

/* ---------- sessions + csrf ---------- */
const SESSION_DAYS = 7;
async function loadSession(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  req.cookies = cookies;
  req.user = null;
  req.sessionId = null;

  if (!cookies.csrf || cookies.csrf.length < 20) {
    const fresh = randomToken(24);
    setCookie(res, 'csrf', fresh, { maxAge: 60 * 60 * 24 * 30, secure: secureCookies() });
    req.csrf = fresh;
  } else {
    req.csrf = cookies.csrf;
  }

  if (cookies.sid) {
    const id = sha256(cookies.sid);
    const row = await db.prepare(`SELECT s.id AS sid, s.expires_at, u.id, u.email, u.name, u.phone, u.role
                            FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(id);
    if (row && new Date(row.expires_at) > new Date()) {
      req.user = { id: row.id, email: row.email, name: row.name, phone: row.phone, role: row.role };
      req.sessionId = row.sid;
      const daysLeft = (new Date(row.expires_at) - Date.now()) / 86400000;
      if (daysLeft < 3) {
        const exp = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
        await db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(exp, id);
        setCookie(res, 'sid', cookies.sid, { httpOnly: true, maxAge: SESSION_DAYS * 86400, secure: secureCookies() });
      }
    } else if (row) {
      await db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      setCookie(res, 'sid', '', { httpOnly: true, maxAge: 0, secure: secureCookies() });
    }
  }
  next();
}

function csrfValid(req) {
  const sent = req.body && req.body._csrf;
  const cookie = req.csrf;
  const site = req.get('sec-fetch-site');
  if (site === 'cross-site') return false;
  return Boolean(sent && cookie && sent.length === cookie.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(cookie)));
}
function denyCsrf(req, res) {
  return res.status(403).send(V.layout({ title: 'طلب مرفوض', user: req.user, body: V.errorPage({ code: 403, message: 'الطلب مرفوض لأسباب أمنية. حدّث الصفحة وجرّب تاني.' }) }));
}
function checkCsrf(req, res, next) {
  if (req.method !== 'POST') return next();
  // multipart bodies are parsed by multer inside the route, so CSRF is checked there
  if (String(req.get('content-type') || '').startsWith('multipart/form-data')) return next();
  if (!csrfValid(req)) return denyCsrf(req, res);
  next();
}
app.use(loadSession, checkCsrf);

/* ---------- rate limiting ---------- */
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRIES = 8;
function tooManyTries(ip) {
  const rec = attempts.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) { attempts.delete(ip); return false; }
  return rec.count >= MAX_TRIES;
}
function noteTry(ip) {
  const rec = attempts.get(ip);
  if (!rec || Date.now() > rec.resetAt) attempts.set(ip, { count: 1, resetAt: Date.now() + WINDOW_MS });
  else rec.count += 1;
}

/* ---------- helpers ---------- */
const flash = (req) => (V.FLASH[req.query.m] || '');
const clientIp = (req) => req.ip || req.socket.remoteAddress || '';
const uaOf = (req) => String(req.get('user-agent') || '').slice(0, 180);
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : null);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || ''));

async function logLogin({ userId, email, kind, ok, req }) {
  await db.prepare('INSERT INTO login_events (user_id,email,kind,ok,ip,ua,at) VALUES (?,?,?,?,?,?,?)')
    .run(userId || null, email, kind, ok ? 1 : 0, clientIp(req), uaOf(req), now());
}

function requireUser(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (req.user.role !== 'admin') return res.status(403).send(V.layout({ title: 'ممنوع', user: req.user, body: V.errorPage({ code: 403, message: 'الصفحة دي للمدير بس.' }) }));
  next();
}

const carSelect = 'SELECT * FROM cars';
async function stats() {
  const one = async (sql, ...a) => Number(Object.values((await db.prepare(sql).get(...a)) || {})[0] || 0);
  return {
    cars: await one("SELECT COUNT(*) FROM cars WHERE status='available'"),
    requests: await one('SELECT COUNT(*) FROM requests'),
    customers: await one("SELECT COUNT(*) FROM users WHERE role='customer'"),
    newRequests: await one("SELECT COUNT(*) FROM requests WHERE status='new'"),
    loginsToday: await one("SELECT COUNT(*) FROM login_events WHERE ok=1 AND at >= ?", new Date(Date.now() - 86400000).toISOString())
  };
}

/* ---------- public ---------- */
app.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const brand = String(req.query.brand || '').trim().slice(0, 40);
  const type = String(req.query.type || '').trim().slice(0, 20);
  const max = Number(req.query.max) || 0;

  const where = ["status = 'available'"];
  const args = [];
  if (q) { where.push('(brand LIKE ? OR model LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (brand) { where.push('brand = ?'); args.push(brand); }
  if (type) { where.push('type = ?'); args.push(type); }
  if (max > 0) { where.push('price <= ?'); args.push(max); }

  const cars = await db.prepare(`${carSelect} WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 60`).all(...args);
  const brands = (await db.prepare('SELECT DISTINCT brand FROM cars ORDER BY brand').all()).map((r) => r.brand);
  const types = (await db.prepare('SELECT DISTINCT type FROM cars ORDER BY type').all()).map((r) => r.type);

  res.send(V.layout({
    title: 'معرض السيارات', user: req.user, active: 'home', flash: flash(req),
    body: V.home({ cars, f: { q, brand, type, max }, brands, types, stats: await stats() })
  }));
});

app.get('/cars/:id', async (req, res, next) => {
  const car = await db.prepare('SELECT * FROM cars WHERE id = ?').get(Number(req.params.id));
  if (!car) return next();
  res.send(V.layout({ title: `${car.brand} ${car.model}`, user: req.user, active: 'home', body: V.carDetail({ car, user: req.user }) }));
});

/* ---------- auth ---------- */
app.get('/register', async (req, res) => {
  if (req.user) return res.redirect('/');
  res.send(V.layout({ title: 'حساب جديد', user: null, body: V.authPage({ mode: 'register', next: safeNext(req.query.next) || '', csrf: req.csrf }) }));
});

app.post('/register', async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 120);
  const phone = String(req.body.phone || '').trim().slice(0, 20);
  const password = String(req.body.password || '');
  const fail = (msg) => res.status(400).send(V.layout({ title: 'حساب جديد', user: null, body: V.authPage({ mode: 'register', error: msg, csrf: req.csrf }) }));

  if (name.length < 2) return fail('اكتب اسمك.');
  if (!validEmail(email)) return fail('الإيميل مش صحيح.');
  if (password.length < 8) return fail('كلمة السر لازم ٨ حروف على الأقل.');

  const exists = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) return fail('الإيميل ده مسجل قبل كده. جرّب تدخل.');

  const info = await db.prepare('INSERT INTO users (email,name,phone,password_hash,role,created_at) VALUES (?,?,?,?,?,?)')
    .run(email, name, phone, hashPassword(password), 'customer', now());
  const userId = Number(info.lastInsertRowid);
  await logLogin({ userId, email, kind: 'signup', ok: true, req });

  sendMail({
    subject: `حساب جديد على أوتو ستار: ${email}`,
    title: 'عميل جديد سجّل على الموقع',
    rows: [['الاسم', V.esc(name)], ['الإيميل', V.esc(email)], ['الموبايل', V.esc(phone || '—')], ['الوقت', V.dt(now())], ['IP', V.esc(clientIp(req))], ['المتصفح', V.esc(uaOf(req))]]
  }).catch(() => {});

  const token = randomToken(32);
  await db.prepare('INSERT INTO sessions (id,user_id,created_at,expires_at,ip,ua) VALUES (?,?,?,?,?,?)')
    .run(sha256(token), userId, now(), new Date(Date.now() + SESSION_DAYS * 86400000).toISOString(), clientIp(req), uaOf(req));
  setCookie(res, 'sid', token, { httpOnly: true, maxAge: SESSION_DAYS * 86400, secure: secureCookies() });
  res.redirect('/?m=signup');
});

app.get('/login', async (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/');
  res.send(V.layout({ title: 'تسجيل الدخول', user: null, body: V.authPage({ mode: 'login', next: safeNext(req.query.next) || '', csrf: req.csrf }) }));
});

app.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 120);
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);
  const ip = clientIp(req);
  const fail = async (msg) => {
    await logLogin({ email, kind: 'login', ok: false, req });
    res.status(401).send(V.layout({ title: 'تسجيل الدخول', user: null, body: V.authPage({ mode: 'login', error: msg, next: next || '', csrf: req.csrf }) }));
  };

  if (tooManyTries(ip)) return fail('محاولات كتير غلط. استنى ربع ساعة وجرّب تاني.');
  const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    noteTry(ip);
    return fail('الإيميل أو كلمة السر غلط.');
  }

  attempts.delete(ip);
  const token = randomToken(32);
  await db.prepare('INSERT INTO sessions (id,user_id,created_at,expires_at,ip,ua) VALUES (?,?,?,?,?,?)')
    .run(sha256(token), user.id, now(), new Date(Date.now() + SESSION_DAYS * 86400000).toISOString(), ip, uaOf(req));
  setCookie(res, 'sid', token, { httpOnly: true, maxAge: SESSION_DAYS * 86400, secure: secureCookies() });
  await logLogin({ userId: user.id, email, kind: 'login', ok: true, req });

  sendMail({
    subject: `دخول جديد لحسابك: ${email}`,
    title: 'فيه دخول جديد على حسابك',
    rows: [['الإيميل', V.esc(email)], ['الصلاحية', user.role === 'admin' ? 'مدير المعرض' : 'عميل'], ['الوقت', V.dt(now())], ['IP', V.esc(ip)], ['المتصفح', V.esc(uaOf(req))]]
  }).catch(() => {});

  res.redirect(next || (user.role === 'admin' ? '/admin' : '/?m=login'));
});

app.post('/logout', async (req, res) => {
  if (req.sessionId) await db.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionId);
  setCookie(res, 'sid', '', { httpOnly: true, maxAge: 0, secure: secureCookies() });
  res.redirect('/?m=logout');
});

/* ---------- customer requests (chat) ---------- */
app.get('/requests/new', requireUser, async (req, res) => {
  const car = req.query.car ? await db.prepare('SELECT * FROM cars WHERE id = ?').get(Number(req.query.car)) : null;
  res.send(V.layout({ title: 'اطلب عربية', user: req.user, active: 'request', body: V.newRequest({ user: req.user, car, csrf: req.csrf }) }));
});

app.post('/requests', requireUser, async (req, res) => {
  const subject = String(req.body.subject || '').trim().slice(0, 120);
  const body = String(req.body.body || '').trim().slice(0, 2000);
  const carId = req.body.car_id ? Number(req.body.car_id) : null;
  if (subject.length < 3 || body.length < 5) return res.redirect('/requests/new');

  const t = now();
  const info = await db.prepare('INSERT INTO requests (user_id,car_id,subject,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run(req.user.id, carId, subject, 'new', t, t);
  const reqId = Number(info.lastInsertRowid);
  await db.prepare('INSERT INTO messages (request_id,sender_role,sender_name,body,created_at) VALUES (?,?,?,?,?)')
    .run(reqId, 'customer', req.user.name, body, t);

  sendMail({
    subject: `طلب عربية جديد: ${subject}`,
    title: 'عميل بيدور على عربية',
    rows: [['العميل', V.esc(req.user.name)], ['الإيميل', V.esc(req.user.email)], ['الموبايل', V.esc(req.user.phone || '—')], ['الطلب', V.esc(subject)], ['التفاصيل', V.esc(body)], ['رقم الطلب', `#${reqId}`], ['الوقت', V.dt(t)]]
  }).catch(() => {});

  res.redirect(`/requests/${reqId}?m=request`);
});

async function loadThread(req, res, next) {
  const request = await db.prepare(`SELECT r.*, u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
                              FROM requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?`).get(Number(req.params.id));
  if (!request) return next();
  const isAdmin = req.user && req.user.role === 'admin';
  if (!isAdmin && (!req.user || request.user_id !== req.user.id)) {
    return res.status(403).send(V.layout({ title: 'ممنوع', user: req.user, body: V.errorPage({ code: 403, message: 'الطلب ده مش بتاعك.' }) }));
  }
  req.request = request; req.isAdmin = isAdmin;
  next();
}

async function threadPage(req, res) {
  const messages = await db.prepare('SELECT * FROM messages WHERE request_id = ? ORDER BY id').all(req.request.id);
  res.send(V.layout({
    title: `طلب #${req.request.id}`, user: req.user, active: req.isAdmin ? 'admin' : 'mine',
    flash: flash(req), body: V.thread({ request: req.request, messages, viewer: { csrf: req.csrf }, isAdmin: req.isAdmin })
  }));
}
app.get('/requests/:id', requireUser, loadThread, threadPage);
app.get('/admin/requests/:id', requireAdmin, loadThread, threadPage);

app.post('/requests/:id/messages', requireUser, loadThread, async (req, res) => {
  const body = String(req.body.body || '').trim().slice(0, 2000);
  if (body.length < 1) return res.redirect(`/requests/${req.request.id}`);
  if (req.request.status === 'closed' && !req.isAdmin) return res.redirect(`/requests/${req.request.id}`);
  const t = now();
  const role = req.isAdmin ? 'admin' : 'customer';
  await db.prepare('INSERT INTO messages (request_id,sender_role,sender_name,body,created_at) VALUES (?,?,?,?,?)')
    .run(req.request.id, role, req.isAdmin ? 'فريق المعرض' : req.user.name, body, t);
  await db.prepare("UPDATE requests SET updated_at = ?, status = CASE WHEN status = 'new' THEN 'open' ELSE status END WHERE id = ?")
    .run(t, req.request.id);

  if (role === 'customer') {
    sendMail({
      subject: `رسالة جديدة من ${req.request.customer_name} — طلب #${req.request.id}`,
      title: 'رسالة جديدة من عميل',
      rows: [['العميل', V.esc(req.request.customer_name)], ['الطلب', V.esc(req.request.subject)], ['الرسالة', V.esc(body)], ['الوقت', V.dt(t)]]
    }).catch(() => {});
  }
  res.redirect(`${req.isAdmin ? '/admin/requests' : '/requests'}/${req.request.id}`);
});


/* ---------- customers chat (one shared room) ---------- */
const chatHits = new Map();
function chatRateOk(userId) {
  const t = Date.now();
  const arr = (chatHits.get(userId) || []).filter((x) => t - x < 60000);
  if (arr.length >= 12) { chatHits.set(userId, arr); return false; }
  arr.push(t); chatHits.set(userId, arr);
  return true;
}
const CHAT_SELECT = 'SELECT id, user_id, sender_name, is_admin, body, created_at FROM chat_posts';
app.get('/chat', requireUser, async (req, res) => {
  const rows = await db.prepare(`${CHAT_SELECT} ORDER BY id DESC LIMIT 80`).all();
  res.set('Cache-Control', 'no-store');
  res.send(V.layout({ title: 'شات العملاء', user: req.user, active: 'chat', body: V.chatPage({ posts: rows.reverse(), viewer: { id: req.user.id, csrf: req.csrf }, isAdmin: req.user.role === 'admin' }) }));
});
app.get('/chat/new', requireUser, async (req, res) => {
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  const rows = await db.prepare(`${CHAT_SELECT} WHERE id > ? ORDER BY id ASC LIMIT 100`).all(after);
  res.set('Cache-Control', 'no-store');
  res.json({ html: rows.map((m) => V.chatBubble(m, req.user.id)).join(''), last: rows.length ? Number(rows[rows.length - 1].id) : after });
});
app.post('/chat', requireUser, async (req, res) => {
  const body = String(req.body.body || '').trim().slice(0, 500);
  const wantsJson = req.get('x-requested-with') === 'fetch';
  if (!body) return wantsJson ? res.status(400).json({ error: 'empty' }) : res.redirect('/chat');
  if (!chatRateOk(req.user.id)) return wantsJson ? res.status(429).json({ error: 'slow' }) : res.redirect('/chat');
  const isAdmin = req.user.role === 'admin';
  await db.prepare('INSERT INTO chat_posts (user_id,sender_name,is_admin,body,created_at) VALUES (?,?,?,?,?)')
    .run(req.user.id, isAdmin ? 'فريق المعرض' : req.user.name, isAdmin ? 1 : 0, body, now());
  return wantsJson ? res.json({ ok: true }) : res.redirect('/chat');
});

app.get('/account/requests', requireUser, async (req, res) => {
  const requests = await db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM messages m WHERE m.request_id = r.id) AS msg_count
                               FROM requests r WHERE r.user_id = ? ORDER BY r.updated_at DESC`).all(req.user.id);
  res.send(V.layout({ title: 'طلباتي', user: req.user, active: 'mine', flash: flash(req), body: V.myRequests({ requests }) }));
});

/* ---------- admin ---------- */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype))
});

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

app.get('/admin', requireAdmin, async (req, res) => {
  const latestRequests = await db.prepare(`SELECT r.*, u.name AS customer_name FROM requests r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 5`).all();
  const latestLogins = await db.prepare('SELECT * FROM login_events ORDER BY id DESC LIMIT 5').all();
  res.send(V.layout({
    title: 'لوحة الإدارة', user: req.user, active: 'admin', wide: true,
    body: V.adminShell({ section: 'dash', user: req.user, csrf: req.csrf, body: V.adminDash({ stats: await stats(), latestRequests, latestLogins, mailEnabled: mailEnabled() }) })
  }));
});

app.get('/admin/cars', requireAdmin, async (req, res) => {
  const cars = await db.prepare('SELECT * FROM cars ORDER BY id DESC').all();
  res.send(V.layout({
    title: 'إدارة العربيات', user: req.user, active: 'admin', wide: true, flash: flash(req),
    body: V.adminShell({ section: 'cars', user: req.user, csrf: req.csrf, body: V.adminCars({ cars, csrf: req.csrf }) })
  }));
});

app.post('/admin/cars', requireAdmin, async (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) return res.status(400).send(V.layout({ title: 'صورة مرفوضة', user: req.user, body: V.errorPage({ code: 400, message: 'الصورة كبيرة أو نوعها مش مسموح (JPG/PNG/WebP، أقصى ٣ ميجا).' }) }));
    if (!csrfValid(req)) return denyCsrf(req, res);
    next();
  });
}, async (req, res) => {
  const f = req.body;
  const brand = String(f.brand || '').trim().slice(0, 40);
  const model = String(f.model || '').trim().slice(0, 60);
  const year = Math.min(Math.max(Number(f.year) || 2024, 1950), 2030);
  const priceV = Math.max(Number(f.price) || 0, 1);
  if (!brand || !model) return res.redirect('/admin/cars');

  let image = 'toyota-corolla.jpg';
  const ext = sniffImage(req.file && req.file.buffer);
  if (ext) {
    image = `upload-${randomToken(9)}.${ext}`;
    fs.writeFileSync(path.join(__dirname, 'public', 'cars', image), req.file.buffer);
  }

  await db.prepare(`INSERT INTO cars (brand,model,year,price,km,type,transmission,fuel,color,description,image,status,created_at,created_by)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,'available',?,?)`)
    .run(brand, model, year, priceV, Math.max(Number(f.km) || 0, 0),
      String(f.type || 'سيدان').slice(0, 20), String(f.transmission || 'أوتوماتيك').slice(0, 20),
      String(f.fuel || 'بنزين').slice(0, 20), String(f.color || '').slice(0, 30),
      String(f.description || '').slice(0, 600), image, now(), req.user.id);

  res.redirect('/admin/cars?m=car_added');
});

app.post('/admin/cars/:id/delete', requireAdmin, async (req, res) => {
  const car = await db.prepare('SELECT * FROM cars WHERE id = ?').get(Number(req.params.id));
  if (car) {
    await db.prepare('DELETE FROM cars WHERE id = ?').run(car.id);
    if (car.image.startsWith('upload-')) {
      const p = path.join(__dirname, 'public', 'cars', car.image);
      if (p.startsWith(path.join(__dirname, 'public', 'cars')) && fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
  res.redirect('/admin/cars?m=car_deleted');
});

app.get('/admin/requests', requireAdmin, async (req, res) => {
  const requests = await db.prepare(`SELECT r.*, u.name AS customer_name, u.email AS customer_email,
    (SELECT COUNT(*) FROM messages m WHERE m.request_id = r.id) AS msg_count
    FROM requests r JOIN users u ON u.id = r.user_id ORDER BY r.updated_at DESC`).all();
  res.send(V.layout({
    title: 'طلبات العملاء', user: req.user, active: 'admin', wide: true,
    body: V.adminShell({ section: 'reqs', user: req.user, csrf: req.csrf, body: V.adminRequests({ requests }) })
  }));
});

app.post('/admin/requests/:id/status', requireAdmin, async (req, res) => {
  const status = req.body.status === 'closed' ? 'closed' : 'open';
  await db.prepare('UPDATE requests SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), Number(req.params.id));
  res.redirect(`/admin/requests/${Number(req.params.id)}?m=${status === 'closed' ? 'closed' : 'opened'}`);
});

const resetTokens = new Map();
app.get('/admin/users', requireAdmin, async (req, res) => {
  const users = await db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id) AS req_count
                            FROM users u WHERE u.role = 'customer' ORDER BY u.id DESC`).all();
  let temp = null;
  const tok = req.query.r;
  if (tok && resetTokens.has(tok)) {
    const rec = resetTokens.get(tok);
    resetTokens.delete(tok);
    temp = { email: rec.email, password: rec.password, csrf: req.csrf };
  }
  res.send(V.layout({
    title: 'العملاء', user: req.user, active: 'admin', wide: true,
    body: V.adminShell({ section: 'users', user: req.user, csrf: req.csrf, body: V.adminUsers({ users, temp, csrf: req.csrf }) })
  }));
});

app.post('/admin/users/:id/reset', requireAdmin, async (req, res) => {
  const user = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'customer'").get(Number(req.params.id));
  if (!user) return res.redirect('/admin/users');
  const password = randomToken(9).replace(/[^A-Za-z0-9]/g, '').slice(0, 10) + Math.floor(10 + Math.random() * 89);
  await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  const tok = randomToken(12);
  resetTokens.set(tok, { email: user.email, password });
  await logLogin({ userId: user.id, email: user.email, kind: 'reset', ok: true, req });
  res.redirect('/admin/users?r=' + encodeURIComponent(tok));
});

app.get('/admin/logins', requireAdmin, async (req, res) => {
  const events = await db.prepare('SELECT * FROM login_events ORDER BY id DESC LIMIT 200').all();
  res.send(V.layout({
    title: 'إشعارات الدخول', user: req.user, active: 'admin', wide: true,
    body: V.adminShell({ section: 'logins', user: req.user, csrf: req.csrf, body: V.adminLogins({ events }) })
  }));
});

app.get('/admin/outbox', requireAdmin, async (req, res) => {
  const mails = await db.prepare('SELECT * FROM mail_outbox ORDER BY id DESC LIMIT 50').all();
  res.send(V.layout({
    title: 'الإيميلات', user: req.user, active: 'admin', wide: true,
    body: V.adminShell({ section: 'mail', user: req.user, csrf: req.csrf, body: V.adminOutbox({ mails }) })
  }));
});

app.get('/healthz', async (req, res) => res.type('text').send('ok'));

/* ---------- errors ---------- */
app.use(async (req, res) => res.status(404).send(V.layout({ title: 'مش موجود', user: req.user, body: V.errorPage({ code: 404, message: 'الصفحة دي مش موجودة.' }) })));
app.use((err, req, res, next) => {
  console.error('[error]', err && err.message);
  res.status(500).send(V.layout({ title: 'خطأ', user: req.user, body: V.errorPage({ code: 500, message: 'حصل خطأ غير متوقع. جرّب تاني.' }) }));
});

ready.then(() => {
  app.listen(PORT, () => {
    console.log(`AutoStar running on http://localhost:${PORT}  owner email: ${OWNER_EMAIL}  mail: ${mailEnabled() ? 'smtp' : 'demo-outbox'}  db: ${process.env.DATABASE_URL ? 'postgres' : 'sqlite'}`);
  });
}).catch((e) => { console.error('[db] init failed', e && e.message); process.exit(1); });
