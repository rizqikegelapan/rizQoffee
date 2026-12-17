const express = require("express");
const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST || "db", port: 5432,
  user: process.env.DB_USER || "kopi",
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "kopipos",
});
const app = express();
app.set("trust proxy", 1);           // 1 hop: nginx
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// Login, sesi, PIN, RBAC, audit log
const { auth, needSession, bootstrapOwner } = require("./auth")({ app, pool, wrap, HttpError });

// ---------- Publik (Dashboard tanpa PIN) ----------
app.get("/api/promos", wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT tag, title, body, icon, color FROM promos WHERE active ORDER BY sort, id");
  res.json(rows);
}));

// ---------- POS Kasir ----------
app.get("/api/pos-data", auth("kasir"), wrap(async (req, res) => {
  const { rows: menu } = await pool.query("SELECT id, name, price FROM menu_items WHERE active ORDER BY id");
  const { rows: groups } = await pool.query("SELECT code, label, multi FROM addon_groups ORDER BY sort");
  const { rows: addons } = await pool.query("SELECT id, grp, name, price, is_default FROM addons ORDER BY sort, id");
  res.json({
    menu,
    groups: groups.map(g => ({ ...g, addons: addons.filter(a => a.grp === g.code) })),
  });
}));

// Hitung harga di server, bukan dipercaya dari browser
async function calcCart(db, items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, "Keranjang kosong");
  const menuIds = items.map(i => parseInt(i.id));
  const addonIds = items.flatMap(i => (i.addons || []).map(Number));
  const { rows: menu } = await db.query(
    "SELECT id, name, price FROM menu_items WHERE active AND id = ANY($1::int[])", [menuIds]);
  const { rows: addons } = await db.query(
    "SELECT a.id, a.name, a.price, a.grp, g.multi FROM addons a JOIN addon_groups g ON g.code=a.grp WHERE a.id = ANY($1::int[])",
    [addonIds]);

  const lines = items.map(i => {
    const m = menu.find(x => x.id === parseInt(i.id));
    if (!m) throw new HttpError(400, "Menu tidak ditemukan");
    const chosen = [...new Set((i.addons || []).map(Number))].map(id => {
      const a = addons.find(x => x.id === id);
      if (!a) throw new HttpError(400, "Opsi tidak valid");
      return a;
    });
    const seen = {};
    for (const a of chosen) {
      if (!a.multi && seen[a.grp]) throw new HttpError(400, "Pilihan opsi tidak valid");
      seen[a.grp] = true;
    }
    const qty = Math.min(99, Math.max(1, parseInt(i.qty) || 1));
    const unit = m.price + chosen.reduce((s, a) => s + a.price, 0);
    return {
      menu_item_id: m.id, name: m.name, base_price: m.price,
      unit_price: unit, qty, options: chosen.map(a => a.name),
    };
  });
  return { lines, subtotal: lines.reduce((s, l) => s + l.unit_price * l.qty, 0) };
}

async function calcDiscount(db, code, subtotal) {
  if (!code) return { discount: 0, code: null };
  const { rows } = await db.query(
    "SELECT * FROM vouchers WHERE code=$1 AND active", [String(code).trim().toUpperCase()]);
  const v = rows[0];
  if (!v) throw new HttpError(400, "Kode voucher tidak valid");
  const discount = v.kind === "persen"
    ? Math.round(subtotal * v.value / 100)
    : Math.min(v.value, subtotal);
  return { discount, code: v.code };
}

app.post("/api/vouchers/check", auth("kasir"), wrap(async (req, res) => {
  const subtotal = Math.max(0, parseInt(req.body.subtotal) || 0);
  res.json(await calcDiscount(pool, req.body.code, subtotal));
}));

app.post("/api/orders", auth("kasir"), async (req, res, next) => {
  const { items, method, voucher, paid } = req.body;
  const client = await pool.connect();
  try {
    if (!["cash", "qris"].includes(method)) throw new HttpError(400, "Metode pembayaran tidak valid");
    await client.query("BEGIN");
    const { lines, subtotal } = await calcCart(client, items);
    const { discount, code } = await calcDiscount(client, voucher, subtotal);
    const total = subtotal - discount;
    const paidAmount = method === "qris" ? total : parseInt(paid) || 0;
    if (paidAmount < total) throw new HttpError(400, "Uang yang diterima kurang");
    const change = paidAmount - total;

    const { rows } = await client.query(
      `INSERT INTO orders(subtotal, discount, total, method, voucher_code, paid, change_amount)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [subtotal, discount, total, method, code, paidAmount, change]);
    for (const l of lines) {
      await client.query(
        `INSERT INTO order_items(order_id, menu_item_id, name, base_price, unit_price, qty, options)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [rows[0].id, l.menu_item_id, l.name, l.base_price, l.unit_price, l.qty, JSON.stringify(l.options)]);
    }
    await deductForOrder(client, rows[0].id, lines);   // stok berkurang sesuai resep
    await client.query("COMMIT");
    res.json({
      id: rows[0].id, created_at: rows[0].created_at,
      lines, subtotal, discount, voucher: code, total, method, paid: paidAmount, change,
    });
  } catch (e) {
    await client.query("ROLLBACK");
    next(e);
  } finally {
    client.release();
  }
});

// =====================  FASE 2: STOK  =====================
const FACTORS = { ml: { ml: 1, L: 1000 }, g: { g: 1, kg: 1000 }, pcs: { pcs: 1 } };

function factor(ing, unit) {
  const f = (FACTORS[ing.unit] || {})[unit || ing.unit];
  if (!f) throw new HttpError(400, "Satuan tidak valid");
  return f;
}

function fmtQty(unit, q) {
  const n = v => String(Math.round(v * 100) / 100).replace(".", ",");
  if (unit === "ml") return Math.abs(q) >= 1000 ? n(q / 1000) + " L" : n(q) + " ml";
  if (unit === "g") return Math.abs(q) >= 1000 ? n(q / 1000) + " kg" : n(q) + " g";
  return n(q) + " pcs";
}

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

async function getIng(db, id) {
  const { rows } = await db.query("SELECT id, code, name, unit FROM ingredients WHERE id=$1", [parseInt(id) || 0]);
  if (!rows[0]) throw new HttpError(400, "Bahan tidak ditemukan");
  return rows[0];
}

async function stockOf(db, id) {
  const { rows } = await db.query(
    "SELECT COALESCE(SUM(qty_remaining),0)::float AS s FROM stock_batches WHERE ingredient_id=$1", [id]);
  return rows[0].s;
}

// Kurangi stok dari batch paling lama (FIFO)
async function deductFifo(client, ing, qty, type, reason, note, orderId) {
  qty = Math.round(qty * 1000) / 1000;
  const { rows: batches } = await client.query(
    `SELECT id, qty_remaining::float AS rem, unit_cost::float AS cost
       FROM stock_batches WHERE ingredient_id=$1 AND qty_remaining>0
      ORDER BY received_at, id FOR UPDATE`, [ing.id]);
  let need = qty, costValue = 0;
  for (const b of batches) {
    if (need <= 0.0005) break;
    const take = Math.round(Math.min(b.rem, need) * 1000) / 1000;
    await client.query("UPDATE stock_batches SET qty_remaining = qty_remaining - $1 WHERE id=$2", [take, b.id]);
    costValue += take * b.cost;
    need -= take;
  }
  if (need > 0.0005) throw new HttpError(400, `Stok ${ing.name} tidak cukup`);
  await client.query(
    `INSERT INTO stock_movements(ingredient_id, type, qty, cost_value, reason, note, order_id)
     VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [ing.id, type, -qty, Math.round(costValue * 100) / 100, reason, note, orderId || null]);
  return costValue;
}

// Dipanggil saat pesanan dibayar: stok berkurang sesuai resep
async function deductForOrder(client, orderId, lines) {
  const { rows: recipe } = await client.query(
    "SELECT menu_item_id, ingredient_id, qty::float AS qty FROM recipes WHERE menu_item_id = ANY($1::int[])",
    [lines.map(l => l.menu_item_id)]);
  const need = new Map();
  for (const l of lines) {
    for (const r of recipe.filter(x => x.menu_item_id === l.menu_item_id)) {
      const e = need.get(r.ingredient_id) || { qty: 0, parts: [] };
      e.qty += r.qty * l.qty;
      e.parts.push(`${l.name} ×${l.qty}`);
      need.set(r.ingredient_id, e);
    }
  }
  for (const [ingId, e] of need) {
    const ing = await getIng(client, ingId);
    await deductFifo(client, ing, e.qty, "keluar", "Terjual", `Pesanan #${orderId}: ${e.parts.join(", ")}`, orderId);
  }
}

app.get("/api/stok/summary", auth("stok"), wrap(async (req, res) => {
  const { rows: ingredients } = await pool.query(
    `SELECT i.id, i.code, i.name, i.unit, i.min_qty::float AS min_qty,
            COALESCE(SUM(b.qty_remaining),0)::float AS stock,
            COALESCE(SUM(b.qty_remaining * b.unit_cost),0)::float AS value,
            (MIN(b.exp_date))::text AS nearest_exp
       FROM ingredients i
       LEFT JOIN stock_batches b ON b.ingredient_id=i.id AND b.qty_remaining>0
      GROUP BY i.id ORDER BY i.code`);
  const today = "(created_at AT TIME ZONE 'Asia/Jakarta')::date = (now() AT TIME ZONE 'Asia/Jakarta')::date";
  const { rows: [t] } = await pool.query(
    `SELECT COALESCE(SUM(cost_value) FILTER (WHERE type='masuk'),0)::float AS masuk_nilai,
            (COUNT(*) FILTER (WHERE type='masuk'))::int AS masuk_n,
            COALESCE(SUM(cost_value) FILTER (WHERE type='keluar'),0)::float AS keluar_nilai,
            (COUNT(*) FILTER (WHERE type='keluar'))::int AS keluar_n
       FROM stock_movements WHERE ${today}`);
  const { rows: [op] } = await pool.query(
    `SELECT m.qty::float AS qty, m.created_at, i.name, i.unit
       FROM stock_movements m JOIN ingredients i ON i.id=m.ingredient_id
      WHERE m.type='opname' ORDER BY m.id DESC LIMIT 1`);
  res.json({ ingredients, totals: { ...t, last_opname: op || null } });
}));

app.post("/api/stok/masuk", auth("stok"), wrap(async (req, res) => {
  await tx(async c => {
    const ing = await getIng(c, req.body.ingredient_id);
    const f = factor(ing, req.body.unit);
    const q = Math.round(Number(req.body.qty) * f * 1000) / 1000;
    if (!(q > 0)) throw new HttpError(400, "Jumlah harus lebih dari 0");
    const cost = Math.max(0, Number(req.body.cost) || 0) / f;
    const exp = /^\d{4}-\d{2}-\d{2}$/.test(req.body.exp_date || "") ? req.body.exp_date : null;
    await c.query(
      "INSERT INTO stock_batches(ingredient_id, qty_initial, qty_remaining, unit_cost, exp_date) VALUES($1,$2,$2,$3,$4)",
      [ing.id, q, cost, exp]);
    await c.query(
      "INSERT INTO stock_movements(ingredient_id, type, qty, cost_value, reason, note) VALUES($1,'masuk',$2,$3,'Barang Masuk',$4)",
      [ing.id, q, Math.round(q * cost * 100) / 100, exp ? `Exp: ${exp}` : null]);
  });
  res.json({ ok: true });
}));

app.post("/api/stok/keluar", auth("stok"), wrap(async (req, res) => {
  const reason = String(req.body.reason || "").trim().slice(0, 60);
  if (!reason) throw new HttpError(400, "Keterangan wajib diisi");
  await tx(async c => {
    const ing = await getIng(c, req.body.ingredient_id);
    const q = Math.round(Number(req.body.qty) * factor(ing, req.body.unit) * 1000) / 1000;
    if (!(q > 0)) throw new HttpError(400, "Jumlah harus lebih dari 0");
    await deductFifo(c, ing, q, "keluar", reason, null, null);
  });
  res.json({ ok: true });
}));

app.post("/api/stok/opname", auth("stok"), wrap(async (req, res) => {
  const raw = req.body.actual;
  if (raw === "" || raw == null || !(Number(raw) >= 0)) throw new HttpError(400, "Isi stok fisik yang benar");
  await tx(async c => {
    const ing = await getIng(c, req.body.ingredient_id);
    const actual = Math.round(Number(raw) * factor(ing, req.body.unit) * 1000) / 1000;
    const sys = await stockOf(c, ing.id);
    const diff = Math.round((actual - sys) * 1000) / 1000;
    const extra = String(req.body.note || "").trim();
    const note = `Sistem ${fmtQty(ing.unit, sys)} → Fisik ${fmtQty(ing.unit, actual)}` + (extra ? `. ${extra}` : "");
    if (diff < 0) {
      await deductFifo(c, ing, -diff, "opname", "Stok opname", note, null);
    } else if (diff > 0) {
      const { rows } = await c.query(
        "SELECT unit_cost::float AS c FROM stock_batches WHERE ingredient_id=$1 ORDER BY id DESC LIMIT 1", [ing.id]);
      const cost = rows[0] ? rows[0].c : 0;
      await c.query(
        "INSERT INTO stock_batches(ingredient_id, qty_initial, qty_remaining, unit_cost) VALUES($1,$2,$2,$3)",
        [ing.id, diff, cost]);
      await c.query(
        "INSERT INTO stock_movements(ingredient_id, type, qty, cost_value, reason, note) VALUES($1,'opname',$2,$3,'Stok opname',$4)",
        [ing.id, diff, Math.round(diff * cost * 100) / 100, note]);
    } else {
      await c.query(
        "INSERT INTO stock_movements(ingredient_id, type, qty, reason, note) VALUES($1,'opname',0,'Stok opname',$2)",
        [ing.id, note + " (sesuai)"]);
    }
  });
  res.json({ ok: true });
}));

app.get("/api/stok/riwayat", auth("stok"), wrap(async (req, res) => {
  const type = ["masuk", "keluar", "opname"].includes(req.query.type) ? req.query.type : null;
  const { rows } = await pool.query(
    `SELECT m.id, m.type, m.qty::float AS qty, m.reason, m.note, m.created_at, i.name, i.unit
       FROM stock_movements m JOIN ingredients i ON i.id=m.ingredient_id
      WHERE ($1::text IS NULL OR m.type=$1) ORDER BY m.id DESC LIMIT 200`, [type]);
  res.json(rows);
}));

app.get("/api/stok/resep", auth("stok"), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT mi.id, mi.name,
            COALESCE(json_agg(json_build_object('name', i.name, 'qty', r.qty::float, 'unit', i.unit) ORDER BY i.code)
                     FILTER (WHERE r.id IS NOT NULL), '[]') AS items
       FROM menu_items mi
       LEFT JOIN recipes r ON r.menu_item_id=mi.id
       LEFT JOIN ingredients i ON i.id=r.ingredient_id
      WHERE mi.active GROUP BY mi.id ORDER BY mi.id`);
  res.json(rows);
}));

// =====================  FASE 3: FINANSIAL & OPERASIONAL  =====================
const JKT_DATE = "(created_at AT TIME ZONE 'Asia/Jakarta')::date";
const JKT_TODAY = "(now() AT TIME ZONE 'Asia/Jakarta')::date";

// ----- Publik: checklist harian & jadwal jaga hari ini (untuk Dashboard) -----
app.get("/api/checklist", wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT ci.id, ci.section, ci.label, (cd.item_id IS NOT NULL) AS done
       FROM checklist_items ci
       LEFT JOIN checklist_done cd ON cd.item_id=ci.id AND cd.day=${JKT_TODAY}
      WHERE ci.active ORDER BY (ci.section='Tutup'), ci.sort, ci.id`);
  res.json(rows);
}));

app.post("/api/checklist/:id/toggle", needSession, wrap(async (req, res) => {
  const id = parseInt(req.params.id) || 0;
  const { rows } = await pool.query("SELECT 1 FROM checklist_items WHERE id=$1 AND active", [id]);
  if (!rows[0]) throw new HttpError(404, "Item tidak ditemukan");
  const del = await pool.query(`DELETE FROM checklist_done WHERE item_id=$1 AND day=${JKT_TODAY}`, [id]);
  if (del.rowCount === 0)
    await pool.query(`INSERT INTO checklist_done(item_id, day) VALUES($1, ${JKT_TODAY})`, [id]);
  res.json({ done: del.rowCount === 0 });
}));

app.get("/api/jadwal-hari-ini", wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.shift, array_agg(st.name ORDER BY st.name) AS names
       FROM schedule s JOIN staff st ON st.id=s.staff_id AND st.active
      WHERE s.day = (EXTRACT(ISODOW FROM now() AT TIME ZONE 'Asia/Jakarta')::int - 1)
      GROUP BY s.shift ORDER BY s.shift`);
  res.json(rows);
}));

// ----- Finansial -----
async function nowInfo(month) {
  const { rows: [r] } = await pool.query(
    `SELECT to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYY-MM') AS month,
            to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD') AS today`);
  return { month: /^\d{4}-(0[1-9]|1[0-2])$/.test(month || "") ? month : r.month, today: r.today };
}

app.get("/api/fin/analisis", auth("finansial"), wrap(async (req, res) => {
  const { month, today } = await nowInfo(req.query.month);
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const end = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const R = col => `(${col} AT TIME ZONE 'Asia/Jakarta')::date BETWEEN $1::date AND $2::date`;

  const { rows: days } = await pool.query(
    `WITH days AS (SELECT generate_series($1::date, $2::date, interval '1 day')::date AS d),
      o AS (SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, SUM(total)::int AS revenue,
                   COUNT(*)::int AS orders, SUM(discount)::int AS discount
              FROM orders WHERE ${R("created_at")} GROUP BY 1),
      c AS (SELECT (o.created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, SUM(oi.qty)::int AS cups
              FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE ${R("o.created_at")} GROUP BY 1),
      h AS (SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, SUM(cost_value)::float AS hpp
              FROM stock_movements WHERE reason='Terjual' AND ${R("created_at")} GROUP BY 1),
      e AS (SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, SUM(amount)::int AS biaya
              FROM expenses WHERE kind='keluar' AND in_pnl AND ${R("created_at")} GROUP BY 1)
     SELECT to_char(days.d,'YYYY-MM-DD') AS date,
            COALESCE(o.revenue,0) AS revenue, COALESCE(o.orders,0) AS orders, COALESCE(o.discount,0) AS discount,
            COALESCE(c.cups,0) AS cups, COALESCE(h.hpp,0) AS hpp, COALESCE(e.biaya,0) AS biaya
       FROM days LEFT JOIN o ON o.d=days.d LEFT JOIN c ON c.d=days.d
                 LEFT JOIN h ON h.d=days.d LEFT JOIN e ON e.d=days.d
      ORDER BY days.d`, [start, end]);

  const sum = k => days.reduce((s, x) => s + x[k], 0);
  const totals = {
    revenue: sum("revenue"), cups: sum("cups"), orders: sum("orders"), discount: sum("discount"),
    hpp: Math.round(sum("hpp")), biaya: sum("biaya"),
  };
  totals.profit = totals.revenue - totals.hpp - totals.biaya;

  const { rows: by_method } = await pool.query(
    `SELECT method, SUM(total)::int AS total, COUNT(*)::int AS n FROM orders
      WHERE ${R("created_at")} GROUP BY method`, [start, end]);
  const { rows: top } = await pool.query(
    `SELECT oi.name, SUM(oi.qty)::int AS cups, SUM(oi.unit_price*oi.qty)::int AS revenue
       FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE ${R("o.created_at")}
      GROUP BY oi.name ORDER BY cups DESC LIMIT 5`, [start, end]);
  res.json({ month, today, days, totals, by_method, top });
}));

async function cashToday(db) {
  const { rows: [c] } = await db.query(
    `SELECT COALESCE(SUM(total) FILTER (WHERE method='cash'),0)::int AS cash_sales
       FROM orders WHERE ${JKT_DATE} = ${JKT_TODAY}`);
  const { rows: [e] } = await db.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE kind='masuk'),0)::int AS kas_masuk,
            COALESCE(SUM(amount) FILTER (WHERE kind='keluar'),0)::int AS kas_keluar
       FROM expenses WHERE ${JKT_DATE} = ${JKT_TODAY}`);
  return { ...c, ...e };
}

app.get("/api/fin/kas", auth("finansial"), wrap(async (req, res) => {
  const { month } = await nowInfo(req.query.month);
  const k = await cashToday(pool);
  const { rows: expenses } = await pool.query(
    `SELECT id, kind, category, amount, note, created_at FROM expenses
      WHERE to_char(created_at AT TIME ZONE 'Asia/Jakarta','YYYY-MM')=$1 ORDER BY id DESC LIMIT 200`, [month]);
  const { rows: closings } = await pool.query("SELECT * FROM cash_closings ORDER BY id DESC LIMIT 10");
  res.json({ ...k, suggested_opening: closings[0] ? closings[0].actual_cash : 0, expenses, closings });
}));

app.post("/api/fin/biaya", auth("finansial"), wrap(async (req, res) => {
  const kind = req.body.kind;
  const category = String(req.body.category || "").trim().slice(0, 40);
  const amount = parseInt(req.body.amount);
  if (!["keluar", "masuk"].includes(kind)) throw new HttpError(400, "Jenis tidak valid");
  if (!category) throw new HttpError(400, "Kategori wajib diisi");
  if (!(amount > 0) || amount > 1000000000) throw new HttpError(400, "Jumlah tidak valid");
  const inPnl = !(kind === "keluar" && category === "Belanja Bahan"); // belanja bahan sudah dihitung lewat HPP
  await pool.query(
    "INSERT INTO expenses(kind, category, amount, note, in_pnl) VALUES($1,$2,$3,$4,$5)",
    [kind, category, amount, String(req.body.note || "").trim().slice(0, 120) || null, inPnl]);
  res.json({ ok: true });
}));

app.delete("/api/fin/biaya/:id", auth("finansial"), wrap(async (req, res) => {
  await pool.query("DELETE FROM expenses WHERE id=$1", [parseInt(req.params.id) || 0]);
  res.json({ ok: true });
}));

app.post("/api/fin/tutup-kas", auth("finansial"), wrap(async (req, res) => {
  const opening = parseInt(req.body.opening);
  const actual = parseInt(req.body.actual);
  if (!(opening >= 0)) throw new HttpError(400, "Modal awal tidak valid");
  if (req.body.actual === "" || req.body.actual == null || !(actual >= 0)) throw new HttpError(400, "Isi uang fisik di laci");
  const k = await cashToday(pool);
  const system = opening + k.cash_sales + k.kas_masuk - k.kas_keluar;
  const diff = actual - system;
  await pool.query(
    `INSERT INTO cash_closings(opening, cash_sales, kas_masuk, kas_keluar, system_cash, actual_cash, diff, note)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [opening, k.cash_sales, k.kas_masuk, k.kas_keluar, system, actual, diff,
     String(req.body.note || "").trim().slice(0, 120) || null]);
  res.json({ system, diff });
}));

// ----- Operasional: menu, resep, bahan -----
async function saveRecipe(c, menuId, recipe) {
  const list = Array.isArray(recipe) ? recipe : [];
  const seen = new Set();
  await c.query("DELETE FROM recipes WHERE menu_item_id=$1", [menuId]);
  for (const r of list) {
    const id = parseInt(r.ingredient_id);
    const qty = Math.round(Number(r.qty) * 1000) / 1000;
    if (!id || !(qty > 0) || seen.has(id)) continue;
    await getIng(c, id);
    seen.add(id);
    await c.query("INSERT INTO recipes(menu_item_id, ingredient_id, qty) VALUES($1,$2,$3)", [menuId, id, qty]);
  }
}

function menuInput(body) {
  const name = String(body.name || "").trim().slice(0, 60);
  const price = parseInt(body.price);
  if (!name) throw new HttpError(400, "Nama menu wajib diisi");
  if (!(price >= 0) || price > 10000000) throw new HttpError(400, "Harga tidak valid");
  return { name, price };
}

app.get("/api/ops/menu", auth("finansial"), wrap(async (req, res) => {
  const { rows: menus } = await pool.query(
    `SELECT mi.id, mi.name, mi.price,
            COALESCE(json_agg(json_build_object('ingredient_id', r.ingredient_id, 'qty', r.qty::float) ORDER BY i.code)
                     FILTER (WHERE r.id IS NOT NULL), '[]') AS recipe
       FROM menu_items mi
       LEFT JOIN recipes r ON r.menu_item_id=mi.id
       LEFT JOIN ingredients i ON i.id=r.ingredient_id
      WHERE mi.active GROUP BY mi.id ORDER BY mi.id`);
  const { rows: ingredients } = await pool.query(
    "SELECT id, code, name, unit, min_qty::float AS min_qty FROM ingredients ORDER BY code");
  res.json({ menus, ingredients });
}));

app.post("/api/ops/menu", auth("finansial"), wrap(async (req, res) => {
  const { name, price } = menuInput(req.body);
  const id = await tx(async c => {
    const { rows } = await c.query("INSERT INTO menu_items(name, price) VALUES($1,$2) RETURNING id", [name, price]);
    await saveRecipe(c, rows[0].id, req.body.recipe);
    return rows[0].id;
  });
  res.json({ id });
}));

app.put("/api/ops/menu/:id", auth("finansial"), wrap(async (req, res) => {
  const { name, price } = menuInput(req.body);
  const id = parseInt(req.params.id) || 0;
  await tx(async c => {
    const r = await c.query("UPDATE menu_items SET name=$1, price=$2 WHERE id=$3 AND active", [name, price, id]);
    if (!r.rowCount) throw new HttpError(404, "Menu tidak ditemukan");
    await saveRecipe(c, id, req.body.recipe);
  });
  res.json({ ok: true });
}));

app.delete("/api/ops/menu/:id", auth("finansial"), wrap(async (req, res) => {
  await pool.query("UPDATE menu_items SET active=false WHERE id=$1", [parseInt(req.params.id) || 0]);
  res.json({ ok: true });
}));

app.post("/api/ops/bahan", auth("finansial"), wrap(async (req, res) => {
  const code = parseInt(req.body.code);
  const name = String(req.body.name || "").trim().slice(0, 60);
  const unit = req.body.unit;
  const min = Math.max(0, Number(req.body.min_qty) || 0);
  if (!(code > 0)) throw new HttpError(400, "Value harus angka lebih dari 0");
  if (!name) throw new HttpError(400, "Nama bahan wajib diisi");
  if (!["ml", "g", "pcs"].includes(unit)) throw new HttpError(400, "Satuan tidak valid");
  try {
    await pool.query("INSERT INTO ingredients(code, name, unit, min_qty) VALUES($1,$2,$3,$4)", [code, name, unit, min]);
  } catch (e) {
    if (e.code === "23505") throw new HttpError(400, "Value sudah dipakai bahan lain");
    throw e;
  }
  res.json({ ok: true });
}));

// ----- Operasional: jadwal -----
app.get("/api/ops/jadwal", auth("finansial"), wrap(async (req, res) => {
  const { rows: staff } = await pool.query("SELECT id, name FROM staff WHERE active ORDER BY name");
  const { rows: schedule } = await pool.query(
    `SELECT s.id, s.day, s.shift, s.staff_id, st.name
       FROM schedule s JOIN staff st ON st.id=s.staff_id WHERE st.active ORDER BY st.name`);
  res.json({ staff, schedule });
}));

app.post("/api/ops/staff", auth("finansial"), wrap(async (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 40);
  if (!name) throw new HttpError(400, "Nama wajib diisi");
  await pool.query("INSERT INTO staff(name) VALUES($1)", [name]);
  res.json({ ok: true });
}));

app.delete("/api/ops/staff/:id", auth("finansial"), wrap(async (req, res) => {
  const id = parseInt(req.params.id) || 0;
  await pool.query("UPDATE staff SET active=false WHERE id=$1", [id]);
  await pool.query("DELETE FROM schedule WHERE staff_id=$1", [id]);
  res.json({ ok: true });
}));

app.post("/api/ops/jadwal", auth("finansial"), wrap(async (req, res) => {
  const day = parseInt(req.body.day), shift = parseInt(req.body.shift), staff = parseInt(req.body.staff_id);
  if (!(day >= 0 && day <= 6) || ![1, 2].includes(shift) || !staff) throw new HttpError(400, "Data jadwal tidak valid");
  await pool.query(
    "INSERT INTO schedule(day, shift, staff_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [day, shift, staff]);
  res.json({ ok: true });
}));

app.delete("/api/ops/jadwal/:id", auth("finansial"), wrap(async (req, res) => {
  await pool.query("DELETE FROM schedule WHERE id=$1", [parseInt(req.params.id) || 0]);
  res.json({ ok: true });
}));

// ----- Operasional: promo, voucher, checklist -----
const PROMO_TAGS = ["PROMO", "DISKON", "MENU BARU", "BESOK", "INFO"];
const PROMO_COLORS = ["green", "coral", "blue", "amber", "purple"];

app.get("/api/ops/promos", auth("finansial"), wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT id, tag, title, body, icon, color FROM promos WHERE active ORDER BY sort, id");
  res.json(rows);
}));

app.post("/api/ops/promos", auth("finansial"), wrap(async (req, res) => {
  const tag = PROMO_TAGS.includes(req.body.tag) ? req.body.tag : "INFO";
  const color = PROMO_COLORS.includes(req.body.color) ? req.body.color : "green";
  const title = String(req.body.title || "").trim().slice(0, 60);
  const body = String(req.body.body || "").trim().slice(0, 200);
  const icon = String(req.body.icon || "🎉").trim().slice(0, 8) || "🎉";
  if (!title) throw new HttpError(400, "Judul wajib diisi");
  await pool.query(
    "INSERT INTO promos(tag, title, body, icon, color, sort) VALUES($1,$2,$3,$4,$5,(SELECT COALESCE(MAX(sort),0)+1 FROM promos))",
    [tag, title, body, icon, color]);
  res.json({ ok: true });
}));

app.delete("/api/ops/promos/:id", auth("finansial"), wrap(async (req, res) => {
  await pool.query("UPDATE promos SET active=false WHERE id=$1", [parseInt(req.params.id) || 0]);
  res.json({ ok: true });
}));

app.get("/api/ops/vouchers", auth("finansial"), wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT code, kind, value FROM vouchers WHERE active ORDER BY code");
  res.json(rows);
}));

app.post("/api/ops/vouchers", auth("finansial"), wrap(async (req, res) => {
  const code = String(req.body.code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  const kind = req.body.kind;
  const value = parseInt(req.body.value);
  if (!code) throw new HttpError(400, "Kode voucher wajib diisi (huruf/angka)");
  if (!["nominal", "persen"].includes(kind)) throw new HttpError(400, "Jenis voucher tidak valid");
  if (!(value > 0) || (kind === "persen" && value > 100)) throw new HttpError(400, "Nilai voucher tidak valid");
  await pool.query(
    `INSERT INTO vouchers(code, kind, value, active) VALUES($1,$2,$3,true)
     ON CONFLICT (code) DO UPDATE SET kind=$2, value=$3, active=true`, [code, kind, value]);
  res.json({ ok: true });
}));

app.delete("/api/ops/vouchers/:code", auth("finansial"), wrap(async (req, res) => {
  await pool.query("UPDATE vouchers SET active=false WHERE code=$1", [String(req.params.code).toUpperCase()]);
  res.json({ ok: true });
}));

app.get("/api/ops/checklist-items", auth("finansial"), wrap(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, section, label FROM checklist_items WHERE active ORDER BY (section='Tutup'), sort, id");
  res.json(rows);
}));

app.post("/api/ops/checklist-items", auth("finansial"), wrap(async (req, res) => {
  const section = req.body.section === "Tutup" ? "Tutup" : "Buka";
  const label = String(req.body.label || "").trim().slice(0, 120);
  if (!label) throw new HttpError(400, "Isi tugas wajib diisi");
  await pool.query(
    "INSERT INTO checklist_items(section, label, sort) VALUES($1,$2,(SELECT COALESCE(MAX(sort),0)+1 FROM checklist_items WHERE section=$1))",
    [section, label]);
  res.json({ ok: true });
}));

app.delete("/api/ops/checklist-items/:id", auth("finansial"), wrap(async (req, res) => {
  await pool.query("UPDATE checklist_items SET active=false WHERE id=$1", [parseInt(req.params.id) || 0]);
  res.json({ ok: true });
}));

app.use((err, req, res, next) => {
  if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(err);
  res.status(500).json({ error: "Kesalahan server" });
});

(async () => {
  for (let i = 0; i < 15; i++) {
    try { await pool.query("SELECT 1"); break; }
    catch (e) { console.log("Menunggu database..."); await new Promise(r => setTimeout(r, 2000)); }
  }
  try {
    await bootstrapOwner();
  } catch (e) {
    console.error("GAGAL MEMULAI:", e.message);
    process.exit(1);
  }
  app.listen(3000, () => console.log("API jalan di port 3000"));
})();
