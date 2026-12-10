/* =========================================================
   Database layer
   - DATABASE_URL set  → PostgreSQL (Neon, Supabase, Render, any host)
   - otherwise         → SQLite file built into Node (server/hope.db)
   ========================================================= */
const path = require("path");

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS donations (
     id      TEXT PRIMARY KEY,
     name    TEXT NOT NULL,
     amount  NUMERIC(12,2) NOT NULL,
     method  TEXT NOT NULL,
     ref     TEXT UNIQUE,
     phone   TEXT,
     email   TEXT,
     note    TEXT,
     at      TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS donations_at ON donations (at)`,
  `CREATE TABLE IF NOT EXISTS pending (
     id      TEXT PRIMARY KEY,
     status  TEXT NOT NULL,
     phone   TEXT,
     amount  INTEGER,
     name    TEXT,
     receipt TEXT,
     message TEXT,
     at      TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS settings (
     key   TEXT PRIMARY KEY,
     value TEXT
   )`
];

let q; // q(sql, params) → { rows, changes }
let kind;

async function init() {
  if (process.env.DATABASE_URL) {
    let Pool;
    try { ({ Pool } = require("pg")); }
    catch { throw new Error('DATABASE_URL is set but the "pg" package is missing. Run "npm install" in the server folder.'); }
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
      max: 5
    });
    q = async (sql, params = []) => {
      let i = 0;
      const r = await pool.query(sql.replace(/\?/g, () => "$" + ++i), params);
      return { rows: r.rows, changes: r.rowCount };
    };
    kind = "PostgreSQL";
  } else {
    process.removeAllListeners("warning"); // hide Node's "experimental" notice for SQLite
    const { DatabaseSync } = require("node:sqlite");
    const file = process.env.DB_FILE || path.join(__dirname, "hope.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
    q = async (sql, params = []) => {
      const st = db.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql)) return { rows: st.all(...params), changes: 0 };
      const r = st.run(...params);
      return { rows: [], changes: Number(r.changes) };
    };
    kind = "SQLite (" + file + ")";
  }
  for (const s of SCHEMA) await q(s);
  return kind;
}

const num = (v) => Number(v) || 0;

module.exports = {
  init,

  /* Donations */
  async addDonation(d) {
    const r = await q(
      `INSERT INTO donations (id, name, amount, method, ref, phone, email, note, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [d.id, d.name, d.amount, d.method, d.ref || null, d.phone || "", d.email || "", d.note || "", d.at]
    );
    return r.changes > 0;
  },
  async listDonations() {
    return (await q("SELECT * FROM donations ORDER BY at DESC")).rows.map((r) => ({ ...r, amount: num(r.amount) }));
  },
  async recentDonations(limit = 6) {
    return (await q("SELECT name, amount, method, at FROM donations ORDER BY at DESC LIMIT ?", [limit])).rows
      .map((r) => ({ ...r, amount: num(r.amount) }));
  },
  async totals() {
    const r = (await q("SELECT COALESCE(SUM(amount), 0) AS sum, COUNT(*) AS count FROM donations")).rows[0];
    return { sum: num(r.sum), count: num(r.count) };
  },
  async byMethod() {
    const out = { card: 0, monthly: 0, paypal: 0, manual: 0 };
    (await q("SELECT method, COALESCE(SUM(amount), 0) AS sum FROM donations GROUP BY method")).rows
      .forEach((r) => { out[r.method] = num(r.sum); });
    return out;
  },
  async deleteDonation(id) {
    return (await q("DELETE FROM donations WHERE id = ?", [id])).changes > 0;
  },

  /* Pending M-Pesa requests */
  async addPending(p) {
    await q("INSERT INTO pending (id, status, phone, amount, name, at) VALUES (?, ?, ?, ?, ?, ?)",
      [p.id, "pending", p.phone, p.amount, p.name, p.at]);
  },
  async getPending(id) {
    const r = (await q("SELECT * FROM pending WHERE id = ?", [id])).rows[0];
    return r ? { ...r, amount: num(r.amount) } : null;
  },
  async finishPending(id, { status, amount, receipt, message }) {
    // only moves pending → success/failed once, so a repeated callback can't double count
    const r = await q("UPDATE pending SET status = ?, amount = COALESCE(?, amount), receipt = ?, message = ? WHERE id = ? AND status = 'pending'",
      [status, amount ?? null, receipt || null, message || null, id]);
    return r.changes > 0;
  },

  /* Settings */
  async getSetting(key) {
    const r = (await q("SELECT value FROM settings WHERE key = ?", [key])).rows[0];
    return r ? r.value : null;
  },
  async setSetting(key, value) {
    await q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, String(value)]);
  }
};
