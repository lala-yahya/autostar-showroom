'use strict';
// Data layer. Uses Postgres when DATABASE_URL is set (Render), SQLite otherwise
// (local dev and the security tests). Both drivers expose the same async API:
//   await db.prepare(sql).get(...args) / .all(...args) / .run(...args)
const fs = require('node:fs');
const path = require('node:path');
const { hashPassword } = require('./auth');

const DATABASE_URL = process.env.DATABASE_URL || '';
const USE_PG = Boolean(DATABASE_URL);
const now = () => new Date().toISOString();

/* ---------- schema ---------- */
const SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE TABLE IF NOT EXISTS cars (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand TEXT NOT NULL, model TEXT NOT NULL, year INTEGER NOT NULL,
  price INTEGER NOT NULL, km INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'سيدان', transmission TEXT NOT NULL DEFAULT 'أوتوماتيك',
  fuel TEXT NOT NULL DEFAULT 'بنزين', color TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available',
  created_at TEXT NOT NULL, created_by INTEGER
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER, email TEXT NOT NULL,
  kind TEXT NOT NULL, ok INTEGER NOT NULL,
  ip TEXT, ua TEXT, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_addr TEXT NOT NULL, subject TEXT NOT NULL,
  text_body TEXT NOT NULL, html_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'demo', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_name TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_msg_req ON messages(request_id);
CREATE INDEX IF NOT EXISTS idx_req_user ON requests(user_id);
`;

const PG_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE TABLE IF NOT EXISTS cars (
  id SERIAL PRIMARY KEY,
  brand TEXT NOT NULL, model TEXT NOT NULL, year INTEGER NOT NULL,
  price INTEGER NOT NULL, km INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'سيدان', transmission TEXT NOT NULL DEFAULT 'أوتوماتيك',
  fuel TEXT NOT NULL DEFAULT 'بنزين', color TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available',
  created_at TEXT NOT NULL, created_by INTEGER
);
CREATE TABLE IF NOT EXISTS requests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_events (
  id SERIAL PRIMARY KEY,
  user_id INTEGER, email TEXT NOT NULL,
  kind TEXT NOT NULL, ok INTEGER NOT NULL,
  ip TEXT, ua TEXT, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_outbox (
  id SERIAL PRIMARY KEY,
  to_addr TEXT NOT NULL, subject TEXT NOT NULL,
  text_body TEXT NOT NULL, html_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'demo', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_posts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_name TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_msg_req ON messages(request_id);
CREATE INDEX IF NOT EXISTS idx_req_user ON requests(user_id);
`;

/* ---------- drivers ---------- */
let sqlite = null;
let pool = null;

function toPg(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

const needsSsl = (url) => /sslmode=require|render\.com|neon\.tech|supabase/.test(url);

if (USE_PG) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    max: Number(process.env.PG_POOL_MAX || 5),
    ssl: needsSsl(DATABASE_URL) ? { rejectUnauthorized: false } : false
  });
  pool.on('error', (e) => console.error('[pg] idle client error', e && e.message));
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  sqlite = new DatabaseSync(path.join(DATA_DIR, 'showroom.db'));
  sqlite.exec('PRAGMA journal_mode = WAL');
  sqlite.exec('PRAGMA foreign_keys = ON');
}

async function pgRun(text, args) {
  let sql = text;
  const isInsert = /^\s*insert/i.test(sql);
  if (isInsert && !/returning/i.test(sql)) sql = `${sql} RETURNING id`;
  const r = await pool.query(sql, args);
  return { changes: r.rowCount, lastInsertRowid: r.rows[0] ? r.rows[0].id : undefined };
}

const db = {
  prepare(sql) {
    if (!USE_PG) {
      const st = sqlite.prepare(sql);
      return {
        get: (...a) => Promise.resolve(st.get(...a)),
        all: (...a) => Promise.resolve(st.all(...a)),
        run: (...a) => Promise.resolve(st.run(...a))
      };
    }
    const text = toPg(sql);
    return {
      get: async (...a) => (await pool.query(text, a)).rows[0],
      all: async (...a) => (await pool.query(text, a)).rows,
      run: (...a) => pgRun(text, a)
    };
  },
  async exec(sql) {
    if (!USE_PG) return sqlite.exec(sql);
    return pool.query(sql);
  }
};

/* ---------- seed ---------- */
const SEED_CARS = [
  ['تويوتا','كورولا كروس',2020,1250000,62000,'SUV','أوتوماتيك','هجين','رمادي','حالة ممتازة، صيانة دورية في التوكيل، بدون حوادث.','toyota-corolla.jpg'],
  ['هيونداي','إلنترا',2017,720000,148000,'سيدان','أوتوماتيك','بنزين','أبيض','فابريكة بالكامل، تكييف تلاجة، رخصة سنة.','hyundai-elantra.jpg'],
  ['كيا','سبورتاج',2023,1950000,24000,'SUV','أوتوماتيك','بنزين','أسود','كسر زيرو، ماشية قليل، ضمان التوكيل ساري.','kia-sportage.jpg'],
  ['مرسيدس','C200',2015,1600000,118000,'سيدان','أوتوماتيك','بنزين','فضي','AMG kit، جلد أصلي، صيانة كاملة بالفاتورة.','mercedes-c.jpg'],
  ['بي إم دبليو','320i',2021,2450000,45000,'سيدان','أوتوماتيك','بنزين','أزرق','M Sport، فتحة سقف، حالة الوكالة.','bmw-3.jpg'],
  ['نيسان','صني',2024,830000,12000,'سيدان','أوتوماتيك','بنزين','أبيض','زيرو، أول مالك، ضمان خمس سنين.','nissan-sunny.jpg'],
  ['سكودا','أوكتافيا',2022,1350000,58000,'هاتشباك','أوتوماتيك','بنزين','رمادي','RS، موتور ٢٠٠٠ تيربو، حالة ممتازة.','skoda-octavia.jpg'],
  ['MG','ZS',2023,1100000,31000,'SUV','أوتوماتيك','بنزين','أحمر','فل أوبشن، كاميرا ٣٦٠، ضمان ساري.','mg-zs.jpg'],
  ['شيري','تيجو 8',2024,1290000,18000,'SUV','أوتوماتيك','بنزين','أسود','سبع راكب، فتحة بانوراما، زيرو.','chery-tiggo.jpg'],
  ['فيات','تيبو',2021,690000,74000,'سيدان','مانيوال','بنزين','أزرق','اقتصادية في البنزين، مناسبة للمدينة.','fiat-tipo.jpg']
];

async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || 'admin@autostar.local').toLowerCase();
  const existing = await db.prepare("SELECT id FROM users WHERE role = ?").get('admin');
  if (existing) return;
  const pw = process.env.ADMIN_PASSWORD || require('node:crypto').randomBytes(9).toString('base64url');
  await db.prepare('INSERT INTO users (email,name,phone,password_hash,role,created_at) VALUES (?,?,?,?,?,?)')
    .run(email, 'مدير المعرض', '', hashPassword(pw), 'admin', now());
  if (!process.env.ADMIN_PASSWORD) {
    const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'admin-credentials.txt'),
      `admin email: ${email}\nadmin password: ${pw}\n(change it after first login)\n`, { mode: 0o600 });
    console.log('[seed] admin created. password written to data/admin-credentials.txt');
  }
  console.log('[seed] admin account created for', email);
}

async function seedCars() {
  const c = await db.prepare('SELECT COUNT(*) AS n FROM cars').get();
  if (Number(c.n) > 0) return;
  const st = db.prepare(`INSERT INTO cars (brand,model,year,price,km,type,transmission,fuel,color,description,image,status,created_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?,'available',?)`);
  for (const row of SEED_CARS) await st.run(...row, now());
  console.log('[seed] cars seeded:', SEED_CARS.length);
}

const ready = (async () => {
  await db.exec(USE_PG ? PG_DDL : SQLITE_DDL);
  await seedAdmin();
  await seedCars();
})();

module.exports = { db, now, ready };
