/* =========================================================
   Hope Foundation · admin dashboard
   ========================================================= */
(() => {
  const API = ((window.SITE_CONFIG || {}).API_URL || "").replace(/\/+$/, "");
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => { const v = Number(n) || 0; const d = Number.isInteger(Math.round(v * 100) / 100) ? 0 : 2; return "$" + v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); };
  const METHOD = { card: "Card", monthly: "Monthly", paypal: "PayPal", manual: "Check / cash" };
  const KEY = "hf_admin_token";

  let token = "";
  try { token = sessionStorage.getItem(KEY) || ""; } catch { /* private mode */ }
  let all = [];

  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2200);
  }

  async function api(path, opts = {}) {
    const r = await fetch(API + path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== "/api/admin/login") { signOut(); throw new Error(data.error || "Please sign in again."); }
    if (!r.ok) throw new Error(data.error || "Something went wrong");
    return data;
  }

  function setToken(t) {
    token = t;
    try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  }
  function signOut() {
    setToken("");
    $("app").hidden = true; $("login-view").hidden = false;
  }

  /* ---------- Login ---------- */
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("login-btn"); btn.disabled = true; $("login-error").textContent = "";
    try {
      const d = await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: $("password").value }) });
      setToken(d.token);
      $("password").value = "";
      await showApp();
    } catch (ex) {
      $("login-error").textContent = ex.message === "Failed to fetch" ? "Can't reach the server." : ex.message;
    } finally { btn.disabled = false; }
  });
  $("logout-btn").addEventListener("click", signOut);
  $("refresh-btn").addEventListener("click", () => load().then(() => toast("Updated")));

  /* ---------- Dashboard ---------- */
  async function showApp() {
    $("login-view").hidden = true; $("app").hidden = false;
    await load();
  }

  async function load() {
    const d = await api("/api/admin/summary");
    all = d.donations;
    const pct = d.goal ? Math.min(100, Math.round((d.raised / d.goal) * 100)) : 0;
    $("k-raised").textContent = fmt(d.raised);
    $("k-bar").style.width = pct + "%";
    $("k-goal").textContent = `${pct}% of ${fmt(d.goal)} goal` + (d.startingRaised ? ` · includes ${fmt(d.startingRaised)} raised before launch` : "");
    $("k-donors").textContent = d.donors.toLocaleString();
    $("k-avg").textContent = all.length ? "Average gift " + fmt(all.reduce((s, x) => s + x.amount, 0) / all.length) : "No online gifts yet";
    $("k-card").textContent = fmt(d.byMethod.card);
    $("k-monthly").textContent = fmt(d.byMethod.monthly);
    $("k-paypal").textContent = fmt(d.byMethod.paypal);
    $("k-manual").textContent = fmt(d.byMethod.manual);
    $("goal-input").value = d.goal;
    $("status").innerHTML = "";
    [["Stripe", d.setup.card], ["Stripe webhook", d.setup.webhook], ["PayPal", d.setup.paypal], ["Database: " + d.database, true]].forEach(([label, on]) => {
      const c = document.createElement("span");
      c.className = "chip" + (on ? " on" : "");
      c.textContent = label + (on ? "" : " · off");
      $("status").appendChild(c);
    });
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    render();
  }

  function filtered() {
    const q = $("search").value.trim().toLowerCase();
    const m = $("filter").value;
    return all.filter((d) => (!m || d.method === m) &&
      (!q || [d.name, d.ref, d.email, d.phone, d.note].join(" ").toLowerCase().includes(q)));
  }

  function render() {
    const rows = filtered();
    const tb = $("rows");
    tb.innerHTML = "";
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="6" class="empty">${all.length ? "No donations match." : "No donations yet. They'll appear here as soon as someone gives."}</td></tr>`;
      return;
    }
    rows.forEach((d) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><span class="when"></span><span class="sub time"></span></td>
        <td><span class="who"></span><span class="sub contact"></span></td>
        <td><span class="m m-${d.method}"></span></td>
        <td class="ref"></td>
        <td class="num"></td>
        <td><button class="del" title="Delete record" aria-label="Delete record"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button></td>`;
      const dt = new Date(d.at);
      tr.querySelector(".when").textContent = dt.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
      tr.querySelector(".time").textContent = dt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
      tr.querySelector(".who").textContent = d.name;
      tr.querySelector(".contact").textContent = d.email || d.phone || d.note || "";
      tr.querySelector(".m").textContent = METHOD[d.method] || d.method;
      tr.querySelector(".ref").textContent = d.ref || "–";
      tr.querySelector(".ref").title = d.ref || "";
      tr.querySelector(".num").textContent = fmt(d.amount);
      tr.querySelector(".del").addEventListener("click", () => remove(d, tr));
      tb.appendChild(tr);
    });
  }
  $("search").addEventListener("input", render);
  $("filter").addEventListener("change", render);

  async function remove(d, tr) {
    const btn = tr.querySelector(".del");
    if (!btn.dataset.armed) {               // click twice to confirm, no pop-up dialogs
      btn.dataset.armed = "1"; btn.style.color = "var(--danger)"; btn.title = "Click again to delete";
      toast("Click the bin again to delete " + fmt(d.amount) + " from " + d.name);
      setTimeout(() => { delete btn.dataset.armed; btn.style.color = ""; }, 4000);
      return;
    }
    try { await api("/api/admin/donations/" + d.id, { method: "DELETE" }); toast("Deleted"); load(); }
    catch (ex) { toast(ex.message); }
  }

  /* ---------- Forms ---------- */
  $("goal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/api/admin/settings", { method: "POST", body: JSON.stringify({ goal: Number($("goal-input").value) }) }); toast("Goal saved"); load(); }
    catch (ex) { toast(ex.message); }
  });
  $("manual-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/admin/donations", { method: "POST", body: JSON.stringify({
        name: $("m-name").value, amount: Number($("m-amount").value), note: $("m-note").value }) });
      e.target.reset(); toast("Gift added"); load();
    } catch (ex) { toast(ex.message); }
  });

  /* ---------- CSV export ---------- */
  $("export-btn").addEventListener("click", () => {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Date", "Name", "Method", "Amount (USD)", "Reference", "Email", "Phone", "Note"].join(",")];
    filtered().forEach((d) => lines.push([d.at, d.name, METHOD[d.method], d.amount, d.ref, d.email, d.phone, d.note].map(esc).join(",")));
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `hope-foundation-us-donations-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  /* ---------- Start ---------- */
  (async () => {
    try { await fetch(API + "/api/health").then((r) => { if (!r.ok) throw 0; }); }
    catch { $("login-note").textContent = "The server isn't connected yet. The admin area works once the server is running (see README)."; }
    if (token) { try { await showApp(); } catch { signOut(); } }
  })();
})();
