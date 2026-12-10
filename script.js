/* =========================================================
   Hope Foundation (US) · website logic
   ========================================================= */
(() => {
  const CFG = window.SITE_CONFIG || {};
  const API = (CFG.API_URL || "").replace(/\/+$/, "");
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("en-US");

  let server = { online: false, card: false, paypal: false };

  /* ---------- Nav background on scroll ---------- */
  const nav = $("nav");
  const onScroll = () => nav.classList.toggle("scrolled", window.scrollY > 40);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  /* ---------- Scroll reveal ---------- */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
  }, { threshold: 0.12 });
  document.querySelectorAll(".reveal").forEach((el, i) => {
    el.style.transitionDelay = (i % 4) * 70 + "ms";
    io.observe(el);
  });

  /* ---------- Static bits ---------- */
  $("year").textContent = new Date().getFullYear();
  if (CFG.campaignEnds) {
    const days = Math.ceil((new Date(CFG.campaignEnds) - new Date()) / 864e5);
    $("days-left").textContent = days > 0 ? `${days} days left` : "Campaign closed";
  }

  /* ---------- API helper ---------- */
  async function api(path, opts) {
    const r = await fetch(API + path, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
  }
  async function checkServer() {
    try {
      const h = await api("/api/health");
      server = { online: !!h.ok, card: !!h.card, paypal: !!h.paypal };
    } catch { server = { online: false, card: false, paypal: false }; }
  }

  /* ---------- Live stats ---------- */
  let shown = 0;
  function animateNumber(el, to, dur = 1400) {
    const from = shown; const t0 = performance.now();
    const step = (t) => {
      const p = Math.min((t - t0) / dur, 1);
      el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step); else shown = to;
    };
    requestAnimationFrame(step);
  }
  function timeAgo(iso) {
    const s = Math.max(1, Math.floor((Date.now() - new Date(iso)) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return Math.floor(s / 86400) + "d ago";
  }
  function renderStats(d) {
    const pct = d.goal ? Math.min(100, Math.round((d.raised / d.goal) * 100)) : 0;
    if (d.raised !== shown) animateNumber($("raised"), d.raised);
    $("goal").textContent = fmt(d.goal);
    $("percent").textContent = pct + "%";
    $("donors").textContent = (d.donors || 0).toLocaleString("en-US");
    $("kids").textContent = Math.floor(d.raised / (CFG.costPerChild || 50)).toLocaleString("en-US");
    requestAnimationFrame(() => { $("bar-fill").style.width = pct + "%"; });

    if (d.recent && d.recent.length) {
      const list = $("recent-list");
      list.innerHTML = "";
      d.recent.slice(0, 4).forEach((r) => {
        const li = document.createElement("li");
        const name = r.name || "Anonymous";
        li.innerHTML = `<span class="recent-who"><span class="avatar"></span><b></b><small></small></span><span></span>`;
        li.querySelector(".avatar").textContent = name.charAt(0).toUpperCase();
        li.querySelector("b").textContent = name;
        li.querySelector("small").textContent = timeAgo(r.at) + (r.method === "monthly" ? " · monthly" : "");
        li.lastElementChild.textContent = fmt(r.amount);
        list.appendChild(li);
      });
    }
  }
  const demoStats = () => ({ goal: CFG.goal, raised: CFG.raised, donors: CFG.donors, recent: [] });
  async function loadStats() {
    if (!server.online) return renderStats(demoStats());
    try { renderStats(await api("/api/stats")); } catch { /* keep last numbers */ }
  }

  /* ---------- Amount + frequency ---------- */
  let amount = 50;
  let monthly = false;
  const amountBtns = document.querySelectorAll(".amount");
  const custom = $("custom-amount");
  function updateButton() {
    $("pay-amount").textContent = fmt(amount) + (monthly ? " / month" : "");
    $("paypal-btn").disabled = monthly;
    $("paypal-note").hidden = !monthly;
  }
  amountBtns.forEach((b) => b.addEventListener("click", () => {
    amountBtns.forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    custom.value = "";
    amount = Number(b.dataset.amount); updateButton();
  }));
  custom.addEventListener("input", () => {
    const v = Number(custom.value);
    if (v > 0) { amountBtns.forEach((x) => x.classList.remove("active")); amount = v; updateButton(); }
  });
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    monthly = t.dataset.tab === "monthly";
    document.querySelectorAll(".tab").forEach((x) => { x.classList.toggle("active", x === t); x.setAttribute("aria-selected", x === t); });
    updateButton();
  }));
  $("anonymous").addEventListener("change", (e) => { $("donor-name").disabled = e.target.checked; });
  updateButton();

  /* ---------- Toast, modal, confetti ---------- */
  const ICONS = {
    ok: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
    fail: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v4h1"/></svg>'
  };
  function modal(state, title, text) {
    const icon = $("modal-icon");
    icon.className = "modal-icon" + (state === "ok" ? " ok" : state === "fail" ? " fail" : "");
    icon.innerHTML = state === "wait" ? '<span class="spinner"></span>' : ICONS[state];
    $("modal-title").textContent = title;
    $("modal-text").textContent = text;
    $("modal").hidden = false;
  }
  $("modal-close").addEventListener("click", () => { $("modal").hidden = true; });
  function confetti() {
    const box = $("confetti"); const colors = ["#ff6a4d", "#2b4fd8", "#0e1730", "#ffd166", "#ffffff"];
    for (let i = 0; i < 90; i++) {
      const p = document.createElement("i");
      p.style.left = Math.random() * 100 + "vw";
      p.style.background = colors[i % colors.length];
      p.style.animationDuration = 1.8 + Math.random() * 1.8 + "s";
      p.style.animationDelay = Math.random() * 0.4 + "s";
      box.appendChild(p);
    }
    setTimeout(() => (box.innerHTML = ""), 4200);
  }

  /* ---------- Checkout ---------- */
  $("donate-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("form-error"); err.textContent = "";
    const email = $("email").value.trim();
    if (!amount || amount < 1) { err.textContent = "Please choose an amount of at least $1."; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = "Please enter a valid email for your receipt."; return; }
    if (!server.online || !server.card) {
      return modal("info", "Demo mode", "Payments aren't switched on yet, so no money was taken. Add your Stripe key on the server to start accepting gifts.");
    }
    const btn = $("pay-btn"); btn.disabled = true;
    modal("wait", "Opening secure checkout…", "You'll be taken to Stripe to complete your gift.");
    try {
      const d = await api("/api/checkout", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Math.round(amount), monthly, email,
          name: $("anonymous").checked ? "" : $("donor-name").value.trim(),
          returnUrl: location.origin + location.pathname
        })
      });
      location.href = d.url;
    } catch (ex) {
      modal("fail", "Couldn't open checkout", ex.message);
      btn.disabled = false;
    }
  });

  /* ---------- PayPal ---------- */
  $("paypal-btn").addEventListener("click", async () => {
    const err = $("form-error"); err.textContent = "";
    if (monthly) return;
    if (!amount || amount < 1) { err.textContent = "Please choose an amount of at least $1."; return; }
    if (!server.online || !server.paypal) {
      return modal("info", "Demo mode", "PayPal isn't switched on yet, so no money was taken. Add your PayPal keys on the server to start accepting gifts.");
    }
    const btn = $("paypal-btn"); btn.disabled = true;
    modal("wait", "Opening PayPal…", "You'll be taken to PayPal to complete your gift.");
    try {
      const d = await api("/api/paypal/create", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: Math.round(amount), name: $("anonymous").checked ? "" : $("donor-name").value.trim(),
          returnUrl: location.origin + location.pathname })
      });
      location.href = d.url;
    } catch (ex) {
      modal("fail", "Couldn't open PayPal", ex.message);
      btn.disabled = false;
    }
  });

  /* ---------- Back from Stripe or PayPal ---------- */
  async function checkReturn() {
    const q = new URLSearchParams(location.search);
    const sid = q.get("session_id");
    if (q.get("canceled")) {
      history.replaceState(null, "", location.pathname + "#donate");
      return modal("info", "Checkout canceled", "No money was taken. You can try again whenever you're ready.");
    }
    if (q.get("paypal") && q.get("token")) {
      history.replaceState(null, "", location.pathname + "#donate");
      modal("wait", "Completing your PayPal gift…", "This only takes a moment.");
      try {
        const d = await api("/api/paypal/capture", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: q.get("token") })
        });
        if (d.status === "success") {
          modal("ok", "Thank you!", `Your gift of ${fmt(d.amount)} was received. PayPal will email your receipt.`);
          confetti(); loadStats();
        } else modal("fail", "Payment not completed", d.message || "Your PayPal account wasn't charged. Please try again.");
      } catch (ex) { modal("fail", "Payment not completed", ex.message); }
      return;
    }
    if (!sid) return;
    history.replaceState(null, "", location.pathname + "#donate");
    modal("wait", "Confirming your gift…", "This only takes a moment.");
    for (let i = 0; i < 5; i++) {
      try {
        const d = await api(`/api/checkout/verify/${encodeURIComponent(sid)}`);
        if (d.status === "success") {
          modal("ok", "Thank you!", `Your ${d.monthly ? "monthly " : ""}gift of ${fmt(d.amount)}${d.monthly ? " a month" : ""} was received. A receipt is on its way to your email.`);
          confetti(); loadStats();
          return;
        }
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
    modal("fail", "Still confirming", "We couldn't confirm your payment yet. If you were charged, it will appear on the total shortly.");
  }

  /* ---------- Start ---------- */
  (async () => {
    await checkServer();
    loadStats();
    if (server.online) {
      setInterval(loadStats, 15000);
      checkReturn();
    }
  })();
})();
