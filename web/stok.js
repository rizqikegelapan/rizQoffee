/* =====================  STOK  ===================== */
const STOK_TABS = [
  ["ringkasan", "Ringkasan"], ["masuk", "Barang Masuk"], ["keluar", "Barang Keluar"],
  ["opname", "Stok Opname"], ["riwayat", "Riwayat"], ["resep", "Resep"],
];
const UNITS = { ml: ["ml", "L"], g: ["g", "kg"], pcs: ["pcs"] };
let stokTab = "ringkasan", stokData = null, stokSel = null, stokMsg = "", riwayatType = "";

const numID = n => (Math.round(n * 100) / 100).toLocaleString("id-ID");
function fmtQty(unit, q) {
  if (unit === "ml") return Math.abs(q) >= 1000 ? numID(q / 1000) + " L" : numID(q) + " ml";
  if (unit === "g") return Math.abs(q) >= 1000 ? numID(q / 1000) + " kg" : numID(q) + " g";
  return numID(q) + " pcs";
}
const fmtWaktu = t => new Date(t).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtTgl = s => new Date(s + "T00:00:00").toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
const stokApi = (p, o) => api("/stok" + p, o || {}, "stok");

async function renderStok() {
  stokData = await stokApi("/summary");
  $("#main").innerHTML = `
    <div class="stok">
      <h2>Dashboard Stok &amp; Inventaris</h2>
      <div class="tabs stoktabs" id="stoktabs"></div>
      <div id="stokbody"></div>
    </div>`;
  drawStok();
}

function drawStok() {
  $("#stoktabs").innerHTML = STOK_TABS.map(([k, l]) =>
    `<button class="chip ${k === stokTab ? "on" : ""}" data-tab="${k}">${l}</button>`).join("");
  $("#stoktabs").onclick = e => {
    const b = e.target.closest("[data-tab]");
    if (b) { stokTab = b.dataset.tab; stokSel = null; stokMsg = ""; drawStok(); }
  };
  const body = $("#stokbody");
  const fn = {
    ringkasan: stokRingkasan, masuk: () => stokForm("masuk"), keluar: () => stokForm("keluar"),
    opname: () => stokForm("opname"), riwayat: stokRiwayat, resep: stokResep,
  }[stokTab];
  Promise.resolve(fn(body)).catch(e => { body.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
}

/* ---------- Ringkasan ---------- */
function stokRingkasan(body) {
  const d = stokData, t = d.totals;
  const today = new Date().toLocaleDateString("sv-SE");
  const soon = new Date(Date.now() + 7 * 864e5).toLocaleDateString("sv-SE");
  const nilai = d.ingredients.reduce((s, i) => s + i.value, 0);
  const op = t.last_opname
    ? (t.last_opname.qty === 0 ? "Sesuai"
      : `${t.last_opname.qty > 0 ? "+" : "−"}${fmtQty(t.last_opname.unit, Math.abs(t.last_opname.qty))}`)
    : "Belum ada";
  const opSub = t.last_opname ? `${esc(t.last_opname.name)} · ${fmtWaktu(t.last_opname.created_at)}` : "Belum pernah opname";

  const rows = d.ingredients.map(i => {
    const st = i.stock <= 0 ? ["Habis", "bad"] : i.stock <= i.min_qty ? ["Menipis", "warn"] : ["Aman", "ok"];
    const per = i.unit === "pcs" ? 1 : 1000;
    const label = i.unit === "ml" ? "/ L" : i.unit === "g" ? "/ kg" : "/ pcs";
    const avg = i.stock > 0 ? (i.value / i.stock) * per : 0;
    let exp = "-";
    if (i.nearest_exp) {
      const cls = i.nearest_exp < today ? "bad" : i.nearest_exp <= soon ? "warn" : "";
      exp = `<span class="tag ${cls}">${fmtTgl(i.nearest_exp)}${i.nearest_exp < today ? " (expired)" : ""}</span>`;
    }
    return `<tr>
      <td><b>${i.code}</b></td><td>${esc(i.name)}</td>
      <td class="num">${fmtQty(i.unit, i.stock)}</td>
      <td class="num">${rp(Math.round(avg))} ${label}</td>
      <td class="num">${rp(Math.round(i.value))}</td>
      <td>${exp}</td>
      <td><span class="tag ${st[1]}">${st[0]}</span></td></tr>`;
  }).join("");

  body.innerHTML = `
    <div class="cards4">
      <div class="stat"><span>Barang Masuk (hari ini)</span><b>${rp(t.masuk_nilai)}</b><small>${t.masuk_n} transaksi</small></div>
      <div class="stat"><span>Barang Keluar (hari ini)</span><b>${rp(t.keluar_nilai)}</b><small>${t.keluar_n} transaksi (terjual / terpakai)</small></div>
      <div class="stat"><span>Stok Opname Terakhir</span><b>${op}</b><small>${opSub}</small></div>
      <div class="stat"><span>Nilai Stok FIFO</span><b>${rp(Math.round(nilai))}</b><small>Dari batch yang tersisa</small></div>
    </div>
    <div class="panel" style="overflow-x:auto">
      <h3>Daftar Stok Bahan &amp; FIFO</h3>
      <table class="tbl">
        <thead><tr><th>Value</th><th>Nama Bahan</th><th>Stok Saat Ini</th><th>Harga Rata-rata</th><th>Total Nilai</th><th>Exp Terdekat</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

/* ---------- Pencarian bahan (nama atau angka value) ---------- */
function pkInit(onPick) {
  const host = $("#pk");
  host.innerHTML = `<input id="pkin" placeholder="Ketik nama atau value, lalu Enter" autocomplete="off">
    <div class="chips" id="pkres" style="margin-top:8px"></div>`;
  const match = () => {
    const q = $("#pkin").value.trim().toLowerCase();
    if (!q) return [];
    const list = stokData.ingredients;
    if (/^\d+$/.test(q)) {
      const exact = list.filter(i => String(i.code) === q);
      if (exact.length) return exact;
    }
    return list.filter(i => i.name.toLowerCase().includes(q) || String(i.code).startsWith(q));
  };
  const pick = ing => { $("#pkin").value = ""; $("#pkres").innerHTML = ""; onPick(ing); };
  $("#pkin").oninput = () => {
    $("#pkres").innerHTML = match().slice(0, 6)
      .map(i => `<button class="chip" data-id="${i.id}">[${i.code}] ${esc(i.name)}</button>`).join("");
  };
  $("#pkin").onkeydown = e => { if (e.key === "Enter") { const m = match(); if (m[0]) pick(m[0]); } };
  $("#pkres").onclick = e => {
    const b = e.target.closest("[data-id]");
    if (b) pick(stokData.ingredients.find(i => i.id == b.dataset.id));
  };
  $("#pkin").focus();
}

/* ---------- Form: masuk / keluar / opname ---------- */
function stokForm(kind) {
  const title = { masuk: "Barang Masuk (Bahan Baku)", keluar: "Barang Keluar", opname: "Stok Opname" }[kind];
  const body = $("#stokbody");
  body.innerHTML = `
    ${stokMsg ? `<div class="flash">${esc(stokMsg)}</div>` : ""}
    <div class="panel formbox">
      <h3>${title}</h3>
      <label>Bahan (nama atau angka value)</label>
      <div id="pk"></div>
      <div id="sel" class="selbox muted">Belum ada bahan dipilih</div>
      <div class="frow">
        <div><label>${kind === "opname" ? "Stok fisik sekarang" : "Jumlah"}</label>
          <input id="qty" type="number" step="any" min="0"></div>
        <div><label>Satuan</label><select id="unit"></select></div>
      </div>
      ${kind === "masuk" ? `
        <div class="frow">
          <div><label>Tanggal kedaluwarsa (exp)</label><input id="exp" type="date"></div>
          <div><label>Harga beli per satuan (opsional)</label><input id="cost" type="number" min="0" placeholder="Rp"></div>
        </div>` : ""}
      ${kind === "keluar" ? `
        <label>Keterangan</label>
        <input id="reason" placeholder="misal: expired">
        <div class="chips" id="rchips" style="margin-top:8px">
          ${["Expired", "Rusak", "Tumpah", "Dipakai internal"].map(r => `<button class="chip" data-r="${r}">${r}</button>`).join("")}
        </div>` : ""}
      ${kind === "opname" ? `<label>Catatan (opsional)</label><input id="note" placeholder="misal: dihitung ulang oleh Andi">` : ""}
      <p id="err" class="err"></p>
      <button id="simpan" class="green">Simpan</button>
    </div>`;
  stokMsg = "";

  pkInit(ing => {
    stokSel = ing;
    $("#sel").className = "selbox";
    $("#sel").innerHTML = `<b>[${ing.code}] ${esc(ing.name)}</b><small>Stok sistem sekarang: ${fmtQty(ing.unit, ing.stock)}</small>`;
    $("#unit").innerHTML = UNITS[ing.unit].slice().reverse().map(u => `<option>${u}</option>`).join("");
    $("#qty").focus();
  });

  if (kind === "keluar") {
    $("#rchips").onclick = e => {
      const b = e.target.closest("[data-r]");
      if (b) $("#reason").value = b.dataset.r;
    };
  }
  body.querySelectorAll("#qty, #exp, #cost, #reason, #note").forEach(el =>
    el.onkeydown = e => { if (e.key === "Enter") $("#simpan").click(); });

  $("#simpan").onclick = async () => {
    if (!stokSel) { $("#err").textContent = "Pilih bahan dulu"; return; }
    const payload = { ingredient_id: stokSel.id, unit: $("#unit").value };
    if (kind === "opname") payload.actual = $("#qty").value; else payload.qty = $("#qty").value;
    if (kind === "masuk") { payload.exp_date = $("#exp").value; payload.cost = $("#cost").value; }
    if (kind === "keluar") payload.reason = $("#reason").value;
    if (kind === "opname") payload.note = $("#note").value;
    const label = `${stokSel.name} ${$("#qty").value} ${$("#unit").value}`;
    try {
      await stokApi("/" + kind, { method: "POST", body: payload });
      stokData = await stokApi("/summary");
      stokMsg = { masuk: "Barang masuk tersimpan: ", keluar: "Barang keluar tersimpan: ", opname: "Stok opname tersimpan: " }[kind] + label;
      stokSel = null;
      drawStok();
    } catch (e) { $("#err").textContent = e.message; }
  };
}

/* ---------- Riwayat ---------- */
async function stokRiwayat(body) {
  const filters = [["", "Semua"], ["masuk", "Masuk"], ["keluar", "Keluar"], ["opname", "Opname"]];
  body.innerHTML = `
    <div class="tabs">${filters.map(([k, l]) =>
      `<button class="chip ${k === riwayatType ? "on" : ""}" data-f="${k}">${l}</button>`).join("")}</div>
    <div class="panel" id="rwy" style="overflow-x:auto"><p class="muted">Memuat...</p></div>`;
  body.querySelector(".tabs").onclick = e => {
    const b = e.target.closest("[data-f]");
    if (b) { riwayatType = b.dataset.f; stokRiwayat(body); }
  };
  const rows = await stokApi("/riwayat" + (riwayatType ? "?type=" + riwayatType : ""));
  const label = { masuk: ["Masuk", "ok"], keluar: ["Keluar", "warn"], opname: ["Opname", ""] };
  $("#rwy").innerHTML = rows.length ? `
    <table class="tbl">
      <thead><tr><th>Waktu</th><th>Bahan</th><th>Jenis</th><th>Jumlah</th><th>Keterangan</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${fmtWaktu(r.created_at)}</td><td>${esc(r.name)}</td>
        <td><span class="tag ${label[r.type][1]}">${label[r.type][0]}</span></td>
        <td class="num ${r.qty < 0 ? "neg" : r.qty > 0 ? "pos" : ""}">${r.qty === 0 ? "0" : (r.qty > 0 ? "+" : "−") + fmtQty(r.unit, Math.abs(r.qty))}</td>
        <td><b>${esc(r.reason)}</b>${r.note ? `<small>${esc(r.note)}</small>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">Belum ada riwayat.</p>`;
}

/* ---------- Resep ---------- */
async function stokResep(body) {
  const list = await stokApi("/resep");
  body.innerHTML = `
    <p class="muted">Resep per 1 porsi. Stok bahan otomatis berkurang sesuai resep saat pesanan dibayar. Pengeditan resep nanti lewat menu Admin.</p>
    <div class="grid3">${list.map(m => `
      <div class="panel"><h3>${esc(m.name)}</h3>
        ${m.items.length ? m.items.map(i => `<div class="sumrow"><span>${esc(i.name)}</span><b>${fmtQty(i.unit, i.qty)}</b></div>`).join("")
          : `<p class="muted">Belum ada resep</p>`}
      </div>`).join("")}</div>`;
}
