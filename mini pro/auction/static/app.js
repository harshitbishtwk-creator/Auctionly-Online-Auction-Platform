/* Auctionly front-end: plain HTML + CSS + JavaScript talking to the Python API. */
"use strict";

const $app = document.getElementById("app");
const CATEGORIES = [
  ["💻", "Electronics"], ["👕", "Fashion"], ["⌚", "Watches"], ["🏠", "Home & Living"],
  ["💎", "Collectibles"], ["⚽", "Sports"], ["🚗", "Vehicles"], ["🎨", "Art"],
];
let ME = null;       // current user or null
let UNREAD = 0;
let OFFSET = 0;      // server clock - browser clock
let renderToken = 0; // guards against out-of-order async renders
let flash = null;    // one-shot message shown after a redirect

/* ------------------------------------------------------------------ helpers */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "$" + Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const nowMs = () => Date.now() + OFFSET;
const dateStr = (ts) => new Date(ts).toLocaleDateString();

function timeLeft(ms) {
  if (ms <= 0) return "Ended";
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60), sec = s % 60, p = (x) => String(x).padStart(2, "0");
  if (d > 0) return `${d}d ${p(h)}h`;
  if (h > 0) return `${p(h)}h ${p(m)}m`;
  return `${p(m)}m ${p(sec)}s`;
}
function ago(ts) {
  const m = Math.floor((nowMs() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add("hidden"), 3000);
}
async function api(method, url, body) {
  const res = await fetch(url, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (data.server_now) OFFSET = data.server_now - Date.now();
  if (!res.ok) {
    const err = new Error(data.error || "Something went wrong.");
    err.status = res.status;
    throw err;
  }
  return data;
}
const go = (to) => { location.hash = to; };
async function refreshMe() {
  const d = await api("GET", "/api/me");
  ME = d.user; UNREAD = d.unread || 0;
}
const cd = (ts, attrs = "") => `<span class="cd" data-end="${ts}" ${attrs}>${timeLeft(ts - nowMs())}</span>`;
const stLabel = { live: "Live", upcoming: "Upcoming", ended: "Ended", removed: "Removed" };

/* ------------------------------------------------------------------- layout */
function navbar() {
  return `
  <nav class="navbar">
    <a class="logo" href="#/"><div class="logo-icon">A</div><span>Auctionly</span></a>
    <div class="nav-links">
      <a href="#/browse">Browse</a><a href="#/browse">Categories</a>
      <a href="#/how-it-works">How it Works</a><a href="#/about">About Us</a>
      ${ME?.role === "admin" ? '<a href="#/admin">Operator Panel</a>' : ""}
    </div>
    <div class="nav-right">
      ${ME ? `<button class="notification-btn" id="navBell" title="Notifications">🔔${UNREAD ? `<span class="badge">${UNREAD}</span>` : ""}</button>
        <button class="user-chip" id="navUser"><span class="avatar sm">${esc(ME.name[0])}</span>${esc(ME.name.split(" ")[0])}</button>
        <button class="login-btn" id="navLogout">Logout</button>`
        : '<button class="login-btn" id="navLogin">Login</button>'}
    </div>
  </nav>`;
}
function bindNav() {
  const on = (id, fn) => { const e = document.getElementById(id); if (e) e.onclick = fn; };
  on("navLogin", () => go("/login"));
  on("navBell", () => go("/notifications"));
  on("navUser", () => go(ME.role === "admin" ? "/admin" : "/profile"));
  on("navLogout", doLogout);
}
async function doLogout() {
  await api("POST", "/api/logout");
  ME = null; UNREAD = 0; go("/");
  route();
}
function page(inner, { shell = true } = {}) {
  $app.innerHTML = `<div class="page">${navbar()}${shell ? `<div class="container">${inner}</div>` : inner}</div>`;
  bindNav();
}
const empty = (msg) => `<p class="empty">${msg}</p>`;

function auctionCard(a) {
  const up = a.status === "upcoming";
  return `
  <div class="auction-card">
    <div class="auction-image"><span class="live-tag ${a.status}">${stLabel[a.status]}</span><img src="${esc(a.image)}" alt="${esc(a.title)}" /></div>
    <div class="auction-info">
      <h3>${esc(a.title)}</h3>
      <div class="price-row"><div><small>Current Bid</small><strong>${money(a.current_price)}</strong></div><span>${a.bid_count} bids</span></div>
      <div class="time-row"><span>${up ? "Starts in" : "Ends in"}</span><strong>${cd(up ? a.starts_at : a.ends_at)}</strong></div>
      <button class="bid-btn" data-view="${a.id}">${a.status === "live" ? "Bid Now" : "View"}</button>
    </div>
  </div>`;
}
function bindViewButtons() {
  document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => go(`/auction/${b.dataset.view}`)));
}

/* -------------------------------------------------------------------- pages */
async function pageHome() {
  const { auctions } = await api("GET", "/api/auctions?status=live");
  page("", { shell: false });
  document.querySelector(".page").insertAdjacentHTML("beforeend", `
  <section class="hero">
    <div class="hero-content">
      <h1>FIND IT. BID IT.<br /><span>WIN IT.</span></h1>
      <p>Discover unique and amazing items<br />through live auctions.</p>
      <div class="hero-buttons"><button class="primary-btn" id="heroExplore">Explore Auctions</button><button class="secondary-btn" id="heroSell">Sell an Item</button></div>
    </div>
    <div class="hero-image"><div class="glow"></div>
      <img src="https://images.unsplash.com/photo-1598300042247-d088f8ab3a91?w=900&auto=format&fit=crop" alt="Auction item" /><div class="hammer">🔨</div></div>
  </section>
  <section class="auction-section">
    <div class="section-heading"><h2><span>🔥</span> LIVE AUCTIONS</h2><a href="#/browse">View all</a></div>
    <div class="auction-grid">${auctions.slice(0, 4).map(auctionCard).join("") || empty("No live auctions right now.")}</div>
  </section>
  <section class="categories-section">
    <div class="section-heading"><h2> CATEGORIES </h2><a href="#/browse">View all</a></div>
    <div class="category-grid">${CATEGORIES.map(([i, n]) => `<div class="category-card" data-cat="${esc(n)}" style="cursor:pointer"><div class="category-icon">${i}</div><span>${esc(n)}</span></div>`).join("")}</div>
  </section>
  <section class="features">
    <div class="feature"><div class="feature-icon">🔒</div><div><h3>Safe & Secure</h3><p>Your transactions and data are 100% secure.</p></div></div>
    <div class="feature"><div class="feature-icon">⚡</div><div><h3>Live Auctions</h3><p>Real-time bidding with live updates.</p></div></div>
    <div class="feature"><div class="feature-icon">♡</div><div><h3>Great Deals</h3><p>Find exclusive items at unbeatable prices.</p></div></div>
  </section>`);
  document.getElementById("heroExplore").onclick = () => go("/browse");
  document.getElementById("heroSell").onclick = () => go(ME ? "/create" : "/login");
  document.querySelectorAll("[data-cat]").forEach((c) => (c.onclick = () => go(`/browse?cat=${encodeURIComponent(c.dataset.cat)}`)));
  bindViewButtons();
}

async function pageBrowse(query) {
  const p = new URLSearchParams(query);
  const cat = p.get("cat") || "", q = p.get("q") || "", st = p.get("status") || "live";
  const { auctions } = await api("GET", `/api/auctions?cat=${encodeURIComponent(cat)}&q=${encodeURIComponent(q)}&status=${st}`);
  page(`
    <div class="section-heading"><h2>BROWSE AUCTIONS</h2></div>
    <div class="filters">
      <input id="fQ" placeholder="Search items…" value="${esc(q)}" />
      <select id="fCat"><option value="">All categories</option>${CATEGORIES.map(([, n]) => `<option ${n === cat ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
      <select id="fSt">${["live", "upcoming", "ended", "all"].map((s) => `<option value="${s}" ${s === st ? "selected" : ""}>${s[0].toUpperCase() + s.slice(1)}</option>`).join("")}</select>
    </div>
    <div class="auction-grid">${auctions.map(auctionCard).join("") || empty("No auctions match your search.")}</div>`);
  const apply = () => go(`/browse?cat=${encodeURIComponent(document.getElementById("fCat").value)}&q=${encodeURIComponent(document.getElementById("fQ").value)}&status=${document.getElementById("fSt").value}`);
  document.getElementById("fCat").onchange = apply;
  document.getElementById("fSt").onchange = apply;
  document.getElementById("fQ").onkeydown = (e) => { if (e.key === "Enter") apply(); };
  bindViewButtons();
}

async function pageDetail(id) {
  let a;
  try { a = (await api("GET", `/api/auctions/${id}`)).auction; }
  catch (e) { return page(`<a class="back" href="#/browse">← Back to auctions</a>${empty(esc(e.message))}`); }
  const prevInput = document.getElementById("bidAmount")?.value || "";
  const msg = flash; flash = null;
  const up = a.status === "upcoming";
  const canBid = a.status === "live" && !a.is_seller;
  page(`
    <div class="detail">
    <a class="back" href="#/browse">← Back to auctions</a>
    <div class="detail-grid">
      <div class="detail-img card"><img src="${esc(a.image)}" alt="${esc(a.title)}" /></div>
      <div class="card detail-panel">
        <h1>${esc(a.title)}</h1>
        <div class="tag-row"><span class="live-tag ${a.status}">${stLabel[a.status]}</span>
          ${a.status === "live" || up ? `<span class="ends">${up ? "Starts in" : "Ends in"} ${cd(up ? a.starts_at : a.ends_at)}</span>` : ""}</div>
        <div class="bid-line"><small>${a.bid_count ? "Current Bid" : "Starting Price"}</small><span>${a.bid_count} bids</span></div>
        <div class="big-price">${money(a.current_price)}</div>
        <div class="bid-line"><small>Minimum Increment</small><strong>${money(a.increment)}</strong></div>
        ${canBid ? `
        <form id="bidForm" class="bid-form">
          <label>Place Your Bid (min ${money(a.min_next)})</label>
          <div class="bid-input"><span>$</span>
            <input id="bidAmount" type="number" min="${a.min_next}" step="any" placeholder="${a.min_next}" value="${esc(prevInput)}" />
            <button class="primary-btn" type="submit">${ME ? "Place a Bid" : "Login to Bid"}</button></div>
          <p id="bidMsg" class="${msg?.err ? "form-error" : "form-ok"}">${esc(msg?.text || "")}</p>
        </form>` : ""}
        ${a.status === "live" && a.is_seller ? '<p class="note">This is your own auction — you can\'t bid on it.</p>' : ""}
        ${a.status === "ended" ? `<p class="note">${a.top_bidder_name ? `Winner: <b>${esc(a.top_bidder_name)}</b> with ${money(a.current_price)}.` : "Ended with no bids."}
          ${a.is_winner && a.payment?.status === "pending" ? '<button class="primary-btn" id="payNow">Pay now</button>' : ""}</p>` : ""}
        ${a.status === "removed" ? '<p class="note">This auction was removed by an operator.</p>' : ""}
      </div>
    </div>
    <div class="detail-grid">
      <div class="card"><h3>Description</h3><p class="desc">${esc(a.description) || "No description provided."}</p><p class="desc"><small>Category: ${esc(a.category)}</small></p></div>
      <div class="card"><h3>Seller Information</h3>
        <div class="seller"><span class="avatar">${esc(a.seller_name[0])}</span><div><b>${esc(a.seller_name)}</b><br /><small>Member since ${new Date(a.seller_since).getFullYear()}</small></div></div></div>
    </div>
    <div class="card"><h3>Bidding History</h3>
      ${a.bids.length ? a.bids.map((b) => `<div class="hist-row"><span class="avatar sm">${esc(b.name[0])}</span><span>${esc(b.name)}</span><b>${money(b.amount)}</b><small>${ago(b.at)}</small></div>`).join("") : empty("No bids yet. Be the first!")}
    </div></div>`);
  const form = document.getElementById("bidForm");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    if (!ME) return go("/login");
    const amount = document.getElementById("bidAmount").value || a.min_next;
    try {
      await api("POST", `/api/auctions/${a.id}/bid`, { amount: Number(amount) });
      await refreshMe();
      flash = { text: "Bid placed successfully!" };
      document.getElementById("bidAmount").value = "";
    } catch (err) {
      if (err.status === 401) return go("/login");
      flash = { err: true, text: err.message };
    }
    route();
  };
  const pay = document.getElementById("payNow");
  if (pay) pay.onclick = () => go(`/checkout/${a.id}`);
}

async function pageLogin() {
  if (ME) return go(ME.role === "admin" ? "/admin" : "/profile");
  let mode = "login";
  const draw = (error = "", vals = {}) => {
    const login = mode === "login";
    $app.innerHTML = `
    <div class="login-page">
      <div class="login-left">
        <a class="login-logo" href="#/" style="color:inherit;text-decoration:none"><div class="login-logo-icon">A</div><span>Auctionly</span></a>
        <div class="welcome"><h1>${login ? "Welcome Back!" : "Join Auctionly"}</h1><p>${login ? "Login to your account<br />and start bidding." : "Create an account<br />and start bidding."}</p></div>
        <div class="login-hammer">🔨</div>
      </div>
      <div class="login-right">
        <div class="auth-tabs">
          <button type="button" class="${login ? "active-tab" : "inactive-tab"}" data-mode="login">Login</button>
          <button type="button" class="${login ? "inactive-tab" : "active-tab"}" data-mode="signup">Sign Up</button>
        </div>
        <form class="login-form" id="authForm">
          ${login ? "" : `<label>Full Name</label><input id="aName" placeholder="Enter your name" value="${esc(vals.name || "")}" />`}
          <label>Email Address</label><input id="aEmail" type="email" required placeholder="Enter your email" value="${esc(vals.email || "")}" />
          <div class="password-label"><label>Password</label><a href="#" id="forgot">Forgot Password?</a></div>
          <input id="aPass" type="password" required placeholder="Enter your password" value="${esc(vals.password || "")}" />
          <p class="form-error" id="aErr">${esc(error)}</p>
          <button type="submit" class="login-submit">${login ? "Login" : "Create Account"}</button>
        </form>
        ${login ? `<div class="demo-box"><small>Demo accounts (click to fill)</small><div>
          <button type="button" data-fill="john@demo.com|user123">User: john@demo.com</button>
          <button type="button" data-fill="admin@auctionly.com|admin123">Operator: admin@auctionly.com</button></div></div>` : ""}
        <div class="divider"><span>or continue with</span></div>
        <div class="social-login"><button type="button" class="soc"><span class="google">G</span></button><button type="button" class="soc"><span class="facebook">f</span></button><button type="button" class="soc"><span class="apple">●</span></button></div>
        <p class="signup-text">${login ? "Don't have an account?" : "Already have an account?"}<a href="#" id="swap"> ${login ? "Sign Up" : "Login"}</a></p>
      </div>
    </div>`;
    const v = () => ({ name: document.getElementById("aName")?.value || "", email: document.getElementById("aEmail").value, password: document.getElementById("aPass").value });
    $app.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => { mode = b.dataset.mode; draw("", v()); }));
    document.getElementById("swap").onclick = (e) => { e.preventDefault(); mode = login ? "signup" : "login"; draw("", v()); };
    document.getElementById("forgot").onclick = (e) => { e.preventDefault(); draw("Password reset is not available in this demo.", v()); };
    $app.querySelectorAll(".soc").forEach((b) => (b.onclick = () => draw("Social login is not available. Use email and password.", v())));
    $app.querySelectorAll("[data-fill]").forEach((b) => (b.onclick = () => { const [email, password] = b.dataset.fill.split("|"); draw("", { email, password }); }));
    document.getElementById("authForm").onsubmit = async (e) => {
      e.preventDefault();
      const f = v();
      try {
        const d = await api("POST", login ? "/api/login" : "/api/signup", f);
        ME = d.user; await refreshMe();
        go(ME.role === "admin" ? "/admin" : "/profile");
      } catch (err) { draw(err.message, f); }
    };
  };
  draw();
}

function readImage(file) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => {
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, 800 / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.8));
      };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  });
}
const toLocalInput = (ms) => { const d = new Date(ms); return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

async function pageCreate() {
  let image = "";
  page(`
  <div class="narrow" style="max-width:820px;margin:0 auto">
    <a class="back" href="#/profile">← Back</a>
    <div class="card"><h2>Create New Auction</h2>
      <form class="form-grid" id="createForm">
        <label>Item Title<input id="cTitle" placeholder="Enter item title" /></label>
        <label>Category<select id="cCat"><option value="">Select category</option>${CATEGORIES.map(([, n]) => `<option>${esc(n)}</option>`).join("")}</select></label>
        <label>Description<textarea id="cDesc" rows="4" placeholder="Describe your item"></textarea></label>
        <div class="two">
          <label>Starting Price ($)<input id="cStart" type="number" min="1" step="any" /></label>
          <label>Minimum Increment ($)<input id="cInc" type="number" min="1" step="any" /></label>
        </div>
        <div class="two">
          <label>Start Date & Time<input id="cFrom" type="datetime-local" value="${toLocalInput(nowMs())}" /></label>
          <label>End Date & Time<input id="cTo" type="datetime-local" value="${toLocalInput(nowMs() + 3 * 86400000)}" /></label>
        </div>
        <label>Image<input id="cImg" type="file" accept="image/*" /></label>
        <img id="cPrev" class="preview hidden" alt="preview" />
        <p class="form-error" id="cErr"></p>
        <button class="primary-btn" type="submit">Create Auction</button>
      </form></div></div>`);
  document.getElementById("cImg").onchange = async (e) => {
    if (!e.target.files[0]) return;
    image = await readImage(e.target.files[0]);
    const p = document.getElementById("cPrev"); p.src = image; p.classList.remove("hidden");
  };
  document.getElementById("createForm").onsubmit = async (e) => {
    e.preventDefault();
    const val = (id) => document.getElementById(id).value;
    try {
      const d = await api("POST", "/api/auctions", {
        title: val("cTitle"), category: val("cCat"), description: val("cDesc"), start_price: val("cStart"), increment: val("cInc"),
        starts_at: new Date(val("cFrom")).getTime() || nowMs(), ends_at: new Date(val("cTo")).getTime(), image,
      });
      flash = null; go(`/auction/${d.id}`);
    } catch (err) { document.getElementById("cErr").textContent = err.message; }
  };
}

/* ---------- user account area ---------- */
const USER_TABS = [["/profile", "Dashboard", "▦"], ["/my-auctions", "My Auctions", "🏷"], ["/my-bids", "My Bids", "🔨"],
  ["/won", "Won Auctions", "🏆"], ["/notifications", "Notifications", "🔔"]];

function accountShell(path, body) {
  page(`
  <div class="account">
    <aside class="side">
      <div class="side-user"><span class="avatar">${esc(ME.name[0])}</span><div><b>${esc(ME.name)}</b><small>${esc(ME.email)}</small></div></div>
      ${USER_TABS.map(([p, l, i]) => `<a href="#${p}" class="${p === path ? "on" : ""}"><span>${i}</span>${l}${p === "/notifications" && UNREAD ? ` (${UNREAD})` : ""}</a>`).join("")}
      <a href="#/create"><span>＋</span>Sell an Item</a>
      <a href="#" id="sideLogout"><span>⎋</span>Logout</a>
    </aside>
    <main class="main">${body}</main>
  </div>`, { shell: false });
  document.getElementById("sideLogout").onclick = (e) => { e.preventDefault(); doLogout(); };
}
const pill = (cls, text) => `<span class="pill ${cls}">${esc(text)}</span>`;

async function pageProfile() {
  const [s] = await Promise.all([api("GET", "/api/my/stats")]);
  let editing = false;
  const draw = () => {
    accountShell("/profile", `
      <h2>Dashboard</h2>
      <div class="stats">
        <div class="stat"><small>Auctions Won</small><b>${s.won}</b></div>
        <div class="stat"><small>Active Bids</small><b class="c-purple">${s.active}</b></div>
        <div class="stat"><small>Items Selling</small><b class="c-orange">${s.selling}</b></div>
        <div class="stat"><small>Total Spent</small><b class="c-green">${money(s.spent)}</b></div>
      </div>
      <div class="card"><h3>Account Information</h3>
      ${editing ? `<div class="form-grid">
          <label>Full Name<input id="pName" value="${esc(ME.name)}" /></label>
          <label>Phone<input id="pPhone" value="${esc(ME.phone)}" /></label>
          <label>Address<input id="pAddr" value="${esc(ME.address)}" /></label>
          <p class="form-error" id="pErr"></p>
          <div><button class="primary-btn" id="pSave">Save</button> <button class="ghost-btn" id="pCancel">Cancel</button></div></div>`
      : `<div class="info-grid"><div>
          <p><small>Full Name</small>${esc(ME.name)}</p><p><small>Email</small>${esc(ME.email)}</p>
          <p><small>Phone</small>${esc(ME.phone) || "—"}</p><p><small>Member Since</small>${dateStr(ME.since)}</p></div>
          <div><p><small>Address</small>${esc(ME.address) || "—"}</p></div>
          <button class="ghost-btn" id="pEdit">Edit Profile</button></div>`}</div>`);
    const on = (id, fn) => { const e = document.getElementById(id); if (e) e.onclick = fn; };
    on("pEdit", () => { editing = true; draw(); });
    on("pCancel", () => { editing = false; draw(); });
    on("pSave", async () => {
      try {
        ME = (await api("PUT", "/api/profile", { name: document.getElementById("pName").value, phone: document.getElementById("pPhone").value, address: document.getElementById("pAddr").value })).user;
        editing = false; draw();
        toast("Profile saved");
      } catch (err) { document.getElementById("pErr").textContent = err.message; }
    });
  };
  draw();
}

async function pageMyAuctions() {
  const { auctions } = await api("GET", "/api/my/auctions");
  accountShell("/my-auctions", `<h2>My Auctions</h2>${auctions.length ? `<div class="card list">${auctions.map((a) => {
    const ps = a.payment?.status;
    return `<div class="row"><img src="${esc(a.image)}" alt="" /><div class="grow"><b>${esc(a.title)}</b><small>${money(a.current_price)} · ${a.bid_count} bids · ${a.status}</small>${a.payment?.address && ps !== "pending" ? `<small>📦 Ship to: ${esc(a.payment.address.name)}, ${esc(a.payment.address.line)}, ${esc(a.payment.address.city)}, ${esc(a.payment.address.state)} ${esc(a.payment.address.pin)} · ${esc(a.payment.address.phone)}</small>` : ""}</div>
      ${ps === "paid" ? `<button class="primary-btn sm" data-ship="${a.id}">Mark shipped</button>` : ""}
      ${ps === "shipped" ? pill("green", "Shipped") : ""}${ps === "pending" ? pill("orange", "Awaiting payment") : ""}
      <button class="ghost-btn sm" data-view="${a.id}">View</button></div>`;
  }).join("")}</div>` : empty('You haven\'t listed anything. <a href="#/create">Sell an item</a>')}`);
  bindViewButtons();
  document.querySelectorAll("[data-ship]").forEach((b) => (b.onclick = async () => {
    try { await api("POST", `/api/auctions/${b.dataset.ship}/ship`); toast("Marked as shipped"); route(); } catch (e) { toast(e.message); }
  }));
}

let myBidsTab = "active";
async function pageMyBids() {
  const { auctions } = await api("GET", "/api/my/bids");
  const list = auctions.filter((a) => (myBidsTab === "active" ? a.status === "live" : a.status !== "live"));
  accountShell("/my-bids", `<h2>My Bids</h2>
    <div class="tabs"><button class="${myBidsTab === "active" ? "on" : ""}" data-tab="active">Active Bids</button><button class="${myBidsTab === "history" ? "on" : ""}" data-tab="history">Bid History</button></div>
    ${list.length ? `<div class="card list">${list.map((a) => {
      const live = a.status === "live";
      const label = a.leading ? (live ? "Winning" : "Won") : live ? "Outbid" : "Lost";
      return `<div class="row"><img src="${esc(a.image)}" alt="" /><div class="grow"><b>${esc(a.title)}</b><small>Your bid ${money(a.my_best)} · Current ${money(a.current_price)}</small></div>
        ${pill(a.leading ? "green" : "red", label)}${live ? `<small>Ends in ${cd(a.ends_at)}</small>` : ""}<button class="ghost-btn sm" data-view="${a.id}">View</button></div>`;
    }).join("")}</div>` : empty("Nothing here yet.")}`);
  document.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { myBidsTab = b.dataset.tab; route(); }));
  bindViewButtons();
}

async function pageWon() {
  const { auctions } = await api("GET", "/api/my/won");
  accountShell("/won", `<h2>Won Auctions</h2>${auctions.length ? `<div class="card list">${auctions.map((a) => {
    const ps = a.payment?.status || "pending";
    return `<div class="row"><img src="${esc(a.image)}" alt="" /><div class="grow"><b>${esc(a.title)}</b><small>Winning bid ${money(a.current_price)}</small></div>
      ${pill(ps === "pending" ? "orange" : "green", ps === "pending" ? "Payment pending" : ps === "paid" ? "Paid" : "Shipped")}
      ${ps === "pending" ? `<button class="primary-btn sm" data-pay="${a.id}">Pay now</button>` : ""}</div>`;
  }).join("")}</div>` : empty("You haven't won any auctions yet.")}`);
  document.querySelectorAll("[data-pay]").forEach((b) => (b.onclick = () => go(`/checkout/${b.dataset.pay}`)));
}

async function pageNotifications() {
  const { notifications } = await api("GET", "/api/notifications");
  const icon = { outbid: "🔴", bid: "🔵", win: "🟢", pay: "🟢", info: "🟠" };
  accountShell("/notifications", `
    <div class="between"><h2>Notifications</h2>${notifications.some((n) => !n.read) ? '<button class="ghost-btn sm" id="readAll">Mark all as read</button>' : ""}</div>
    ${notifications.length ? `<div class="card list">${notifications.map((n) => `
      <div class="row notif ${n.read ? "" : "unread"}" data-nid="${n.id}" data-link="${esc(n.link)}" style="cursor:${n.link ? "pointer" : "default"}">
        <span>${icon[n.type] || "🟠"}</span><div class="grow">${esc(n.text)}</div><small>${ago(n.at)}</small></div>`).join("")}</div>` : empty("No notifications.")}`);
  const ra = document.getElementById("readAll");
  if (ra) ra.onclick = async () => { await api("POST", "/api/notifications/read", {}); await refreshMe(); route(); };
  document.querySelectorAll("[data-nid]").forEach((r) => (r.onclick = async () => {
    await api("POST", "/api/notifications/read", { id: Number(r.dataset.nid) });
    await refreshMe();
    if (r.dataset.link) go(r.dataset.link.replace(/^#/, "")); else route();
  }));
}

async function pageCheckout(id) {
  const { auction: a } = await api("GET", `/api/auctions/${id}`);
  if (!a.is_winner || !a.payment) return page(`<a class="back" href="#/won">← Back</a>${empty("Nothing to pay for here.")}`);
  const p = a.payment, total = p.amount + p.shipping, paid = p.status !== "pending";
  const METHODS = [["card", "💳", "Card"], ["upi", "📱", "UPI"], ["netbanking", "🏦", "Net Banking"], ["wallet", "👛", "Wallet"], ["paypal", "🅿", "PayPal"]];
  let method = "card";
  const summary = `
    <div class="card pay-summary"><h3>Order Summary</h3>
      <div class="row"><img src="${esc(a.image)}" alt="" /><div class="grow"><b>${esc(a.title)}</b><small>Winning bid</small></div><b>${money(p.amount)}</b></div>
      <div class="between"><span>Subtotal</span><span>${money(p.amount)}</span></div>
      <div class="between"><span>Shipping</span><span>${money(p.shipping)}</span></div>
      <div class="between total"><b>Total</b><b>${money(total)}</b></div>
      <div class="trust"><span>🔒 256-bit SSL</span><span>🛡 Buyer protection</span><span>↩ Easy refunds</span></div></div>`;
  if (paid) {
    page(`<div class="pay-wrap"><a class="back" href="#/won">← Won auctions</a><div class="pay-grid">${summary}
      <div class="card pay-success"><div class="check">✓</div><h2>Payment successful</h2><p class="desc">Thank you! Your payment of <b>${money(total)}</b> was received. The seller will ship your item soon.</p>
      ${p.address ? `<p class="desc"><small>Delivering to</small><br /><b>${esc(p.address.name)}</b>, ${esc(p.address.line)}, ${esc(p.address.city)}, ${esc(p.address.state)} ${esc(p.address.pin)} · ${esc(p.address.phone)}</p>` : ""}<p class="receipt">Receipt #AUC-${String(a.id).padStart(5, "0")} · ${esc(p.method || "card")}</p><button class="primary-btn" id="toWon">Go to Won Auctions</button></div></div></div>`);
    document.getElementById("toWon").onclick = () => go("/won");
    return;
  }
  const bankList = ["State Bank", "HDFC Bank", "ICICI Bank", "Axis Bank", "Kotak Bank", "Other bank"];
  const panel = {
    card: `<div class="credit-card"><div class="cc-chip"></div><div class="cc-num" id="ccNum">•••• •••• •••• ••••</div>
        <div class="cc-row"><div><small>Card holder</small><span id="ccName">YOUR NAME</span></div><div><small>Expires</small><span id="ccExp">MM/YY</span></div></div></div>
      <div class="form-grid"><label>Card number<input id="fNum" inputmode="numeric" maxlength="19" placeholder="1234 5678 9012 3456" /></label>
        <label>Name on card<input id="fName" placeholder="Full name" /></label>
        <div class="two"><label>Expiry<input id="fExp" maxlength="5" placeholder="MM/YY" /></label><label>CVV<input id="fCvv" type="password" maxlength="4" placeholder="•••" /></label></div></div>`,
    upi: `<div class="form-grid"><label>UPI ID<input id="fUpi" placeholder="name@bank" /></label></div><p class="hint">A collect request will be sent to your UPI app.</p>`,
    netbanking: `<div class="bank-grid">${bankList.map((b, i) => `<label class="bank"><input type="radio" name="bank" ${i ? "" : "checked"} /><span>🏦 ${b}</span></label>`).join("")}</div>`,
    wallet: `<div class="bank-grid">${["Paytm", "PhonePe", "Amazon Pay", "Mobikwik"].map((b, i) => `<label class="bank"><input type="radio" name="wal" ${i ? "" : "checked"} /><span>👛 ${b}</span></label>`).join("")}</div>`,
    paypal: `<p class="hint">You will be redirected to PayPal to log in and approve this payment.</p>`,
  };
  page(`<div class="pay-wrap"><a class="back" href="#/won">← Back</a>
    <div class="steps"><span class="done">1 Bid won</span><span class="on">2 Payment</span><span>3 Confirmation</span></div>
    <div class="pay-grid">${summary}
      <div class="card"><h3>Pay securely</h3>
        <h4 class="sub">Delivery address</h4>
        <div class="form-grid addr">
          <div class="two"><label>Full name<input id="dName" value="${esc(ME.name)}" /></label><label>Phone<input id="dPhone" value="${esc(ME.phone)}" /></label></div>
          <label>Address line<input id="dLine" placeholder="House no., street, area" value="${esc(ME.address)}" /></label>
          <div class="two"><label>City<input id="dCity" /></label><label>State<input id="dState" /></label></div>
          <label>PIN / ZIP code<input id="dPin" inputmode="numeric" maxlength="10" /></label></div>
        <h4 class="sub">Payment method</h4>
        <div class="pm-tabs">${METHODS.map(([v, i, l]) => `<button type="button" class="${v === method ? "on" : ""}" data-pm="${v}"><span>${i}</span>${l}</button>`).join("")}</div>
        <div id="pmBody">${panel[method]}</div>
        <p class="form-error" id="payErr"></p>
        <button class="primary-btn pay-btn" id="payBtn">🔒 Pay ${money(total)}</button>
        <p class="note">Demo gateway — nothing is charged and no card details are sent or stored.</p></div></div></div>
    <div id="payOverlay" class="overlay hidden"><div class="spinner"></div><p>Processing payment…</p></div>`);
  const bindCard = () => {
    const num = document.getElementById("fNum"); if (!num) return;
    const set = (id, v) => (document.getElementById(id).textContent = v);
    num.oninput = () => { num.value = num.value.replace(/\D/g, "").slice(0, 16).replace(/(.{4})/g, "$1 ").trim(); set("ccNum", num.value.padEnd(19, "•").replace(/•{4}(?=•)/g, "$& ").slice(0, 19) || "•••• •••• •••• ••••"); };
    document.getElementById("fName").oninput = (e) => set("ccName", e.target.value.toUpperCase() || "YOUR NAME");
    const ex = document.getElementById("fExp");
    ex.oninput = () => { let v = ex.value.replace(/\D/g, "").slice(0, 4); if (v.length > 2) v = v.slice(0, 2) + "/" + v.slice(2); ex.value = v; set("ccExp", v || "MM/YY"); };
  };
  bindCard();
  document.querySelectorAll("[data-pm]").forEach((b) => (b.onclick = () => {
    method = b.dataset.pm;
    document.querySelectorAll("[data-pm]").forEach((x) => x.classList.toggle("on", x === b));
    document.getElementById("pmBody").innerHTML = panel[method]; bindCard();
  }));
  document.getElementById("payBtn").onclick = async () => {
    const val = (id) => document.getElementById(id).value.trim();
    const address = { name: val("dName"), phone: val("dPhone"), line: val("dLine"), city: val("dCity"), state: val("dState"), pin: val("dPin") };
    if (Object.values(address).some((v) => !v)) { document.getElementById("payErr").textContent = "Please fill in your full delivery address."; return; }
    document.getElementById("payErr").textContent = "";
    document.getElementById("payOverlay").classList.remove("hidden");
    try {
      await new Promise((r) => setTimeout(r, 1800));           // fake gateway delay
      await api("POST", `/api/auctions/${a.id}/pay`, { method, address });
      await refreshMe(); route();
    } catch (e) {
      document.getElementById("payOverlay").classList.add("hidden");
      document.getElementById("payErr").textContent = e.message;
    }
  };
}

/* ---------- operator (admin) area ---------- */
const ADMIN_TABS = [["/admin", "Dashboard", "▦"], ["/admin/users", "Users", "👥"], ["/admin/auctions", "Auctions", "🏷"], ["/admin/bids", "Bids", "🔨"], ["/admin/payments", "Payments", "💳"]];
const stClass = { live: "green", upcoming: "blue", ended: "gray", removed: "red", pending: "orange", paid: "green", shipped: "green" };

function adminShell(path, body) {
  page(`
  <div class="account">
    <aside class="side dark">
      <div class="side-user"><span class="avatar">A</span><div><b>Operator</b><small>${esc(ME.email)}</small></div></div>
      ${ADMIN_TABS.map(([p, l, i]) => `<a href="#${p}" class="${p === path ? "on" : ""}"><span>${i}</span>${l}</a>`).join("")}
      <a href="#" id="sideLogout"><span>⎋</span>Logout</a>
    </aside>
    <main class="main">${body}</main>
  </div>`, { shell: false });
  document.getElementById("sideLogout").onclick = (e) => { e.preventDefault(); doLogout(); };
}
const table = (heads, rows) => `<table class="table"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${heads.length}">Nothing here yet.</td></tr>`}</tbody></table>`;

async function pageAdmin(path) {
  if (ME.role !== "admin") return page(empty("Operator access only."));
  if (path === "/admin/users") {
    const { users } = await api("GET", "/api/admin/users");
    adminShell(path, `<h2>Users</h2>${table(["Name", "Email", "Role", "Joined", "Status", ""], users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role === "admin" ? "Operator" : "User"}</td><td>${dateStr(u.since)}</td>
      <td>${pill(u.blocked ? "red" : "green", u.blocked ? "Blocked" : "Active")}</td>
      <td>${u.role !== "admin" ? `<button class="ghost-btn sm" data-block="${u.id}">${u.blocked ? "Unblock" : "Block"}</button>` : ""}</td></tr>`))}`);
    document.querySelectorAll("[data-block]").forEach((b) => (b.onclick = async () => { await api("POST", `/api/admin/users/${b.dataset.block}/block`); route(); }));
  } else if (path === "/admin/auctions") {
    const { auctions } = await api("GET", "/api/admin/auctions");
    adminShell(path, `<h2>Auctions</h2>${table(["Item", "Seller", "Current Bid", "Bids", "Status", "Actions"], auctions.map((a) => `<tr><td>${esc(a.title)}</td><td>${esc(a.seller_name)}</td><td>${money(a.current_price)}</td><td>${a.bid_count}</td>
      <td>${pill(stClass[a.status], a.status)}</td><td class="actions"><button class="ghost-btn sm" data-view="${a.id}">View</button>
      ${a.status === "live" ? `<button class="ghost-btn sm" data-end="${a.id}">End now</button>` : ""}
      ${a.status !== "removed" && a.status !== "ended" ? `<button class="danger-btn sm" data-rm="${a.id}" data-title="${esc(a.title)}">Remove</button>` : ""}</td></tr>`))}`);
    bindViewButtons();
    document.querySelectorAll("[data-end]").forEach((b) => (b.onclick = async () => { await api("POST", `/api/admin/auctions/${b.dataset.end}/end`); toast("Auction ended"); route(); }));
    document.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = async () => {
      if (!confirm(`Remove "${b.dataset.title}"?`)) return;
      await api("POST", `/api/admin/auctions/${b.dataset.rm}/remove`); toast("Auction removed"); route();
    }));
  } else if (path === "/admin/bids") {
    const { bids } = await api("GET", "/api/admin/bids");
    adminShell(path, `<h2>All Bids</h2>${table(["Item", "Bidder", "Amount", "When"], bids.map((b) => `<tr><td>${esc(b.title)}</td><td>${esc(b.bidder)}</td><td>${money(b.amount)}</td><td>${ago(b.at)}</td></tr>`))}`);
  } else if (path === "/admin/payments") {
    const { payments } = await api("GET", "/api/admin/payments");
    adminShell(path, `<h2>Payments</h2>${table(["Item", "Buyer", "Seller", "Amount (incl. shipping)", "Status"], payments.map((p) => `<tr><td>${esc(p.title)}</td><td>${esc(p.buyer)}</td><td>${esc(p.seller)}</td><td>${money(p.amount)}</td><td>${pill(stClass[p.status], p.status)}</td></tr>`))}`);
  } else {
    const s = await api("GET", "/api/admin/stats");
    adminShell("/admin", `<h2>Dashboard</h2>
      <div class="stats">
        <div class="stat"><small>Total Users</small><b>${s.users}</b></div>
        <div class="stat"><small>Active Auctions</small><b class="c-green">${s.active_auctions}</b></div>
        <div class="stat"><small>Total Bids</small><b class="c-purple">${s.bids}</b></div>
        <div class="stat"><small>Total Transactions</small><b class="c-orange">${money(s.transactions)}</b></div>
      </div>
      <h3>Recent Auctions</h3>
      ${table(["Item", "Seller", "Current Bid", "Status"], s.recent.map((a) => `<tr><td>${esc(a.title)}</td><td>${esc(a.seller_name)}</td><td>${money(a.current_price)}</td><td>${pill(stClass[a.status], a.status)}</td></tr>`))}
      <p style="margin-top:24px"><button class="ghost-btn sm" id="resetDemo">Reset demo data</button></p>`);
    document.getElementById("resetDemo").onclick = async () => {
      if (!confirm("Reset ALL data back to the demo data?")) return;
      await api("POST", "/api/admin/reset"); ME = null; UNREAD = 0; go("/login"); route();
    };
  }
}

function pageHow() {
  const steps = [["1. Create an account", "Sign up for free in seconds."], ["2. Find an item", "Browse live auctions by category."],
    ["3. Place your bid", "Bid at least the minimum increment above the current price."], ["4. Win & pay", "If you hold the top bid when time runs out, pay securely at checkout."]];
  page(`<div style="max-width:820px;margin:0 auto"><h2>How it Works</h2>${steps.map(([t, d]) => `<div class="card"><h3>${t}</h3><p class="desc">${d}</p></div>`).join("")}</div>`);
}
function pageAbout() {
  page('<div style="max-width:820px;margin:0 auto"><h2>About Us</h2><div class="card"><p class="desc">Auctionly is a mini online auction platform where anyone can list items and bid in real time. Operators moderate users and auctions to keep the marketplace safe.</p></div></div>');
}

/* ------------------------------------------------------------------- router */
const NEEDS_LOGIN = /^\/(create|profile|my-auctions|my-bids|won|notifications|checkout\/\d+|admin.*)$/;

let lastHash = null;
async function route() {
  const token = ++renderToken;
  const hash = location.hash.replace(/^#/, "") || "/";
  const navigated = hash !== lastHash;
  lastHash = hash;
  const [path, query = ""] = hash.split("?");
  try {
    if (NEEDS_LOGIN.test(path) && !ME) return go("/login");
    let m;
    if (path === "/") await pageHome();
    else if (path === "/login") await pageLogin();
    else if (path === "/browse") await pageBrowse(query);
    else if ((m = path.match(/^\/auction\/(\d+)$/))) await pageDetail(m[1]);
    else if (path === "/create") await pageCreate();
    else if (path === "/profile") await pageProfile();
    else if (path === "/my-auctions") await pageMyAuctions();
    else if (path === "/my-bids") await pageMyBids();
    else if (path === "/won") await pageWon();
    else if (path === "/notifications") await pageNotifications();
    else if ((m = path.match(/^\/checkout\/(\d+)$/))) await pageCheckout(m[1]);
    else if (path.startsWith("/admin")) await pageAdmin(path);
    else if (path === "/how-it-works") pageHow();
    else if (path === "/about") pageAbout();
    else page(empty('Page not found. <a href="#/">Go home</a>'));
  } catch (err) {
    if (token !== renderToken) return;
    if (err.status === 401) { ME = null; return go("/login"); }
    page(empty(esc(err.message || "Something went wrong.")));
  }
  $app.classList.toggle("animate", navigated);
  if (navigated) window.scrollTo(0, 0);
}

/* countdown tick (every second) + background refresh (every 5 s) */
setInterval(() => {
  let expired = false;
  document.querySelectorAll(".cd").forEach((el) => {
    const left = Number(el.dataset.end) - nowMs();
    el.textContent = timeLeft(left);
    if (left <= 0 && !el.dataset.done) { el.dataset.done = "1"; expired = true; }
  });
  if (expired) setTimeout(route, 1200);
}, 1000);

const LIVE_PAGES = /^\/(auction\/\d+|my-bids|my-auctions|won|notifications|admin.*)?$/;   // pages with no forms
setInterval(async () => {
  const el = document.activeElement;
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;      // don't wipe what the user is typing
  const hash = location.hash.replace(/^#/, "") || "/";
  if (!LIVE_PAGES.test(hash.split("?")[0]) || document.hidden) return;
  if (document.querySelector("#bidAmount")?.value || document.querySelector("#pName")) return;   // unsaved input on screen
  try { await refreshMe(); } catch { /* offline */ }
  route();
}, 10000);

window.addEventListener("hashchange", route);
(async () => {
  try { await refreshMe(); } catch { /* ignore */ }
  route();
})();
