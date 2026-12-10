# Hope Foundation (US) – Donation Website

A complete American donation platform:

- **Modern website**: navy and coral design that works on phones and computers
- **Stripe**: cards (Visa, Mastercard, Amex), Apple Pay and Google Pay, in US dollars
- **Monthly giving**: donors can give every month (Stripe subscriptions)
- **PayPal**: a second way to give, for one-time gifts
- **Live totals**: the progress bar and recent gifts update by themselves
- **Admin dashboard** at `/admin`: every donation, search, filter, export to Excel (CSV),
  change the goal, record check or cash gifts
- **Database**: SQLite built in, or a free cloud PostgreSQL database

```
index.html  style.css  script.js   the website
admin.html  admin.css  admin.js    the admin dashboard
config.js                          small website settings
server/server.js                   the server and payment API
server/db.js                       the database
server/package.json                tells Render how to run it
server/.env.example                list of all settings
```

---

## Launch it (GitHub + Render, free)

### 1. GitHub
1. Create a new repository, e.g. `hope-foundation-us`.
2. Unzip the download, open the `hope-usa` folder, select **everything inside**
   (including the `server` folder itself) and drag it onto GitHub's upload page. **Commit changes**.
3. Check: the main page shows `index.html`, `admin.html` … and a **folder** called `server`.
   `server.js` must be *inside* that folder, not loose.

### 2. Render
1. render.com → **New → Web Service** → pick your repository.
2. Fill in:
   - **Language:** Node
   - **Root Directory:** `server`  ← important
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Instance type:** Free
3. **Environment Variables:** add `ADMIN_PASSWORD` (your choice) and `SITE_URL`
   (your Render address, e.g. `https://hope-foundation-us.onrender.com`). Add `NODE_VERSION` = `22`.
4. **Deploy**. When it says **Live**, open your address. Admin is your address + `/admin`.

The site works straight away in demo mode. The steps below switch on real payments.

### 3. Database (do this before taking real money)
On Render's free plan, files are wiped on every restart. So:
1. Sign up free at **neon.tech** → create a project → copy the **connection string**.
2. On Render add `DATABASE_URL` = that connection string. Save.

### 4. Stripe (cards, Apple Pay, Google Pay, monthly)
1. Sign up at **stripe.com**.
2. **Developers → API keys** → copy the **Secret key** (`sk_test_...` for testing).
3. On Render add `STRIPE_SECRET_KEY` = that key.
4. **Developers → Webhooks → Add endpoint**:
   - URL: `https://YOUR-APP.onrender.com/api/stripe/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`
   - Copy the **Signing secret** (`whsec_...`) and add it on Render as `STRIPE_WEBHOOK_SECRET`.

   The webhook is what records each later month of a monthly gift, and any gift where the
   donor closes the browser before returning to your site.
5. Test with Stripe's test card `4242 4242 4242 4242`, any future date, any 3-digit CVC.
6. Apple Pay and Google Pay appear by themselves on Stripe's checkout page on supported devices.
   You can manage them under **Settings → Payment methods**.

### 5. PayPal
1. Sign in at **developer.paypal.com** with a PayPal **Business** account.
2. **Apps & Credentials → Create App**. Copy the **Client ID** and **Secret**.
3. On Render add `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and `PAYPAL_ENV` = `sandbox`.
4. Test with a sandbox buyer account (shown under **Sandbox → Accounts**).

### 6. Go live
- Stripe: finish account activation, then swap in your `sk_live_...` key and create the
  webhook again in live mode (new `whsec_...`).
- PayPal: switch the toggle to **Live**, copy the live Client ID and Secret, and set `PAYPAL_ENV` = `live`.

---

## Changing things
- **Organisation name on receipts:** Render setting `ORG_NAME`
- **Text, story, contact details:** `index.html`
- **Colours:** top of `style.css` (`--accent` coral, `--green` blue, `--ink` navy)
- **Demo numbers, campaign end date:** `config.js`

## Safety
- Real keys only go in Render's Environment Variables (or `server/.env` on your own server),
  **never** in GitHub.
- Card details are typed on Stripe's or PayPal's own page; your server never sees them.
- Stripe webhooks are signature-checked, and each payment is counted once only.
- Admin login locks for 10 minutes after 5 wrong passwords.

## Running on your own server
Needs Node.js 22.13+. `cd server`, `cp .env.example .env`, fill it in, `npm install`, `npm start`.
Without `DATABASE_URL` it uses `server/hope.db`.

## API
| Method | Path | |
|---|---|---|
| GET | `/api/health` | Which payment methods are on |
| GET | `/api/stats` | Goal, total, donors, recent gifts |
| POST | `/api/checkout` | `{ amount, monthly, email, name, returnUrl }` → Stripe checkout link |
| GET | `/api/checkout/verify/:sessionId` | Confirms a Stripe payment |
| POST | `/api/stripe/webhook` | Stripe events (signed) |
| POST | `/api/paypal/create` | `{ amount, name, returnUrl }` → PayPal link |
| POST | `/api/paypal/capture` | `{ orderId }` completes the PayPal payment |
| POST | `/api/admin/login` | `{ password }` → token |
| GET | `/api/admin/summary` | Everything for the dashboard |
| POST | `/api/admin/settings` | `{ goal }` |
| POST | `/api/admin/donations` | `{ name, amount, note }` check/cash gift |
| DELETE | `/api/admin/donations/:id` | Remove a record |
