/* =====================  ADMIN (hanya owner)  ===================== */
const ADMIN_TABS = [["users", "Pengguna"], ["audit", "Audit Log"], ["rbac", "Matriks RBAC & Kebijakan"]];
const ROLE_LABEL = { owner: "Owner", manajer: "Manajer", gudang: "Gudang", kasir: "Kasir" };
const MOD_LABEL = { kasir: "POS Kasir", stok: "Stok", finansial: "Finansial & Operasional", admin: "Admin" };
let adminTab = "users", adminMsg = "";

const adm = (p, o) => api(p, o || {});
const admFlash = () => { const m = adminMsg; adminMsg = ""; return m ? `<div class="flash">${esc(m)}</div>` : ""; };
const roleOptions = sel => Object.keys(ROLE_LABEL).map(r => `<option value="${r}" ${r === sel ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("");

async function renderAdmin() {
  $("#main").innerHTML = `
    <div class="stok">
      <h2>Admin</h2>
      <div class="tabs stoktabs" id="admtabs"></div>
      <div id="admbody"><p class="muted">Memuat...</p></div>
    </div>`;
  drawAdmin();
}

function drawAdmin() {
  $("#admtabs").innerHTML = ADMIN_TABS.map(([k, l]) =>
    `<button class="chip ${k === adminTab ? "on" : ""}" data-tab="${k}">${l}</button>`).join("");
  $("#admtabs").onclick = e => {
    const b = e.target.closest("[data-tab]");
    if (b) { adminTab = b.dataset.tab; adminMsg = ""; drawAdmin(); }
  };
  const body = $("#admbody");
  const fn = { users: adminUsers, audit: adminAudit, rbac: adminRbac }[adminTab];
  Promise.resolve(fn(body)).catch(e => { body.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
}

/* ---------- Pengguna ---------- */
async function adminUsers(body) {
  const users = await adm("/admin/users");
  const me = session.user.username;
  body.innerHTML = `${admFlash()}
    <div class="panel formbox" style="max-width:none"><h3>Tambah Pengguna</h3>
      <div class="frow"><div><label>Username</label><input id="nu" maxlength="30" placeholder="huruf kecil / angka" autocomplete="off"></div>
        <div><label>Nama lengkap</label><input id="nn" maxlength="60"></div></div>
      <div class="frow"><div><label>Role</label><select id="nr">${roleOptions("kasir")}</select></div><div></div></div>
      <div class="frow"><div><label>Password awal</label><input id="np" type="password" autocomplete="new-password"></div>
        <div><label>PIN (4–6 angka)</label><input id="npin" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></div></div>
      <small>Password minimal 8 karakter, harus ada huruf dan angka. Pengguna bisa menggantinya sendiri di "Akun Saya".</small>
      <p id="err" class="err"></p><button id="ncreate" class="green">Tambah Pengguna</button></div>
    <div class="panel" style="margin-top:14px;overflow-x:auto"><h3>Daftar Pengguna</h3>
      <table class="tbl"><thead><tr><th>Username</th><th>Nama</th><th>Role</th><th>Status</th><th>Login Terakhir</th><th>Aksi</th></tr></thead><tbody>
        ${users.map(u => {
          const st = !u.active ? ["Nonaktif", "bad"] : u.locked ? ["Terkunci", "warn"] : ["Aktif", "ok"];
          const self = u.username === me;
          return `<tr><td><b>${esc(u.username)}</b></td><td>${esc(u.full_name)}</td><td>${ROLE_LABEL[u.role]}</td>
            <td><span class="tag ${st[1]}">${st[0]}</span></td>
            <td>${u.last_login ? fmtWaktu(u.last_login) : "-"}</td>
            <td>${self ? `<small style="display:inline">(akun Anda)</small>` : `
              <button class="ghost small" style="width:auto" data-edit="${u.id}">Edit</button>
              <button class="ghost small" style="width:auto" data-reset="${u.id}">Reset</button>
              ${u.locked ? `<button class="ghost small" style="width:auto" data-unlock="${u.id}">Buka kunci</button>` : ""}`}</td></tr>`;
        }).join("")}
      </tbody></table></div>`;

  $("#ncreate").onclick = async () => {
    try {
      await adm("/admin/users", { method: "POST", body: {
        username: $("#nu").value, full_name: $("#nn").value, role: $("#nr").value, password: $("#np").value, pin: $("#npin").value } });
      adminMsg = "Pengguna ditambahkan: " + $("#nu").value; drawAdmin();
    } catch (e) { $("#err").textContent = e.message; }
  };
  body.onclick = async e => {
    const ed = e.target.closest("[data-edit]"), rs = e.target.closest("[data-reset]"), ul = e.target.closest("[data-unlock]");
    if (ed) return openUserEdit(users.find(u => u.id == ed.dataset.edit));
    if (rs) return openUserReset(users.find(u => u.id == rs.dataset.reset));
    if (ul) { await adm(`/admin/users/${ul.dataset.unlock}/unlock`, { method: "POST" }); adminMsg = "Akun dibuka kuncinya"; drawAdmin(); }
  };
}

function openUserEdit(u) {
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide"><h3>Edit ${esc(u.username)}</h3>
      <label class="lbl">Nama lengkap</label><input id="en" value="${esc(u.full_name)}" maxlength="60">
      <label class="lbl">Role</label><select id="er">${roleOptions(u.role)}</select>
      <label class="lbl"><input id="ea" type="checkbox" ${u.active ? "checked" : ""} style="width:auto"> Akun aktif</label>
      <small>Perubahan role atau status langsung berlaku: sesi login pengguna ini dihentikan.</small>
      <p id="err" class="err"></p>
      <div class="row"><button id="b" class="ghost">Batal</button><button id="s" class="green">Simpan</button></div></div>`;
  modal.hidden = false;
  $("#b").onclick = hideModal;
  $("#s").onclick = async () => {
    try {
      await adm("/admin/users/" + u.id, { method: "PUT", body: { full_name: $("#en").value, role: $("#er").value, active: $("#ea").checked } });
      hideModal(); adminMsg = "Pengguna diperbarui: " + u.username; drawAdmin();
    } catch (e) { $("#err").textContent = e.message; }
  };
}

function openUserReset(u) {
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide"><h3>Reset ${esc(u.username)}</h3>
      <label class="lbl">Password baru (kosongkan jika tidak diganti)</label><input id="rp1" type="password" autocomplete="new-password">
      <label class="lbl">PIN baru (kosongkan jika tidak diganti)</label><input id="rp2" type="password" inputmode="numeric" maxlength="6" autocomplete="off">
      <small>Sesi login pengguna ini akan dihentikan dan kuncinya dibuka.</small>
      <p id="err" class="err"></p>
      <div class="row"><button id="b" class="ghost">Batal</button><button id="s" class="green">Reset</button></div></div>`;
  modal.hidden = false;
  $("#b").onclick = hideModal;
  $("#s").onclick = async () => {
    try {
      await adm(`/admin/users/${u.id}/reset`, { method: "POST", body: { password: $("#rp1").value, pin: $("#rp2").value } });
      hideModal(); adminMsg = "Kredensial direset: " + u.username; drawAdmin();
    } catch (e) { $("#err").textContent = e.message; }
  };
}

/* ---------- Audit log ---------- */
async function adminAudit(body) {
  body.innerHTML = `
    <div class="panel formbox" style="max-width:none"><div class="frow" style="grid-template-columns:2fr 1fr auto;align-items:end">
      <div><label>Cari (user / aksi / detail)</label><input id="aq" placeholder="misal: LOGIN_FAIL atau kasir1"></div>
      <div><label><input id="af" type="checkbox" style="width:auto"> Hanya yang gagal / ditolak</label></div>
      <button id="acari" class="green">Cari</button></div></div>
    <div class="panel" style="margin-top:14px;overflow-x:auto" id="alist"><p class="muted">Memuat...</p></div>`;
  const load = async () => {
    const rows = await adm("/admin/audit?q=" + encodeURIComponent($("#aq").value) + ($("#af").checked ? "&ok=false" : ""));
    $("#alist").innerHTML = rows.length ? `<table class="tbl"><thead><tr><th>Waktu</th><th>User</th><th>Aksi</th><th>Detail</th><th>IP</th><th>Hasil</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${new Date(r.created_at).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
        <td>${esc(r.username || "-")}</td><td><b>${esc(r.action)}</b></td><td>${esc(r.detail || "")}</td><td>${esc(r.ip || "")}</td>
        <td><span class="tag ${r.ok ? "ok" : "bad"}">${r.ok ? "OK" : "Gagal"}</span></td></tr>`).join("")}</tbody></table>` : `<p class="muted">Tidak ada catatan.</p>`;
  };
  $("#acari").onclick = () => load().catch(e => { $("#alist").innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  $("#aq").onkeydown = e => { if (e.key === "Enter") $("#acari").click(); };
  load();
}

/* ---------- Matriks RBAC & kebijakan ---------- */
async function adminRbac(body) {
  const d = await adm("/admin/rbac");
  const p = d.policy;
  body.innerHTML = `
    <div class="panel" style="overflow-x:auto"><h3>Matriks RBAC (role × modul)</h3>
      <table class="tbl"><thead><tr><th>Role</th>${d.modules.map(m => `<th>${MOD_LABEL[m]}</th>`).join("")}</tr></thead><tbody>
        ${Object.keys(d.roles).map(r => `<tr><td><b>${ROLE_LABEL[r]}</b></td>${d.modules.map(m =>
          `<td class="${d.roles[r].includes(m) ? "yes" : "no"}">${d.roles[r].includes(m) ? "✔ Boleh" : "✖ Ditolak"}</td>`).join("")}</tr>`).join("")}
      </tbody></table>
      <small>Pengecekan dilakukan di server pada setiap request (HTTP 403 bila ditolak), bukan hanya disembunyikan di tampilan.</small></div>
    <div class="panel" style="margin-top:14px"><h3>Kebijakan Keamanan Aktif</h3>
      <div class="sumrow"><span>Password</span><b>minimal ${p.minPassword} karakter, huruf + angka, disimpan sebagai hash bcrypt</b></div>
      <div class="sumrow"><span>Lockout login</span><b>${p.maxLoginFails} kali salah → akun dikunci ${p.lockMinutes} menit</b></div>
      <div class="sumrow"><span>Rate limit login</span><b>${esc(p.rateLimitLogin)}</b></div>
      <div class="sumrow"><span>PIN cepat</span><b>${p.maxPinFails} kali salah → sesi dihentikan</b></div>
      <div class="sumrow"><span>Kunci otomatis layar</span><b>${p.clientIdleSec} detik tanpa aktivitas</b></div>
      <div class="sumrow"><span>Sesi login</span><b>habis setelah ${p.sessionIdleMin} menit idle atau ${p.sessionMaxHours} jam</b></div>
      <div class="sumrow"><span>Token sesi</span><b>acak 256-bit, di database hanya hash SHA-256</b></div>
    </div>`;
}
