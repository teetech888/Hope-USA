/* =========================================================
   Hope Foundation (US) · donation server
   Plain Node.js 22+. Serves the website AND the API.

     GET  /api/health                      → which payment methods are switched on
     GET  /api/stats                       → public totals + recent gifts
     POST /api/checkout                    → Stripe Checkout (one-time or monthly)
     GET  /api/checkout/verify/:sessionId  → confirms a Stripe payment
     POST /api/stripe/webhook              → Stripe posts results here (signature checked)
     POST /api/paypal/create               → starts a PayPal payment
     POST /api/paypal/capture              → completes a PayPal payment
     POST /api/admin/login                 → admin sign-in
     GET  /api/admin/summary               → all donations + totals  (admin)
     POST /api/admin/settings              → change the goal         (admin)
     POST /api/admin/donations             → record a check/cash gift (admin)
     DELETE /api/admin/donations/:id       → remove a record         (admin)
   ========================================================= */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/* ---------- Load .env (no dependency) ---------- */
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const env = process.env;

const PORT = Number(env.PORT) || 3000;
const ALLOWED_ORIGIN = env.ALLOWED_ORIGIN || "*";
const SITE_URL = (env.SITE_URL || "").replace(/\/+$/, "");
const ORG_NAME = env.ORG_NAME || "Hope Foundation";
const STARTING_RAISED = Number(env.STARTING_RAISED) || 0;
const STARTING_DONORS = Number(env.STARTING_DONORS) || 0;
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || "";
const WEB_ROOT = path.resolve(__dirname, "..");

const STRIPE = { secret: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET };
const PAYPAL = {
  base: env.PAYPAL_ENV === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com",
  id: env.PAYPAL_CLIENT_ID,
  secret: env.PAYPAL_CLIENT_SECRET
};
const stripeReady = () => Boolean(STRIPE.secret);
const paypalReady = () => Boolean(PAYPAL.id && PAYPAL.secret);

/* ---------- Database ---------- */
const db = require("./db");
let DB_KIND = "";

const goal = async () => Number(await db.getSetting("goal")) || Number(env.GOAL) || 50000;
const newId = () => crypto.randomBytes(8).toString("hex");
const cleanName = (s) => String(s || "").replace(/[<>]/g, "").trim().slice(0, 40);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ""));

async function recordDonation({ name, amount, method, ref, email, note }) {
  const d = { id: newId(), name: cleanName(name) || "Anonymous", amount: Math.round(amount * 100) / 100, method,
              ref: ref || null, phone: "", email: email || "", note: note || "", at: new Date().toISOString() };
  return (await db.addDonation(d)) ? d : null; // the same payment is never counted twice
}
async function publicStats() {
  const [t, recent, g] = await Promise.all([db.totals(), db.recentDonations(6), goal()]);
  return { goal: g, raised: STARTING_RAISED + t.sum, donors: STARTING_DONORS + t.count, recent };
}

/* ---------- HTTP helpers ---------- */
const HEADERS = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "X-Content-Type-Options": "nosniff"
};
function send(res, status, body) {
  res.writeHead(status, { ...HEADERS, "Content-Type": "application/json" });
  res.end(status === 204 ? undefined : JSON.stringify(body));
}
function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > 1e6) { req.destroy(); reject(new Error("Too large")); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
async function readJson(req) {
  const raw = await readRaw(req);
  try { return raw ? JSON.parse(raw) : {}; } catch { throw fail(400, "Invalid JSON"); }
}
const fail = (status, message) => Object.assign(new Error(message), { status });

/* ---------- Static website ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain" };
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith("/")) rel += "index.html";
  if (rel === "/admin") rel = "/admin.html";
  const file = path.resolve(WEB_ROOT, "." + rel);
  const blocked = !file.startsWith(WEB_ROOT + path.sep) || file.startsWith(path.join(WEB_ROOT, "server")) ||
                  rel.split("/").some((part) => part.startsWith("."));
  if (blocked) return send(res, 404, { error: "Not found" });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: "Not found" });
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": rel.endsWith(".html") ? "no-cache" : "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
    res.end(buf);
  });
}
function safeReturnUrl(url) {
  try {
    const u = new URL(url);
    const ok = (SITE_URL && u.origin === new URL(SITE_URL).origin) ||
               (ALLOWED_ORIGIN !== "*" && u.origin === ALLOWED_ORIGIN) ||
               (!SITE_URL && ALLOWED_ORIGIN === "*");
    if (ok) return u.origin + u.pathname;
  } catch { /* fall through */ }
  if (SITE_URL) return SITE_URL + "/";
  throw fail(400, "Set SITE_URL on the server.");
}

/* ---------- Stripe ---------- */
function formEncode(obj, prefix = "", out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") formEncode(v, key, out);
    else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
  }
  return out.join("&");
}
async function stripe(pathname, { method = "GET", body } = {}) {
  const r = await fetch("https://api.stripe.com/v1" + pathname, {
    method,
    headers: { Authorization: `Bearer ${STRIPE.secret}`, ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: body ? formEncode(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(502, d.error?.message || "Stripe error");
  return d;
}
async function createCheckout({ amount, monthly, email, name, returnUrl }) {
  const base = safeReturnUrl(returnUrl);
  const price = {
    currency: "usd",
    unit_amount: Math.round(amount * 100),
    product_data: { name: monthly ? `Monthly gift to ${ORG_NAME}` : `Donation to ${ORG_NAME}` },
    ...(monthly ? { recurring: { interval: "month" } } : {})
  };
  const meta = { donor_name: cleanName(name) };
  const session = await stripe("/checkout/sessions", {
    method: "POST",
    body: {
      mode: monthly ? "subscription" : "payment",
      customer_email: email,
      line_items: { 0: { quantity: 1, price_data: price } },
      success_url: base + "?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: base + "?canceled=1",
      metadata: meta,
      ...(monthly ? { subscription_data: { metadata: meta } } : { submit_type: "donate", payment_intent_data: { metadata: meta } })
    }
  });
  return session.url;
}
async function recordStripeSession(s) {
  if (s.status !== "complete" || s.payment_status !== "paid") return null;
  return recordDonation({
    name: s.metadata?.donor_name, amount: s.amount_total / 100,
    method: s.mode === "subscription" ? "monthly" : "card",
    ref: s.id, email: s.customer_details?.email || s.customer_email
  });
}
async function recordStripeRenewal(inv) {
  // later months of a monthly gift (the first month is recorded from the checkout session)
  if (inv.billing_reason !== "subscription_cycle" || inv.status !== "paid") return null;
  const name = inv.subscription_details?.metadata?.donor_name || inv.parent?.subscription_details?.metadata?.donor_name;
  return recordDonation({ name, amount: inv.amount_paid / 100, method: "monthly", ref: inv.id, email: inv.customer_email });
}
function verifyStripeSignature(raw, header) {
  if (!STRIPE.webhookSecret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")).filter((p) => p[0] === "t"));
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false; // 5-minute window
  const expected = crypto.createHmac("sha256", STRIPE.webhookSecret).update(`${t}.${raw}`).digest();
  return sigs.some((s) => { const b = Buffer.from(s, "hex"); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
}

/* ---------- PayPal ---------- */
let paypalToken = { value: null, expires: 0 };
async function paypal(pathname, { method = "GET", body } = {}) {
  if (!paypalToken.value || Date.now() > paypalToken.expires) {
    const r = await fetch(PAYPAL.base + "/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(`${PAYPAL.id}:${PAYPAL.secret}`).toString("base64"),
                 "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials"
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, "PayPal sign-in failed. Check the client ID and secret.");
    paypalToken = { value: d.access_token, expires: Date.now() + (Number(d.expires_in) - 60) * 1000 };
  }
  const r = await fetch(PAYPAL.base + pathname, {
    method,
    headers: { Authorization: `Bearer ${paypalToken.value}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}
async function createPaypalOrder({ amount, name, returnUrl }) {
  const base = safeReturnUrl(returnUrl);
  const r = await paypal("/v2/checkout/orders", {
    method: "POST",
    body: {
      intent: "CAPTURE",
      purchase_units: [{
        amount: { currency_code: "USD", value: amount.toFixed(2) },
        description: `Donation to ${ORG_NAME}`.slice(0, 127),
        custom_id: cleanName(name) || "Anonymous"
      }],
      application_context: {
        brand_name: ORG_NAME.slice(0, 127), user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING",
        return_url: base + "?paypal=1", cancel_url: base + "?canceled=1"
      }
    }
  });
  if (!r.ok) throw fail(502, r.data.message || "PayPal error");
  const link = (r.data.links || []).find((l) => l.rel === "approve" || l.rel === "payer-action");
  if (!link) throw fail(502, "PayPal didn't return a checkout link");
  return link.href;
}
async function capturePaypalOrder(orderId) {
  let r = await paypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, { method: "POST" });
  if (!r.ok) r = await paypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}`); // already captured? read it
  const o = r.data;
  if (o.status !== "COMPLETED") return { status: "failed", message: o.message || "Payment was not completed." };
  const unit = o.purchase_units?.[0] || {};
  const cap = unit.payments?.captures?.[0];
  const amount = Number(cap?.amount?.value || unit.amount?.value || 0);
  await recordDonation({ name: unit.custom_id || cap?.custom_id, amount, method: "paypal", ref: "PP-" + o.id, email: o.payer?.email_address });
  return { status: "success", amount };
}

/* ---------- Admin auth ---------- */
const sessions = new Map();
const loginAttempts = new Map();
function checkPassword(pw) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash("sha256").update(String(pw)).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function requireAdmin(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const exp = sessions.get(token);
  if (!exp || exp < Date.now()) { sessions.delete(token); throw fail(401, "Please sign in again."); }
}

/* ---------- Router ---------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const route = `${req.method} ${p}`;
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

  try {
    if (req.method === "OPTIONS") return send(res, 204);
    if (!p.startsWith("/api")) return req.method === "GET" ? serveStatic(req, res, url.pathname) : send(res, 404, { error: "Not found" });

    if (route === "GET /api/health") return send(res, 200, { ok: true, card: stripeReady(), paypal: paypalReady() });
    if (route === "GET /api/stats") return send(res, 200, await publicStats());

    /* Stripe */
    if (route === "POST /api/checkout") {
      if (!stripeReady()) throw fail(503, "Card payments aren't switched on yet.");
      const b = await readJson(req);
      const amount = Math.round(Number(b.amount));
      if (!validEmail(b.email)) throw fail(400, "Please enter a valid email for your receipt.");
      if (!(amount >= 1 && amount <= 100000)) throw fail(400, "Gifts must be between $1 and $100,000.");
      return send(res, 200, { url: await createCheckout({ amount, monthly: !!b.monthly, email: b.email, name: b.name, returnUrl: b.returnUrl }) });
    }
    let m = p.match(/^\/api\/checkout\/verify\/(cs_[\w]+)$/);
    if (req.method === "GET" && m) {
      if (!stripeReady()) throw fail(503, "Card payments aren't switched on.");
      const s = await stripe("/checkout/sessions/" + m[1]);
      if (s.status === "complete" && s.payment_status === "paid") await recordStripeSession(s);
      return send(res, 200, { status: s.payment_status === "paid" ? "success" : s.status === "expired" ? "failed" : "pending",
        amount: (s.amount_total || 0) / 100, monthly: s.mode === "subscription" });
    }
    if (route === "POST /api/stripe/webhook") {
      const raw = await readRaw(req);
      if (!verifyStripeSignature(raw, req.headers["stripe-signature"])) return send(res, 400, { error: "Bad signature" });
      const evt = JSON.parse(raw);
      if (evt.type === "checkout.session.completed" || evt.type === "checkout.session.async_payment_succeeded") await recordStripeSession(evt.data.object);
      if (evt.type === "invoice.paid") await recordStripeRenewal(evt.data.object);
      return send(res, 200, { received: true });
    }

    /* PayPal */
    if (route === "POST /api/paypal/create") {
      if (!paypalReady()) throw fail(503, "PayPal isn't switched on yet.");
      const b = await readJson(req);
      const amount = Math.round(Number(b.amount));
      if (!(amount >= 1 && amount <= 100000)) throw fail(400, "Gifts must be between $1 and $100,000.");
      return send(res, 200, { url: await createPaypalOrder({ amount, name: b.name, returnUrl: b.returnUrl }) });
    }
    if (route === "POST /api/paypal/capture") {
      if (!paypalReady()) throw fail(503, "PayPal isn't switched on.");
      const b = await readJson(req);
      if (!/^[A-Z0-9]{8,32}$/.test(String(b.orderId || ""))) throw fail(400, "Invalid PayPal order.");
      return send(res, 200, await capturePaypalOrder(b.orderId));
    }

    /* Admin */
    if (route === "POST /api/admin/login") {
      const a = loginAttempts.get(ip) || { count: 0, until: 0 };
      if (a.until > Date.now()) throw fail(429, "Too many attempts. Try again in a few minutes.");
      if (!ADMIN_PASSWORD) throw fail(503, "Set ADMIN_PASSWORD on the server first.");
      const b = await readJson(req);
      if (!checkPassword(b.password)) {
        a.count += 1; if (a.count >= 5) { a.until = Date.now() + 10 * 60e3; a.count = 0; }
        loginAttempts.set(ip, a);
        throw fail(401, "Wrong password.");
      }
      loginAttempts.delete(ip);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, Date.now() + 12 * 3600e3);
      return send(res, 200, { token });
    }
    if (p.startsWith("/api/admin/")) {
      requireAdmin(req);
      if (route === "GET /api/admin/summary") {
        const [stats, byMethod, donations] = await Promise.all([publicStats(), db.byMethod(), db.listDonations()]);
        return send(res, 200, { ...stats, startingRaised: STARTING_RAISED, byMethod, database: DB_KIND.split(" ")[0],
          setup: { card: stripeReady(), paypal: paypalReady(), webhook: Boolean(STRIPE.webhookSecret) }, donations });
      }
      if (route === "POST /api/admin/settings") {
        const b = await readJson(req);
        const g = Math.round(Number(b.goal));
        if (!(g >= 100)) throw fail(400, "Goal must be at least $100.");
        await db.setSetting("goal", g);
        return send(res, 200, { goal: g });
      }
      if (route === "POST /api/admin/donations") {
        const b = await readJson(req);
        const amount = Number(b.amount);
        if (!(amount > 0)) throw fail(400, "Enter an amount.");
        return send(res, 200, await recordDonation({ name: b.name, amount, method: "manual", note: String(b.note || "").slice(0, 120) }));
      }
      m = p.match(/^\/api\/admin\/donations\/(\w+)$/);
      if (req.method === "DELETE" && m) {
        return (await db.deleteDonation(m[1])) ? send(res, 200, { ok: true }) : send(res, 404, { error: "Not found" });
      }
    }

    send(res, 404, { error: "Not found" });
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : "Something went wrong" });
  }
});

db.init().then((k) => {
  DB_KIND = k;
  server.listen(PORT, () => {
    console.log(`${ORG_NAME} (US) running on http://localhost:${PORT}`);
    console.log(`  Database: ${DB_KIND}`);
    console.log(`  Stripe:   ${stripeReady() ? (STRIPE.secret.startsWith("sk_live") ? "on (LIVE)" : "on (test)") : "off"}${STRIPE.webhookSecret ? " + webhook" : ""}`);
    console.log(`  PayPal:   ${paypalReady() ? (PAYPAL.base.includes("sandbox") ? "on (sandbox)" : "on (LIVE)") : "off"}`);
    console.log(`  Admin:    ${ADMIN_PASSWORD ? "/admin" : "off (set ADMIN_PASSWORD)"}`);
  });
}).catch((e) => { console.error("Database error:", e.message); process.exit(1); });
