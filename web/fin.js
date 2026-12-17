/* =====================  FINANSIAL & OPERASIONAL  ===================== */
const FIN_TABS = [
  ["analisis", "Analisis"], ["kas", "Kas & Biaya"], ["menu", "Menu & Resep"],
  ["jadwal", "Jadwal"], ["promo", "Promo & Voucher"], ["checklist", "Checklist Harian"],
];
let finTab = "analisis", finMonth = "", finMsg = "";
let finIng = [];

const finApi = (p, o) => api(p, o || {}, "finansial");
const finPost = (p, body) => finApi(p, { method: "POST", body });
const finDel = p => finApi(p, { method: "DELETE" });
const rpS = n => (n < 0 ? "−" : "") + rp(Math.abs(n));
const finFlash = () => { const m = finMsg; finMsg = ""; return m ? `<div class="flash">${esc(m)}</div>` : ""; };
const closeModal = () => { const m = $("#modal"); m.hidden = true; m.innerHTML = ""; };

async function renderFin() {
  $("#main").innerHTML = `
    <div class="stok">
      <h2>Finansial &amp; Operasional</h2>
      <div class="tabs stoktabs" id="fintabs"></div>
      <div id="finbody"><p class="muted">Memuat...</p></div>
    </div>`;
  drawFin();
}

function drawFin() {
  $("#fintabs").innerHTML = FIN_TABS.map(([k, l]) =>
    `<button class="chip ${k === finTab ? "on" : ""}" data-tab="${k}">${l}</button>`).join("");
  $("#fintabs").onclick = e => {
    const b = e.target.closest("[data-tab]");
    if (b) { finTab = b.dataset.tab; finMsg = ""; drawFin(); }
  };
  const body = $("#finbody");
  const fn = { analisis: finAnalisis, kas: finKas, menu: finMenu, jadwal: finJadwal, promo: finPromo, checklist: finChecklist }[finTab];
  Promise.resolve(fn(body)).catch(e => { body.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
}

/* ---------- Analisis ---------- */
function barChart(days, today) {
  const W = 720, H = 240, pl = 36, pb = 26, pt = 14, pr = 8;
  const max = Math.max(5, Math.ceil(Math.max(...days.map(d => d.cups)) / 5) * 5);
  const bw = (W - pl - pr) / days.length;
  const ch = H - pb - pt;
  let g = "";
  [0, 0.5, 1].forEach(f => {
    const y = H - pb - ch * f;
    g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" stroke="#eadfcc"/><text x="${pl - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#8a7b66">${Math.round(max * f)}</text>`;
  });
  days.forEach((d, i) => {
    const h = (d.cups / max) * ch, x = pl + i * bw + bw * 0.15, y = H - pb - h;
    g += `<rect x="${x}" y="${y}" width="${bw * 0.7}" height="${Math.max(h, d.cups ? 2 : 0)}" rx="3" fill="${d.date === today ? "#e0a040" : "#12805c"}"><title>${fmtTgl(d.date)}: ${d.cups} cup · ${rp(d.revenue)}</title></rect>`;
    if (i === 0 || (i + 1) % 5 === 0)
      g += `<text x="${x + bw * 0.35}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#8a7b66">${i + 1}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">${g}</svg>`;
}

async function finAnalisis(body) {
  const d = await finApi("/fin/analisis" + (finMonth ? "?month=" + finMonth : ""));
  finMonth = d.month;
  const t = d.totals;
  const ti = d.days.findIndex(x => x.date === d.today);
  const tr = ti >= 0 ? d.days[ti] : null, yr = ti > 0 ? d.days[ti - 1] : null;
  let delta = "";
  if (tr && yr && yr.cups > 0) {
    const pct = Math.round((tr.cups - yr.cups) / yr.cups * 100);
    delta = ` · <span class="${pct < 0 ? "neg" : "pos"}">${pct >= 0 ? "+" : "−"}${Math.abs(pct)}% vs kemarin</span>`;
  }
  const kotor = t.revenue - t.hpp;
  const margin = t.revenue ? Math.round(kotor / t.revenue * 100) : 0;
  const metode = m => { const r = d.by_method.find(x => x.method === m); return r ? `${rp(r.total)} <small style="display:inline">(${r.n} pesanan)</small>` : "Rp 0"; };

  body.innerHTML = `
    <div class="tabs" style="align-items:center"><label class="lbl" style="margin:0">Periode:</label>
      <input type="month" id="mon" value="${d.month}" style="padding:8px 10px;border:1px solid #d9c7aa;border-radius:10px"></div>
    <div class="cards4">
      <div class="stat"><span>Laba Bersih Bulan Ini</span><b class="${t.profit < 0 ? "neg" : ""}">${rpS(t.profit)}</b><small>Pendapatan − HPP − biaya operasional</small></div>
      <div class="stat"><span>Penjualan Hari Ini</span><b>${tr ? tr.cups + " cup" : "-"}</b><small>${tr ? rp(tr.revenue) : "Bukan bulan berjalan"}${delta}</small></div>
      <div class="stat"><span>Total Volume Cup</span><b>${t.cups} cup</b><small>Rata-rata ${rp(t.cups ? Math.round(t.revenue / t.cups) : 0)} / cup</small></div>
      <div class="stat"><span>Pendapatan Bulan Ini</span><b>${rp(t.revenue)}</b><small>${t.orders} pesanan · diskon ${rp(t.discount)}</small></div>
    </div>
    <div class="cols2">
      <div class="panel"><h3>Grafik Penjualan per Hari (cup)</h3>${barChart(d.days, d.today)}
        <small>Batang kuning = hari ini. Arahkan kursor ke batang untuk melihat detail.</small></div>
      <div>
        <div class="panel" style="margin-bottom:14px"><h3>Rincian Laba Rugi</h3>
          <div class="sumrow"><span>Pendapatan</span><b>${rp(t.revenue)}</b></div>
          <div class="sumrow"><span>HPP (bahan terjual, FIFO)</span><b>− ${rp(t.hpp)}</b></div>
          <div class="sumrow"><span>Laba kotor (${margin}%)</span><b>${rpS(kotor)}</b></div>
          <div class="sumrow"><span>Biaya operasional</span><b>− ${rp(t.biaya)}</b></div>
          <div class="total"><span>Laba bersih</span><b class="${t.profit < 0 ? "neg" : ""}">${rpS(t.profit)}</b></div>
          <div class="sumrow"><span>Tunai</span><b>${metode("cash")}</b></div>
          <div class="sumrow"><span>QRIS</span><b>${metode("qris")}</b></div>
        </div>
        <div class="panel"><h3>Menu Terlaris</h3>
          ${d.top.length ? d.top.map((m, i) => `<div class="sumrow"><span>${i + 1}. ${esc(m.name)}</span><b>${m.cups} cup</b></div>`).join("") : `<p class="muted">Belum ada penjualan.</p>`}
        </div>
      </div>
    </div>`;
  $("#mon").onchange = e => { finMonth = e.target.value; finAnalisis(body); };
}

/* ---------- Kas & Biaya ---------- */
const KAT = {
  keluar: ["Belanja Bahan", "Gaji", "Listrik & Air", "Sewa", "Perlengkapan", "Lainnya"],
  masuk: ["Modal Tambahan", "Setoran", "Lainnya"],
};

async function finKas(body) {
  const d = await finApi("/fin/kas");
  let kind = "keluar", kat = "";
  body.innerHTML = `${finFlash()}
    <div class="cols2">
      <div class="panel formbox" style="max-width:none">
        <h3>Tutup Kas Hari Ini</h3>
        <label>Modal awal di laci</label><input id="open" type="number" min="0" value="${d.suggested_opening}">
        <div class="sumrow"><span>+ Penjualan tunai</span><b>${rp(d.cash_sales)}</b></div>
        <div class="sumrow"><span>+ Kas masuk lain</span><b>${rp(d.kas_masuk)}</b></div>
        <div class="sumrow"><span>− Kas keluar</span><b>${rp(d.kas_keluar)}</b></div>
        <div class="total"><span>Seharusnya di laci</span><b id="sysv"></b></div>
        <label>Uang fisik di laci (hitung manual)</label><input id="act" type="number" min="0">
        <div class="sumrow"><span>Selisih</span><b id="difv">-</b></div>
        <label>Catatan (opsional)</label><input id="cnote">
        <p id="err1" class="err"></p>
        <button id="tutup" class="green">Simpan Tutup Kas</button>
      </div>
      <div class="panel formbox" style="max-width:none">
        <h3>Catat Kas Masuk / Keluar</h3>
        <div class="tabs"><button class="chip on" data-k="keluar">Kas Keluar</button><button class="chip" data-k="masuk">Kas Masuk</button></div>
        <label>Kategori</label><div class="chips" id="kats"></div>
        <label>Jumlah (Rp)</label><input id="amt" type="number" min="0">
        <label>Catatan (opsional)</label><input id="bnote">
        <small>Kategori "Belanja Bahan" tidak ikut laba rugi karena sudah dihitung lewat HPP.</small>
        <p id="err2" class="err"></p>
        <button id="catat" class="green">Simpan</button>
      </div>
    </div>
    <div class="panel" style="margin-top:14px;overflow-x:auto"><h3>Catatan Kas Bulan Ini</h3>
      ${d.expenses.length ? `<table class="tbl"><thead><tr><th>Waktu</th><th>Jenis</th><th>Kategori</th><th>Jumlah</th><th>Catatan</th><th></th></tr></thead><tbody>
        ${d.expenses.map(x => `<tr><td>${fmtWaktu(x.created_at)}</td>
          <td><span class="tag ${x.kind === "masuk" ? "ok" : "warn"}">${x.kind === "masuk" ? "Masuk" : "Keluar"}</span></td>
          <td>${esc(x.category)}</td><td class="num">${rp(x.amount)}</td><td>${esc(x.note || "")}</td>
          <td><button class="x" data-del="${x.id}">×</button></td></tr>`).join("")}</tbody></table>` : `<p class="muted">Belum ada catatan.</p>`}
    </div>
    <div class="panel" style="margin-top:14px;overflow-x:auto"><h3>Riwayat Tutup Kas</h3>
      ${d.closings.length ? `<table class="tbl"><thead><tr><th>Waktu</th><th>Modal Awal</th><th>Seharusnya</th><th>Fisik</th><th>Selisih</th><th>Catatan</th></tr></thead><tbody>
        ${d.closings.map(c => `<tr><td>${fmtWaktu(c.created_at)}</td><td class="num">${rp(c.opening)}</td><td class="num">${rp(c.system_cash)}</td>
          <td class="num">${rp(c.actual_cash)}</td><td class="num ${c.diff === 0 ? "pos" : "neg"}">${c.diff === 0 ? "Sesuai" : rpS(c.diff)}</td><td>${esc(c.note || "")}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">Belum pernah tutup kas.</p>`}
    </div>`;

  const calc = () => {
    const sys = (parseInt($("#open").value) || 0) + d.cash_sales + d.kas_masuk - d.kas_keluar;
    $("#sysv").textContent = rp(sys);
    const a = $("#act").value;
    if (a === "") { $("#difv").textContent = "-"; $("#difv").className = ""; return; }
    const diff = parseInt(a) - sys;
    $("#difv").textContent = diff === 0 ? "Sesuai (Rp 0)" : (diff > 0 ? "Lebih " : "Kurang ") + rp(Math.abs(diff));
    $("#difv").className = diff === 0 ? "pos" : "neg";
  };
  $("#open").oninput = calc; $("#act").oninput = calc; calc();

  const drawKats = () => {
    if (!KAT[kind].includes(kat)) kat = KAT[kind][0];
    $("#kats").innerHTML = KAT[kind].map(k => `<button class="chip ${k === kat ? "on" : ""}" data-c="${k}">${k}</button>`).join("");
  };
  drawKats();
  body.onclick = async e => {
    const k = e.target.closest("[data-k]");
    if (k) {
      kind = k.dataset.k;
      body.querySelectorAll("[data-k]").forEach(x => x.classList.toggle("on", x === k));
      return drawKats();
    }
    const c = e.target.closest("[data-c]");
    if (c) { kat = c.dataset.c; return drawKats(); }
    const del = e.target.closest("[data-del]");
    if (del && confirm("Hapus catatan ini?")) { await finDel("/fin/biaya/" + del.dataset.del); finMsg = "Catatan dihapus"; return drawFin(); }
  };
  $("#catat").onclick = async () => {
    try {
      await finPost("/fin/biaya", { kind, category: kat, amount: $("#amt").value, note: $("#bnote").value });
      finMsg = "Tersimpan: " + (kind === "masuk" ? "kas masuk " : "kas keluar ") + kat + " " + rp($("#amt").value);
      drawFin();
    } catch (e) { $("#err2").textContent = e.message; }
  };
  $("#tutup").onclick = async () => {
    try {
      const r = await finPost("/fin/tutup-kas", { opening: $("#open").value, actual: $("#act").value, note: $("#cnote").value });
      finMsg = r.diff === 0 ? "Tutup kas tersimpan. Uang sesuai, selisih Rp 0." : `Tutup kas tersimpan. Selisih ${r.diff > 0 ? "lebih" : "kurang"} ${rp(Math.abs(r.diff))}.`;
      drawFin();
    } catch (e) { $("#err1").textContent = e.message; }
  };
}

/* ---------- Menu & Resep ---------- */
async function finMenu(body) {
  const d = await finApi("/ops/menu");
  finIng = d.ingredients;
  const ing = id => finIng.find(x => x.id === id);
  body.innerHTML = `${finFlash()}
    <div class="tabs"><button id="addmenu" class="green">+ Menu Baru</button><button id="addbahan" class="ghost">+ Bahan Baku Baru</button></div>
    <div class="grid3">${d.menus.map(m => `
      <div class="panel"><h3>${esc(m.name)}</h3>
        <div class="price" style="margin:0 0 8px">${rp(m.price)}</div>
        ${m.recipe.length ? m.recipe.map(r => { const i = ing(r.ingredient_id); return i ? `<div class="sumrow"><span>${esc(i.name)}</span><b>${fmtQty(i.unit, r.qty)}</b></div>` : ""; }).join("") : `<p class="muted">Belum ada resep</p>`}
        <div class="row" style="display:flex;gap:8px;margin-top:12px">
          <button class="ghost" data-edit="${m.id}">Edit</button><button class="ghost" data-hapus="${m.id}">Hapus</button>
        </div>
      </div>`).join("")}</div>`;
  $("#addmenu").onclick = () => openMenuEditor(null);
  $("#addbahan").onclick = openBahanEditor;
  body.onclick = async e => {
    const ed = e.target.closest("[data-edit]");
    if (ed) return openMenuEditor(d.menus.find(m => m.id == ed.dataset.edit));
    const h = e.target.closest("[data-hapus]");
    if (h && confirm("Hapus menu ini dari POS? (riwayat penjualan tetap tersimpan)")) {
      await finDel("/ops/menu/" + h.dataset.hapus);
      finMsg = "Menu dihapus";
      drawFin();
    }
  };
}

function openMenuEditor(m) {
  const rows = m ? m.recipe.map(r => ({ ...r })) : [];
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide">
      <h3>${m ? "Edit Menu" : "Menu Baru"}</h3>
      <label class="lbl">Nama menu</label><input id="mname" value="${esc(m ? m.name : "")}">
      <label class="lbl">Harga (Rp)</label><input id="mprice" type="number" min="0" value="${m ? m.price : ""}">
      <label class="lbl">Resep per 1 porsi</label>
      <div id="rrows"></div>
      <button id="raddrow" class="ghost" style="margin-top:8px">+ Tambah bahan</button>
      <p id="err" class="err"></p>
      <div class="row"><button id="mbatal" class="ghost">Batal</button><button id="msave" class="green">Simpan</button></div>
    </div>`;
  modal.hidden = false;
  const unitOf = id => (finIng.find(x => x.id === id) || {}).unit || "";
  const draw = () => {
    $("#rrows").innerHTML = rows.length ? rows.map((r, i) => `
      <div class="rrow">
        <select data-s="${i}">${finIng.map(x => `<option value="${x.id}" ${x.id === r.ingredient_id ? "selected" : ""}>[${x.code}] ${esc(x.name)}</option>`).join("")}</select>
        <input data-q="${i}" type="number" step="any" min="0" value="${r.qty}" placeholder="jumlah">
        <span class="unit">${unitOf(r.ingredient_id)}</span>
        <button class="x" data-x="${i}">×</button>
      </div>`).join("") : `<p class="muted">Belum ada bahan di resep.</p>`;
  };
  draw();
  $("#rrows").onchange = e => { const s = e.target.closest("[data-s]"); if (s) { rows[+s.dataset.s].ingredient_id = +s.value; draw(); } };
  $("#rrows").oninput = e => { const q = e.target.closest("[data-q]"); if (q) rows[+q.dataset.q].qty = q.value; };
  $("#rrows").onclick = e => { const x = e.target.closest("[data-x]"); if (x) { rows.splice(+x.dataset.x, 1); draw(); } };
  $("#raddrow").onclick = () => { if (finIng.length) { rows.push({ ingredient_id: finIng[0].id, qty: "" }); draw(); } };
  $("#mbatal").onclick = closeModal;
  $("#msave").onclick = async () => {
    const payload = { name: $("#mname").value, price: $("#mprice").value, recipe: rows };
    try {
      if (m) await finApi("/ops/menu/" + m.id, { method: "PUT", body: payload });
      else await finPost("/ops/menu", payload);
      closeModal();
      finMsg = (m ? "Menu diperbarui: " : "Menu ditambahkan: ") + payload.name;
      drawFin();
    } catch (e) { $("#err").textContent = e.message; }
  };
}

function openBahanEditor() {
  const modal = $("#modal");
  modal.innerHTML = `
    <div class="box wide">
      <h3>Bahan Baku Baru</h3>
      <label class="lbl">Value (angka kata kunci cepat)</label><input id="bcode" type="number" min="1" placeholder="misal 40">
      <small>Value yang sudah dipakai: ${finIng.map(i => `${i.code} (${esc(i.name)})`).join(", ")}</small>
      <label class="lbl">Nama bahan</label><input id="bname">
      <label class="lbl">Satuan dasar</label>
      <select id="bunit"><option value="ml">ml (cairan)</option><option value="g">gram (padat)</option><option value="pcs">pcs (buah)</option></select>
      <label class="lbl">Batas menipis (dalam satuan dasar)</label><input id="bmin" type="number" min="0" value="0">
      <p id="err" class="err"></p>
      <div class="row"><button id="bbatal" class="ghost">Batal</button><button id="bsave" class="green">Simpan</button></div>
    </div>`;
  modal.hidden = false;
  $("#bbatal").onclick = closeModal;
  $("#bsave").onclick = async () => {
    try {
      await finPost("/ops/bahan", { code: $("#bcode").value, name: $("#bname").value, unit: $("#bunit").value, min_qty: $("#bmin").value });
      closeModal();
      finMsg = "Bahan ditambahkan: " + $("#bname").value + ". Isi stoknya lewat menu Stok > Barang Masuk.";
      drawFin();
    } catch (e) { $("#err").textContent = e.message; }
  };
}

/* ---------- Jadwal ---------- */
const HARI = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];
const SHIFT = { 1: "Shift 1 · 07.00–15.00", 2: "Shift 2 · 15.00–23.00" };

async function finJadwal(body) {
  const d = await finApi("/ops/jadwal");
  const today = (new Date().getDay() + 6) % 7;
  const cell = (day, shift) => {
    const here = d.schedule.filter(s => s.day === day && s.shift === shift);
    const free = d.staff.filter(s => !here.some(h => h.staff_id === s.id));
    return `<td class="jcell"><div class="cnt">${here.length} orang</div>
      ${here.map(h => `<span class="tag ok">${esc(h.name)} <button class="x" data-del="${h.id}">×</button></span>`).join(" ")}
      <select data-add="${day}-${shift}"><option value="">+ Tambah</option>${free.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></td>`;
  };
  body.innerHTML = `${finFlash()}
    <div class="panel" style="overflow-x:auto"><h3>Jadwal Barista Mingguan</h3>
      <table class="tbl"><thead><tr><th>Hari</th><th>${SHIFT[1]}</th><th>${SHIFT[2]}</th></tr></thead><tbody>
        ${HARI.map((h, i) => `<tr class="${i === today ? "todayrow" : ""}"><td><b>${h}</b>${i === today ? "<small>Hari ini</small>" : ""}</td>${cell(i, 1)}${cell(i, 2)}</tr>`).join("")}
      </tbody></table></div>
    <div class="panel formbox" style="margin-top:14px;max-width:none"><h3>Daftar Karyawan</h3>
      <div class="chips">${d.staff.map(s => `<span class="tag">${esc(s.name)} <button class="x" data-delstaff="${s.id}">×</button></span>`).join("") || `<span class="muted">Belum ada karyawan</span>`}</div>
      <div class="vrow" style="margin-top:12px"><input id="sname" placeholder="Nama karyawan baru"><button id="saddb" class="green">Tambah</button></div>
      <p id="err" class="err"></p></div>`;
  const reload = () => finJadwal(body);
  body.onclick = async e => {
    const x = e.target.closest("[data-del]");
    if (x) { await finDel("/ops/jadwal/" + x.dataset.del); return reload(); }
    const s = e.target.closest("[data-delstaff]");
    if (s && confirm("Hapus karyawan ini beserta jadwalnya?")) { await finDel("/ops/staff/" + s.dataset.delstaff); return reload(); }
  };
  body.onchange = async e => {
    const a = e.target.closest("[data-add]");
    if (!a || !a.value) return;
    const [day, shift] = a.dataset.add.split("-");
    await finPost("/ops/jadwal", { day, shift, staff_id: a.value });
    reload();
  };
  $("#saddb").onclick = async () => {
    try { await finPost("/ops/staff", { name: $("#sname").value }); reload(); }
    catch (e) { $("#err").textContent = e.message; }
  };
}

/* ---------- Promo & Voucher ---------- */
const WARNA = ["green", "coral", "blue", "amber", "purple"];
const IKON = ["🎉", "☕", "🔥", "🆕", "🎁", "⏰", "🧋", "💸", "🍰", "🌟"];

async function finPromo(body) {
  const [pr, vc] = await Promise.all([finApi("/ops/promos"), finApi("/ops/vouchers")]);
  let color = "green", icon = "🎉";
  body.innerHTML = `${finFlash()}
    <div class="cols2">
      <div class="panel formbox" style="max-width:none"><h3>Slide Promo / Info Dashboard</h3>
        <label>Jenis</label>
        <select id="ptag"><option>PROMO</option><option>DISKON</option><option>MENU BARU</option><option>BESOK</option><option>INFO</option></select>
        <label>Judul</label><input id="ptitle" maxlength="60">
        <label>Isi singkat</label><input id="pbody" maxlength="200">
        <label>Ikon / logo</label>
        <div class="chips" id="icons">${IKON.map(i => `<button class="chip ${i === icon ? "on" : ""}" data-i="${i}">${i}</button>`).join("")}</div>
        <label>Warna</label>
        <div class="chips" id="warna">${WARNA.map(c => `<button class="sw c-${c} ${c === color ? "on" : ""}" data-c="${c}"></button>`).join("")}</div>
        <p id="err" class="err"></p><button id="psave" class="green">Tambah Slide</button>
      </div>
      <div class="panel"><h3>Slide Aktif (${pr.length})</h3>
        ${pr.map(p => `<div class="mini c-${esc(p.color)}"><span class="sico2">${esc(p.icon)}</span>
          <div><b>${esc(p.tag)} · ${esc(p.title)}</b><div>${esc(p.body)}</div></div>
          <button class="x light" data-delp="${p.id}">×</button></div>`).join("") || `<p class="muted">Belum ada slide.</p>`}
      </div>
    </div>
    <div class="cols2" style="margin-top:14px">
      <div class="panel formbox" style="max-width:none"><h3>Voucher Baru</h3>
        <label>Kode</label><input id="vkode" placeholder="misal GAJIAN">
        <div class="frow"><div><label>Jenis</label><select id="vkind"><option value="nominal">Potongan Rp</option><option value="persen">Potongan %</option></select></div>
          <div><label>Nilai</label><input id="vval" type="number" min="1"></div></div>
        <p id="err2" class="err"></p><button id="vsave" class="green">Simpan Voucher</button></div>
      <div class="panel"><h3>Voucher Aktif</h3>
        ${vc.length ? `<table class="tbl"><tbody>${vc.map(v => `<tr><td><b>${esc(v.code)}</b></td><td>${v.kind === "persen" ? v.value + "%" : rp(v.value)}</td><td><button class="x" data-delv="${esc(v.code)}">×</button></td></tr>`).join("")}</tbody></table>` : `<p class="muted">Belum ada voucher.</p>`}
      </div>
    </div>`;
  body.onclick = async e => {
    const i = e.target.closest("[data-i]");
    if (i) { icon = i.dataset.i; body.querySelectorAll("#icons .chip").forEach(x => x.classList.toggle("on", x === i)); return; }
    const c = e.target.closest("[data-c]");
    if (c) { color = c.dataset.c; body.querySelectorAll("#warna .sw").forEach(x => x.classList.toggle("on", x === c)); return; }
    const dp = e.target.closest("[data-delp]");
    if (dp && confirm("Hapus slide ini?")) { await finDel("/ops/promos/" + dp.dataset.delp); finMsg = "Slide dihapus"; return drawFin(); }
    const dv = e.target.closest("[data-delv]");
    if (dv && confirm("Nonaktifkan voucher ini?")) { await finDel("/ops/vouchers/" + dv.dataset.delv); finMsg = "Voucher dinonaktifkan"; return drawFin(); }
  };
  $("#psave").onclick = async () => {
    try {
      await finPost("/ops/promos", { tag: $("#ptag").value, title: $("#ptitle").value, body: $("#pbody").value, icon, color });
      finMsg = "Slide ditambahkan, langsung tampil di Dashboard"; drawFin();
    } catch (e) { $("#err").textContent = e.message; }
  };
  $("#vsave").onclick = async () => {
    try {
      await finPost("/ops/vouchers", { code: $("#vkode").value, kind: $("#vkind").value, value: $("#vval").value });
      finMsg = "Voucher tersimpan"; drawFin();
    } catch (e) { $("#err2").textContent = e.message; }
  };
}

/* ---------- Checklist Harian ---------- */
async function finChecklist(body) {
  const items = await finApi("/ops/checklist-items");
  const sec = s => `<div class="panel"><h3>${s === "Buka" ? "🌅 Sebelum Buka" : "🌙 Sebelum Tutup"}</h3>
    ${items.filter(i => i.section === s).map(i => `<div class="sumrow"><span>${esc(i.label)}</span><button class="x" data-del="${i.id}">×</button></div>`).join("") || `<p class="muted">Kosong</p>`}</div>`;
  body.innerHTML = `${finFlash()}
    <div class="panel formbox" style="max-width:none;margin-bottom:14px"><h3>Tambah Tugas</h3>
      <div class="frow"><div><label>Bagian</label><select id="csec"><option>Buka</option><option>Tutup</option></select></div>
        <div><label>Tugas</label><input id="clabel" maxlength="120" placeholder="misal: Cek kebersihan toilet"></div></div>
      <p id="err" class="err"></p><button id="cadd" class="green">Tambah</button>
      <small>Checklist tampil di Dashboard dan otomatis kosong lagi setiap hari.</small></div>
    <div class="cols2">${sec("Buka")}${sec("Tutup")}</div>`;
  body.onclick = async e => {
    const x = e.target.closest("[data-del]");
    if (x) { await finDel("/ops/checklist-items/" + x.dataset.del); drawFin(); }
  };
  $("#cadd").onclick = async () => {
    try { await finPost("/ops/checklist-items", { section: $("#csec").value, label: $("#clabel").value }); finMsg = "Tugas ditambahkan"; drawFin(); }
    catch (e) { $("#err").textContent = e.message; }
  };
}
