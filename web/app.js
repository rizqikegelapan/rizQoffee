const MENUS = [
  { key: "dashboard", label: "Dashboard",               module: null },   // publik
  { key: "kasir",     label: "POS Kasir",               module: "kasir" },
  { key: "stok",      label: "Stok",                    module: "stok" },
  { key: "finansial", label: "Finansial & Operasional", module: "finansial" },
  { key: "admin",     label: "Admin",                   module: "admin" },
];

let session = null;     // { token, user: { username, full_name, role, modules }, skipPin }
let active = null;
let search = "";
let menu = [], groups = [], addonMap = {};
let cart = {};          // id menu -> { id, name, price, qty, addons: [id opsi] }
let editing = null;     // id menu yang sedang diatur opsinya
let clockTimer = null;

const $ = s => document.querySelector(s);
const rp = n => "Rp " + Number(n).toLocaleString("id-ID");
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hideModal = () => { const m = $("#modal"); m.hidden = true; m.innerHTML = ""; };

async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  if (session) headers.Authorization = "Bearer " + session.token;
  const res = await fetch("/api" + path, {
    method: opts.method || "GET", headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Terjadi kesalahan");
    err.code = data.code; err.status = res.status;
    if (data.code === "UNAUTH" && session) sessionEnded(err.message);
    else if (data.code === "LOCKED") lockedByServer();
    throw err;
  }
  return data;
}

let toastTimer = null;
function showToast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}

/* ---------------- Login, PIN, Akun ---------------- */
function askLogin() {
  return new Promise(resolve => {
    const modal = $("#modal");
    modal.innerHTML = `
      <div class="box">
        <h3>Login rizQoffee</h3>
        <label class="lbl">Username</label><input id="lu" autocomplete="username" maxlength="40">
        <label class="lbl">Password</label><input id="lp" type="password" autocomplete="current-password">
        <p id="err" class="err"></p>
        <div class="row"><button id="batal" class="ghost">Batal</button><button id="ok" class="green">Masuk</button></div>
      </div>`;
    modal.hidden = false;
    $("#lu").focus();
    const close = v => { hideModal(); resolve(v); };
    const submit = async () => {
      $("#ok").disabled = true;
      try {
        const r = await api("/auth/login", { method: "POST", body: { username: $("#lu").value, password: $("#lp").value } });
        session = { token: r.token, user: r.user, skipPin: true };
        renderWho(); renderNav();
        close(true);
      } catch (e) {
        $("#err").textContent = e.message;
        $("#ok").disabled = false;
        $("#lp").value = ""; $("#lp").focus();
      }
    };
    $("#batal").onclick = () => close(false);
    $("#ok").onclick = submit;
    $("#lp").onkeydown = e => { if (e.key === "Enter") submit(); };
    $("#lu").onkeydown = e => { if (e.key === "Enter") $("#lp").focus(); };
  });
}

function askPin() {
  return new Promise(resolve => {
    const modal = $("#modal");
    modal.innerHTML = `
      <div class="box">
        <h3>Masukkan PIN</h3>
        <small style="margin:0 0 10px">${esc(session.user.full_name || session.user.username)} · ${esc(session.user.role)}</small>
        <input id="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off">
        <p id="err" class="err"></p>
        <div class="row"><button id="batal" class="ghost">Batal</button><button id="ok" class="green">Buka</button></div>
      </div>`;
    modal.hidden = false;
    $("#pin").focus();
    const close = v => { hideModal(); resolve(v); };
    const submit = async () => {
      try {
        await api("/auth/pin", { method: "POST", body: { pin: $("#pin").value } });
        close(true);
      } catch (e) {
        if (e.code === "UNAUTH") return close(false);     // sesi dihentikan server
        $("#err").textContent = e.message;
        $("#pin").value = ""; $("#pin").focus();
      }
    };
    $("#batal").onclick = () => close(false);
    $("#ok").onclick = submit;
    $("#pin").onkeydown = e => { if (e.key === "Enter") submit(); };
  });
}

function openAccount() {
  const u = session.user;
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide">
      <h3>Akun Saya</h3>
      <p style="margin:0 0 8px"><b>${esc(u.full_name)}</b> (${esc(u.username)})<small>Role: ${esc(u.role)} · modul: ${u.modules.map(esc).join(", ")}</small></p>
      <label class="lbl">Ganti password</label>
      <input id="op" type="password" placeholder="Password lama" autocomplete="current-password">
      <input id="np" type="password" placeholder="Password baru (min 8, huruf + angka)" autocomplete="new-password" style="margin-top:6px">
      <button id="gp" class="ghost big">Ganti Password</button>
      <label class="lbl">Ganti PIN</label>
      <input id="pp" type="password" placeholder="Password saat ini" autocomplete="current-password">
      <input id="npin" type="password" inputmode="numeric" maxlength="6" placeholder="PIN baru (4–6 angka)" style="margin-top:6px">
      <button id="gn" class="ghost big">Ganti PIN</button>
      <p id="err" class="err"></p>
      <div class="row"><button id="tutup" class="green">Tutup</button></div>
    </div>`;
  modal.hidden = false;
  const say = (msg, ok) => { $("#err").style.color = ok ? "#12805c" : "#c0392b"; $("#err").textContent = msg; };
  $("#tutup").onclick = hideModal;
  $("#gp").onclick = async () => {
    try { await api("/auth/change-password", { method: "POST", body: { old: $("#op").value, password: $("#np").value } });
      $("#op").value = $("#np").value = ""; say("Password diganti", true); } catch (e) { say(e.message); }
  };
  $("#gn").onclick = async () => {
    try { await api("/auth/change-pin", { method: "POST", body: { password: $("#pp").value, pin: $("#npin").value } });
      $("#pp").value = $("#npin").value = ""; say("PIN diganti", true); } catch (e) { say(e.message); }
  };
}

function renderWho() {
  const w = $("#whoami");
  if (!session) {
    w.innerHTML = `<button id="loginbtn" class="ghost small">🔑 Masuk</button>`;
    $("#loginbtn").onclick = () => askLogin();
    return;
  }
  const u = session.user;
  w.innerHTML = `<div class="who"><b>${esc(u.full_name || u.username)}</b><small>${esc(u.role)}</small><button id="akunbtn" class="ghost small">Akun Saya</button></div>`;
  $("#akunbtn").onclick = openAccount;
}

/* ---------------- Navigasi & Kunci ---------------- */
const IDLE_MS = 60000;   // kunci otomatis setelah 1 menit tanpa aktivitas (ubah di sini)
let idleTimer = null, carTimer = null, lockNotice = "";

function renderNav() {
  $("#nav").innerHTML = MENUS.map(m => {
    const denied = session && m.module && !session.user.modules.includes(m.module);
    return `<button data-key="${m.key}" class="${m.key === active ? "active" : ""} ${denied ? "denied" : ""}">${m.label}${denied ? " 🔒" : ""}</button>`;
  }).join("");
  document.querySelectorAll("#nav button").forEach(b => b.onclick = () => go(b.dataset.key));
}

// Kunci layar di server (PIN diperlukan lagi)
function lockServer() {
  if (!session) return;
  session.skipPin = false;
  fetch("/api/auth/lock", { method: "POST", headers: { Authorization: "Bearer " + session.token }, keepalive: true }).catch(() => {});
}

function armIdle() {
  clearTimeout(idleTimer);
  const m = MENUS.find(x => x.key === active);
  if (m && m.module) idleTimer = setTimeout(autoLock, IDLE_MS);
}
["click", "keydown", "mousemove", "touchstart"].forEach(ev => document.addEventListener(ev, armIdle, { passive: true }));

function autoLock() {
  lockServer();
  hideModal();
  lockNotice = "Terkunci otomatis karena 1 menit tanpa aktivitas. Masukkan PIN lagi untuk membuka menu.";
  active = null;
  go("dashboard");
}

function lockedByServer() {
  hideModal();
  lockNotice = "Layar terkunci. Masukkan PIN lagi untuk membuka menu.";
  active = null;
  go("dashboard");
}

function sessionEnded(msg) {
  session = null;
  hideModal();
  lockNotice = msg || "Sesi berakhir. Silakan login lagi.";
  active = null;
  renderWho();
  go("dashboard");
}

async function go(key) {
  const m = MENUS.find(x => x.key === key);
  if (key === active) { armIdle(); return renderPage(); }        // menu yang sama: refresh tanpa PIN ulang
  if (m.module) {
    if (!session && !(await askLogin())) return;                 // 1) login
    try { await api("/auth/check/" + m.module); }                // 2) hak akses (RBAC) dicek server
    catch (e) { if (e.code === "FORBIDDEN") showToast("🚫 " + e.message); return; }
    if (session.skipPin) session.skipPin = false;                // habis login: PIN dilewati sekali
    else if (!(await askPin())) return;                          // 3) PIN setiap pindah menu
  } else {
    lockServer();
  }
  active = key;
  renderNav();
  renderPage();
  armIdle();
}

async function renderPage() {
  clearInterval(clockTimer);
  clearInterval(carTimer);
  try {
    if (active === "dashboard") return renderDashboard();
    if (active === "kasir") return await renderKasir();
    if (active === "stok") return await renderStok();
    if (active === "finansial") return await renderFin();
    if (active === "admin") return await renderAdmin();
  } catch (e) {
    if (e.code === "UNAUTH" || e.code === "LOCKED") return;
    $("#main").innerHTML = `<div><h2>Oops</h2><p class="err">${esc(e.message)}</p></div>`;
  }
}

/* ---------------- Dashboard ---------------- */
const FAKTA = [
  "Espresso yang baik biasanya diekstrak 25–30 detik.",
  "Tawarkan upsize dan topping ke setiap pelanggan, itu menambah rata-rata nilai pesanan.",
  "Biji kopi paling enak dipakai 1–4 minggu setelah roasting.",
  "Catat bahan yang expired di menu Stok supaya laporan rapi.",
  "Senyum dan sapa pelanggan dalam 5 detik pertama, itu bikin mereka balik lagi.",
  "Air dengan suhu 90–96°C ideal untuk menyeduh kopi.",
  "Susu yang dipanaskan lebih dari 70°C rasanya jadi gosong dan kurang manis.",
];

function renderDashboard() {
  $("#main").innerHTML = `
    <div class="dash">
      ${lockNotice ? `<div class="flash warnflash">🔒 ${esc(lockNotice)}</div>` : ""}
      <div class="hero">
        <div>
          <p id="tgl"></p>
          <h1 id="salam"></h1>
          <p>Have a nice day, Jangan lupa tersenyum hari ini!! ☕</p>
        </div>
        <div class="clock" id="jam"></div>
      </div>

      <div class="carousel" id="car">
        <div class="track" id="track"><div class="slide c-green"><div class="stxt"><h2>Memuat info…</h2></div></div></div>
        <button class="car-btn prev" id="prev">‹</button>
        <button class="car-btn next" id="next">›</button>
        <div class="dots" id="dots"></div>
      </div>

      <div class="cols">
        <div class="panel" id="chk"><p class="muted">Memuat checklist...</p></div>
        <div>
          <div class="panel" id="today" style="margin-bottom:14px"><h3>👥 Yang Jaga Hari Ini</h3><p class="muted">Memuat...</p></div>
          <div class="panel" style="margin-bottom:14px"><h3>💡 Tahukah kamu?</h3><p id="fakta" style="margin:0"></p></div>
          <div class="quick">
            <button data-go="kasir">🧾 Buka POS Kasir</button>
            <button data-go="stok">📦 Cek Stok</button>
            <button data-go="finansial">📈 Finansial &amp; Operasional</button>
          </div>
        </div>
      </div>
    </div>`;
  lockNotice = "";

  const tick = () => {
    const d = new Date(), h = d.getHours();
    $("#salam").textContent = (h < 11 ? "Selamat pagi" : h < 15 ? "Selamat siang" : h < 18 ? "Selamat sore" : "Selamat malam") + "! 👋";
    $("#tgl").textContent = d.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    $("#jam").textContent = d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(/\./g, ":");
  };
  tick();
  clockTimer = setInterval(tick, 1000);
  $("#fakta").textContent = FAKTA[new Date().getDate() % FAKTA.length];
  document.querySelectorAll("[data-go]").forEach(b => b.onclick = () => go(b.dataset.go));

  fetch("/api/promos").then(r => r.json()).then(list => {
    if (!list.length) list = [{ tag: "INFO", title: "Selamat datang!", body: "Belum ada promo. Tambahkan lewat Finansial & Operasional › Promo & Voucher.", icon: "☕", color: "green" }];
    $("#track").innerHTML = list.map(p => `
      <div class="slide c-${esc(p.color)}">
        <div class="stxt"><span class="pill">${esc(p.tag)}</span><h2>${esc(p.title)}</h2><p>${esc(p.body)}</p></div>
        <div class="sico">${esc(p.icon)}</div>
      </div>`).join("");
    initCarousel(list.length);
  }).catch(() => { $("#track").innerHTML = `<div class="slide c-blue"><div class="stxt"><h2>Info tidak bisa dimuat</h2></div></div>`; });

  loadChecklist();

  fetch("/api/jadwal-hari-ini").then(r => r.json()).then(rows => {
    const lbl = { 1: "Shift 1 (07.00–15.00)", 2: "Shift 2 (15.00–23.00)" };
    $("#today").innerHTML = `<h3>👥 Yang Jaga Hari Ini</h3>` + (rows.length
      ? rows.map(r => `<div class="sumrow"><span>${lbl[r.shift]}</span><b>${r.names.map(esc).join(", ")}</b></div>`).join("")
      : `<p class="muted">Belum ada jadwal untuk hari ini.</p>`);
  }).catch(() => {});
}

function initCarousel(n) {
  const car = $("#car"), track = $("#track"), dots = $("#dots");
  if (!car) return;
  const idx = () => Math.round(track.scrollLeft / track.clientWidth);
  const show = i => track.scrollTo({ left: (((i % n) + n) % n) * track.clientWidth, behavior: "smooth" });
  dots.innerHTML = Array.from({ length: n }, (_, i) => `<i data-i="${i}"></i>`).join("");
  const upd = () => dots.querySelectorAll("i").forEach((d, k) => d.classList.toggle("on", k === idx()));
  upd();
  track.onscroll = upd;
  $("#prev").onclick = () => show(idx() - 1);
  $("#next").onclick = () => show(idx() + 1);
  dots.onclick = e => { const d = e.target.closest("[data-i]"); if (d) show(+d.dataset.i); };
  let hover = false;
  car.onmouseenter = () => hover = true;
  car.onmouseleave = () => hover = false;
  carTimer = setInterval(() => { if (!hover && n > 1) show(idx() + 1); }, 6000);

  // geser dengan mouse (sentuhan/trackpad sudah otomatis)
  let down = false, sx = 0, sl = 0;
  track.onpointerdown = e => {
    if (e.pointerType === "touch") return;
    down = true; sx = e.clientX; sl = track.scrollLeft;
    track.style.scrollSnapType = "none"; track.style.scrollBehavior = "auto";
  };
  track.onpointermove = e => { if (down) track.scrollLeft = sl - (e.clientX - sx); };
  const end = () => {
    if (!down) return;
    down = false;
    track.style.scrollSnapType = ""; track.style.scrollBehavior = "";
    show(idx());
  };
  track.onpointerup = end; track.onpointerleave = end; track.onpointercancel = end;
}

async function loadChecklist() {
  try {
    const items = await (await fetch("/api/checklist")).json();
    drawChecklist(items);
  } catch (e) { $("#chk") && ($("#chk").innerHTML = `<p class="muted">Checklist tidak bisa dimuat.</p>`); }
}

function drawChecklist(items) {
  const box = $("#chk");
  if (!box) return;
  const done = items.filter(i => i.done).length;
  const pct = items.length ? Math.round(done / items.length * 100) : 0;
  const sec = name => {
    const list = items.filter(i => i.section === name);
    return list.length ? `<div class="gl">${name === "Buka" ? "🌅 Sebelum Buka" : "🌙 Sebelum Tutup"}</div>` +
      list.map(i => `<label class="chk ${i.done ? "done" : ""}"><input type="checkbox" data-id="${i.id}" ${i.done ? "checked" : ""}><span>${esc(i.label)}</span></label>`).join("") : "";
  };
  box.innerHTML = `
    <h3>✅ Checklist Harian</h3>
    <div class="prog"><div style="width:${pct}%"></div></div>
    <small>${done} dari ${items.length} selesai${pct === 100 ? " 🎉" : ""}</small>
    ${sec("Buka")}${sec("Tutup")}`;
  box.onchange = async e => {
    const cb = e.target.closest("[data-id]");
    if (!cb) return;
    if (!session) { cb.checked = !cb.checked; showToast("Login dulu untuk mencentang checklist"); return; }
    try {
      const r = await api(`/checklist/${cb.dataset.id}/toggle`, { method: "POST" });
      items.find(i => i.id == cb.dataset.id).done = r.done;
      drawChecklist(items);
    } catch (err) { cb.checked = !cb.checked; showToast(err.message); }
  };
}

/* ---------------- POS Kasir ---------------- */
async function renderKasir() {
  {
    const d = await api("/pos-data", {}, "kasir");
    menu = d.menu; groups = d.groups;
    addonMap = {};
    groups.forEach(g => g.addons.forEach(a => addonMap[a.id] = a));
    Object.keys(cart).forEach(id => {                 // buang menu yang sudah dihapus
      const m = menu.find(x => x.id == id);
      if (!m) delete cart[id]; else { cart[id].name = m.name; cart[id].price = m.price; }
    });
    if (editing && !cart[editing]) editing = null;
  }
  $("#main").innerHTML = `
    <section class="left">
      <h2>Pencarian Menu</h2>
      <input id="search" placeholder="Ketik nama menu, misal: ame" autocomplete="off">
      <div id="results"></div>
    </section>
    <section class="right">
      <h2>Detail Pesanan</h2>
      <div class="panel" id="order"></div>
    </section>`;
  $("#search").value = search;
  $("#search").oninput = e => { search = e.target.value; drawResults(); };
  drawResults();
  drawOrder();
  $("#search").focus();
}

const unitPrice = l => l.price + l.addons.reduce((s, id) => s + addonMap[id].price, 0);
const defaultAddons = () => groups.flatMap(g => g.addons.filter(a => a.is_default).map(a => a.id));

function changeQty(id, d) {
  if (!cart[id]) {
    if (d < 0) return;
    const m = menu.find(x => x.id === id);
    cart[id] = { id, name: m.name, price: m.price, qty: 0, addons: defaultAddons() };
    editing = id;
  }
  cart[id].qty += d;
  if (cart[id].qty <= 0) { delete cart[id]; if (editing === id) editing = null; }
  drawResults();
  drawOrder();
}

function drawResults() {
  const box = $("#results");
  const q = search.trim().toLowerCase();
  if (!q) { box.innerHTML = ""; return; }
  const list = menu.filter(m => m.name.toLowerCase().includes(q));
  box.innerHTML = list.length ? list.map(m => `
    <div class="card">
      <div><b>${esc(m.name)}</b><div class="price">${rp(m.price)}</div></div>
      <div class="qty">
        <button data-dec="${m.id}">−</button>
        <span>${cart[m.id] ? cart[m.id].qty : 0}</span>
        <button data-inc="${m.id}">+</button>
      </div>
    </div>`).join("") : `<p class="muted">Menu tidak ditemukan</p>`;
  box.onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.inc) changeQty(+b.dataset.inc, 1);
    if (b.dataset.dec) changeQty(+b.dataset.dec, -1);
  };
}

function toggleAddon(id) {
  const l = cart[editing];
  const a = addonMap[id];
  const g = groups.find(x => x.code === a.grp);
  if (l.addons.includes(id)) {
    if (!g.multi) return;                     // pilihan tunggal: tidak bisa dikosongkan
    l.addons = l.addons.filter(x => x !== id);
  } else {
    if (!g.multi) l.addons = l.addons.filter(x => addonMap[x].grp !== g.code);
    l.addons.push(id);
  }
  drawOrder();
}

function drawOrder() {
  const items = Object.values(cart);
  const subtotal = items.reduce((s, l) => s + unitPrice(l) * l.qty, 0);
  const box = $("#order");

  const lines = items.map(l => {
    const names = l.addons.map(id => addonMap[id].name).join(", ");
    return `<div class="line ${l.id === editing ? "sel" : ""}" data-edit="${l.id}">
      <div><b>${l.qty}× ${esc(l.name)}</b><small>${esc(names)}</small></div>
      <span>${rp(unitPrice(l) * l.qty)}</span>
    </div>`;
  }).join("");

  let opts = "";
  if (editing && cart[editing]) {
    const l = cart[editing];
    opts = `<div class="opts"><b>Opsi: ${esc(l.name)}</b>` + groups.map(g => `
      <div class="gl">${esc(g.label)}${g.multi ? " (boleh lebih dari satu)" : ""}</div>
      <div class="chips">${g.addons.map(a => `
        <button class="chip ${l.addons.includes(a.id) ? "on" : ""}" data-addon="${a.id}">
          ${esc(a.name)}${a.price ? `<small>+${rp(a.price)}</small>` : ""}
        </button>`).join("")}</div>`).join("") + `</div>`;
  }

  box.innerHTML = `
    ${lines || `<p class="muted">Belum ada pesanan</p>`}
    ${items.length ? `<p class="muted" style="font-size:12px">Klik item untuk mengatur opsi (ukuran, topping, kemasan).</p>` : ""}
    ${opts}
    <div class="total"><span>Total</span><b>${rp(subtotal)}</b></div>
    <button id="bayar" class="green big" ${items.length ? "" : "disabled"}>BAYAR</button>
    ${items.length ? `<button id="kosong" class="ghost big">Kosongkan Pesanan</button>` : ""}`;

  box.onclick = e => {
    const chip = e.target.closest("[data-addon]");
    if (chip) return toggleAddon(+chip.dataset.addon);
    const line = e.target.closest("[data-edit]");
    if (line) { editing = +line.dataset.edit; return drawOrder(); }
    if (e.target.id === "bayar") return openPayment();
    if (e.target.id === "kosong") { cart = {}; editing = null; drawResults(); drawOrder(); }
  };
}

/* ---------------- Pembayaran ---------------- */
function fakeQR() {
  const n = 21; let s = 7, cells = "";
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const finder = (x, y) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
    if (!finder(x, y) && rnd() > 0.5) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  const eye = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`;
  return `<svg viewBox="-1 -1 ${n + 2} ${n + 2}" width="170" height="170"><rect x="-1" y="-1" width="${n + 2}" height="${n + 2}" fill="#fff"/>${cells}${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}</svg>`;
}

function openPayment() {
  const items = Object.values(cart);
  if (!items.length) return;
  const subtotal = items.reduce((s, l) => s + unitPrice(l) * l.qty, 0);
  let discount = 0, vcode = "", method = "cash";
  const total = () => subtotal - discount;
  const modal = $("#modal");

  modal.innerHTML = `
    <div class="box wide">
      <h3>Pembayaran</h3>
      <div class="sumrow"><span>Subtotal</span><b>${rp(subtotal)}</b></div>
      <div class="sumrow" id="disc" hidden><span>Voucher</span><b id="discv"></b></div>
      <div class="total"><span>Total</span><b id="tot"></b></div>
      <div class="vrow"><input id="vcode" placeholder="Kode voucher (opsional)"><button id="vpakai" class="ghost">Pakai</button></div>
      <p id="vmsg" class="err"></p>
      <div class="tabs">
        <button class="chip on" data-m="cash">💵 Tunai</button>
        <button class="chip" data-m="qris">📱 QRIS</button>
      </div>
      <div id="mpanel"></div>
      <p id="err" class="err"></p>
      <div class="row">
        <button id="batal" class="ghost">Batal</button>
        <button id="selesai" class="green">Selesai &amp; Cetak Struk</button>
      </div>
    </div>`;
  modal.hidden = false;

  const refresh = () => {
    $("#tot").textContent = rp(total());
    $("#disc").hidden = discount === 0;
    $("#discv").textContent = "− " + rp(discount);
    drawMethod();
  };

  const updateChange = () => {
    const v = parseInt($("#cash").value) || 0;
    $("#kembali").textContent = v >= total() ? rp(v - total()) : "Kurang " + rp(total() - v);
  };

  function drawMethod() {
    if (method === "qris") {
      $("#mpanel").innerHTML = `<div class="qr">${fakeQR()}
        <small>QR contoh (demo). QRIS sungguhan butuh payment gateway seperti Midtrans atau Xendit.</small>
        <p>Total bayar: <b>${rp(total())}</b></p></div>`;
    } else {
      $("#mpanel").innerHTML = `
        <input id="cash" type="number" inputmode="numeric" placeholder="Nominal uang diterima">
        <div class="chips" style="margin-top:8px">
          <button class="chip" data-q="${total()}">Uang pas</button>
          <button class="chip" data-q="50000">50.000</button>
          <button class="chip" data-q="100000">100.000</button>
        </div>
        <p>Kembalian: <b id="kembali">-</b></p>`;
      $("#cash").oninput = updateChange;
      $("#mpanel").querySelectorAll("[data-q]").forEach(b => b.onclick = () => { $("#cash").value = b.dataset.q; updateChange(); });
      $("#cash").focus();
    }
  }

  modal.querySelectorAll("[data-m]").forEach(b => b.onclick = () => {
    method = b.dataset.m;
    modal.querySelectorAll("[data-m]").forEach(x => x.classList.toggle("on", x === b));
    drawMethod();
  });

  $("#vpakai").onclick = async () => {
    const code = $("#vcode").value.trim();
    if (!code) { discount = 0; vcode = ""; $("#vmsg").textContent = ""; return refresh(); }
    try {
      const r = await api("/vouchers/check", { method: "POST", body: { code, subtotal } }, "kasir");
      discount = r.discount; vcode = r.code;
      $("#vmsg").style.color = "#12805c";
      $("#vmsg").textContent = `Voucher ${r.code} dipakai, potongan ${rp(r.discount)}`;
    } catch (e) {
      discount = 0; vcode = "";
      $("#vmsg").style.color = "#c0392b";
      $("#vmsg").textContent = e.message;
    }
    refresh();
  };

  $("#batal").onclick = () => { modal.hidden = true; modal.innerHTML = ""; };

  $("#selesai").onclick = async () => {
    const paid = method === "cash" ? (parseInt($("#cash").value) || 0) : total();
    if (method === "cash" && paid < total()) { $("#err").textContent = "Uang yang diterima kurang"; return; }
    try {
      const r = await api("/orders", {
        method: "POST",
        body: { items: items.map(l => ({ id: l.id, qty: l.qty, addons: l.addons })), method, voucher: vcode, paid },
      }, "kasir");
      cart = {}; editing = null;
      showReceipt(r);
    } catch (e) { $("#err").textContent = e.message; }
  };

  refresh();
}

/* ---------------- Struk ---------------- */
function receiptText(r) {
  const W = 34;
  const hr = "-".repeat(W);
  const center = t => " ".repeat(Math.max(0, Math.floor((W - t.length) / 2))) + t;
  const row = (a, b) => a + " ".repeat(Math.max(1, W - a.length - b.length)) + b;
  const n = v => Number(v).toLocaleString("id-ID");
  const out = [center("rizQoffee ☕"), center(new Date(r.created_at).toLocaleString("id-ID")), `No. Pesanan: #${r.id}`, hr];
  r.lines.forEach(l => {
    out.push(`${l.name}`);
    if (l.options.length) out.push("  " + l.options.join(", "));
    out.push(row(`  ${l.qty} x ${n(l.unit_price)}`, n(l.unit_price * l.qty)));
  });
  out.push(hr, row("Subtotal", n(r.subtotal)));
  if (r.discount) out.push(row(`Voucher ${r.voucher}`, "-" + n(r.discount)));
  out.push(row("TOTAL", n(r.total)));
  out.push(row(r.method === "qris" ? "Bayar (QRIS)" : "Tunai", n(r.paid)));
  if (r.method === "cash") out.push(row("Kembali", n(r.change)));
  out.push(hr, center("Terima kasih!"), center("Selamat menikmati  ☕"));
  return out.join("\n");
}

function showReceipt(r) {
  const txt = receiptText(r);
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide">
      <h3>Pembayaran Berhasil ✅</h3>
      <div class="struk">${esc(txt)}</div>
      <div class="row">
        <button id="dl" class="ghost">⬇ Download Struk</button>
        <button id="baru" class="green">Pesanan Baru</button>
      </div>
    </div>`;
  $("#dl").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
    a.download = `struk-${r.id}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $("#baru").onclick = () => {
    modal.hidden = true; modal.innerHTML = "";
    search = "";
    renderKasir();
  };
}

$("#keluar").onclick = async () => {
  if (session) { try { await api("/auth/logout", { method: "POST" }); } catch (e) {} }
  location.reload();
};
renderNav();
renderWho();
go("dashboard");
