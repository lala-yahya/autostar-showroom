// Plain-node security checks against a running instance. No dependencies.
// usage: node tests/security.test.js http://127.0.0.1:3200
const BASE = process.argv[2] || 'http://127.0.0.1:3200';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};

class Client {
  constructor() { this.jar = new Map(); }
  cookieHeader() { return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (v === '') this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async req(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (this.jar.size) headers.cookie = this.cookieHeader();
    const res = await fetch(BASE + path, Object.assign({}, opts, { headers, redirect: 'manual' }));
    this.store(res);
    return res;
  }
  get(path) { return this.req(path); }
  form(path, fields, extraHeaders) {
    const body = new URLSearchParams(fields).toString();
    return this.req(path, { method: 'POST', body, headers: Object.assign({ 'content-type': 'application/x-www-form-urlencoded' }, extraHeaders || {}) });
  }
  get csrf() { return this.jar.get('csrf') || ''; }
}

(async () => {
  const anon = new Client();

  // 1. headers
  const home = await anon.get('/');
  ok('homepage 200', home.status === 200, String(home.status));
  ok('CSP header present', /default-src 'self'/.test(home.headers.get('content-security-policy') || ''));
  ok('no X-Powered-By', !home.headers.get('x-powered-by'));
  ok('X-Frame-Options DENY', home.headers.get('x-frame-options') === 'DENY');
  ok('nosniff', home.headers.get('x-content-type-options') === 'nosniff');

  // 2. admin gate
  const adminAnon = await anon.get('/admin');
  ok('admin redirects anonymous', adminAnon.status === 302 && /\/login/.test(adminAnon.headers.get('location') || ''));

  // 3. csrf
  const noCsrf = await anon.form('/login', { email: 'a@b.co', password: 'whatever12' });
  ok('POST without CSRF token is 403', noCsrf.status === 403, String(noCsrf.status));
  const crossSite = await anon.form('/login', { _csrf: anon.csrf, email: 'a@b.co', password: 'whatever12' }, { 'sec-fetch-site': 'cross-site' });
  ok('cross-site POST is 403', crossSite.status === 403, String(crossSite.status));

  // 4. register customer A
  const a = new Client();
  await a.get('/register');
  const regA = await a.form('/register', { _csrf: a.csrf, name: 'عميل أول', email: 'a.test@example.com', phone: '0100', password: 'Password#1' });
  ok('register customer 302', regA.status === 302, String(regA.status));
  const sidCookie = (regA.headers.getSetCookie() || []).find((c) => c.startsWith('sid=')) || '';
  ok('session cookie HttpOnly', /HttpOnly/i.test(sidCookie), sidCookie);
  ok('session cookie SameSite', /SameSite=Lax/i.test(sidCookie));

  // 5. register customer B
  const b = new Client();
  await b.get('/register');
  const regB = await b.form('/register', { _csrf: b.csrf, name: 'عميل تاني', email: 'b.test@example.com', phone: '0101', password: 'Password#2' });
  ok('register second customer', regB.status === 302, String(regB.status));

  // 6. customer A creates a request
  await a.get('/requests/new');
  const createReq = await a.form('/requests', { _csrf: a.csrf, subject: 'عربية تجريبية', body: 'تفاصيل الطلب التجريبي هنا' });
  ok('customer creates request', createReq.status === 302, String(createReq.status));
  const reqId = (createReq.headers.get('location') || '').split('/').pop().split('?')[0];

  // 7. IDOR: B cannot read A's request
  const bReadsA = await b.get('/requests/' + reqId);
  ok("other customer cannot open someone else's request", bReadsA.status === 403, String(bReadsA.status));
  const anonReadsA = await new Client().get('/requests/' + reqId);
  ok('anonymous cannot open a request', anonReadsA.status === 302, String(anonReadsA.status));

  // 8. customer cannot reach admin
  const aAdmin = await a.get('/admin');
  ok('customer blocked from /admin', aAdmin.status === 403, String(aAdmin.status));
  const aAdminPost = await a.form('/admin/cars', { _csrf: a.csrf, brand: 'x', model: 'y', year: '2020', price: '1000' });
  ok('customer cannot POST a car', aAdminPost.status === 403, String(aAdminPost.status));

  // 9. XSS escaping
  const x = new Client();
  await x.get('/register');
  await x.form('/register', { _csrf: x.csrf, name: '<script>alert(1)</script>', email: 'xss.test@example.com', phone: '', password: 'Password#3' });
  const xPage = await x.get('/requests/new');
  const xHtml = await xPage.text();
  ok('script tag in name is escaped', !xHtml.includes('<script>alert(1)</script>') && xHtml.includes('&lt;script&gt;'));

  // 10. SQL injection attempt in login
  const sqli = new Client();
  await sqli.get('/login');
  const sqliRes = await sqli.form('/login', { _csrf: sqli.csrf, email: "' OR 1=1--", password: 'x' });
  ok('SQL injection login rejected', sqliRes.status === 401, String(sqliRes.status));

  // 11. admin login + upload checks
  const adm = new Client();
  await adm.get('/login');
  const admLogin = await adm.form('/login', { _csrf: adm.csrf, email: process.env.ADMIN_EMAIL || 'admin@autostar.local', password: process.env.ADMIN_PASSWORD || 'AutoStar#2026' });
  ok('admin login 302', admLogin.status === 302, String(admLogin.status));

  const fakeImg = new FormData();
  fakeImg.set('_csrf', adm.csrf);
  fakeImg.set('brand', 'تست'); fakeImg.set('model', 'فيك'); fakeImg.set('year', '2020'); fakeImg.set('price', '1000000');
  fakeImg.set('image', new Blob([Buffer.from('this is not an image at all')], { type: 'image/jpeg' }), 'evil.jpg');
  const fakeRes = await adm.req('/admin/cars', { method: 'POST', body: fakeImg });
  ok('non-image upload rejected', fakeRes.status === 302 || fakeRes.status === 400, String(fakeRes.status));
  const fakeText = await fakeRes.text();
  ok('fake image did not create a car', !/تست/.test(fakeText) || fakeRes.status === 400);

  // 12. logout kills the session
  const before = await a.get('/account/requests');
  const logout = await a.form('/logout', { _csrf: a.csrf });
  const after = await a.get('/account/requests');
  ok('logout works', logout.status === 302);
  ok('session dead after logout', before.status === 200 && after.status === 302, `${before.status}/${after.status}`);

  // 13. login rate limit (last, it locks the IP)
  const rl = new Client();
  await rl.get('/login');
  let lastStatus = 0, lastBody = '';
  for (let i = 0; i < 10; i++) {
    const r = await rl.form('/login', { _csrf: rl.csrf, email: 'rl@example.com', password: 'wrongpass' + i });
    lastStatus = r.status; lastBody = await r.text();
  }
  ok('rate limit kicks in', lastStatus === 401 && /محاولات كتير/.test(lastBody), String(lastStatus));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
