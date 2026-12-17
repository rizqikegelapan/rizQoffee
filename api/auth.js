// Login, sesi, PIN, RBAC, lockout, dan audit log
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

// Matriks RBAC: role -> modul yang boleh dibuka
const ROLES = {
  owner:   ["kasir", "stok", "finansial", "admin"],
  manajer: ["stok", "finansial"],
  gudang:  ["stok"],
  kasir:   ["kasir"],
};
const MODULES = ["kasir", "stok", "finansial", "admin"];
const POLICY = {
  maxLoginFails: 5, lockMinutes: 5, maxPinFails: 5,
  sessionIdleMin: 30, sessionMaxHours: 12, clientIdleSec: 60,
  minPassword: 8, rateLimitLogin: "20 percobaan / 5 menit / IP",
};

const PASS_MSG = "Password minimal 8 karakter dan mengandung huruf dan angka";
const PIN_MSG = "PIN harus 4 sampai 6 angka";
const validPassword = p => typeof p === "string" && p.length >= 8 && p.length <= 72 && /[A-Za-z]/.test(p) && /\d/.test(p);
const validPin = p => /^\d{4,6}$/.test(String(p || ""));
const validUsername = u => /^[a-z0-9._-]{3,30}$/.test(u);

module.exports = function init({ app, pool, wrap, HttpError }) {
  const sha = t => crypto.createHash("sha256").update(t).digest("hex");
  const DUMMY_HASH = bcrypt.hashSync("dummy-password-untuk-timing", 10); // supaya waktu respon sama walau user tidak ada

  // ---------- rate limit sederhana (per IP) ----------
  const hits = new Map();
  function tooMany(key, max, windowMs) {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 2000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
    return arr.length > max;
  }

  // ---------- audit ----------
  async function audit(req, action, o = {}) {
    const u = o.user || req.user || {};
    try {
      await pool.query(
        "INSERT INTO audit_log(user_id, username, action, detail, ip, ok) VALUES($1,$2,$3,$4,$5,$6)",
        [u.id || null, u.username || o.username || null, action, o.detail ? String(o.detail).slice(0, 300) : null, req.ip || null, o.ok !== false]);
    } catch (e) { console.error("Audit gagal:", e.message); }
  }

  const safeBody = b => {
    if (!b || typeof b !== "object") return "";
    const o = {};
    for (const [k, v] of Object.entries(b)) {
      if (/pass|pin/i.test(k)) continue;                      // jangan pernah mencatat password / PIN
      o[k] = typeof v === "string" ? v.slice(0, 80) : (v && typeof v === "object" ? "[...]" : v);
    }
    return JSON.stringify(o).slice(0, 300);
  };

  const ACTION_NAMES = {
    "POST /api/admin/users": "USER_CREATE", "PUT /api/admin/users/:id": "USER_UPDATE",
    "POST /api/admin/users/:id/reset": "USER_RESET", "POST /api/admin/users/:id/unlock": "USER_UNLOCK",
    "POST /api/ops/menu": "MENU_CREATE", "PUT /api/ops/menu/:id": "MENU_UPDATE", "DELETE /api/ops/menu/:id": "MENU_DELETE",
    "POST /api/ops/bahan": "BAHAN_CREATE", "POST /api/fin/tutup-kas": "TUTUP_KAS",
    "POST /api/fin/biaya": "KAS_CATAT", "DELETE /api/fin/biaya/:id": "KAS_HAPUS",
    "POST /api/stok/masuk": "STOK_MASUK", "POST /api/stok/keluar": "STOK_KELUAR", "POST /api/stok/opname": "STOK_OPNAME",
    "POST /api/ops/vouchers": "VOUCHER_SIMPAN", "DELETE /api/ops/vouchers/:code": "VOUCHER_NONAKTIF",
    "POST /api/ops/promos": "PROMO_CREATE", "DELETE /api/ops/promos/:id": "PROMO_DELETE",
  };
  const SKIP_AUDIT = [/^\/api\/auth\//, /^\/api\/orders$/, /^\/api\/checklist\//, /^\/api\/vouchers\/check$/];

  // Semua perubahan data yang berhasil dicatat otomatis
  app.use((req, res, next) => {
    if (req.method === "GET" || !req.path.startsWith("/api/") || SKIP_AUDIT.some(r => r.test(req.path))) return next();
    res.on("finish", () => {
      if (!req.user || res.statusCode >= 400) return;
      const key = `${req.method} ${req.route ? req.baseUrl + req.route.path : req.path}`;
      audit(req, ACTION_NAMES[key] || key, { detail: safeBody(req.body) });
    });
    next();
  });

  // ---------- sesi ----------
  async function loadSession(req) {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return null;
    const { rows } = await pool.query(
      `SELECT s.token_hash, s.user_id, s.unlocked, s.last_seen, s.expires_at, u.username, u.full_name, u.role, u.active
         FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1`, [sha(token)]);
    const s = rows[0];
    if (!s) return null;
    const now = Date.now();
    if (!s.active || new Date(s.expires_at) < now || now - new Date(s.last_seen) > POLICY.sessionIdleMin * 60000) {
      await pool.query("DELETE FROM sessions WHERE token_hash=$1", [s.token_hash]);
      return null;
    }
    await pool.query("UPDATE sessions SET last_seen=now() WHERE token_hash=$1", [s.token_hash]);
    return s;
  }

  const needSession = async (req, res, next) => {
    try {
      const s = await loadSession(req);
      if (!s) return res.status(401).json({ error: "Belum login atau sesi berakhir", code: "UNAUTH" });
      req.session = s;
      req.user = { id: s.user_id, username: s.username, role: s.role, full_name: s.full_name };
      next();
    } catch (e) { next(e); }
  };

  // auth("kasir") = harus login, role harus punya modul itu, dan layar tidak sedang terkunci PIN
  function auth(...modules) {
    return (req, res, next) => needSession(req, res, async err => {
      if (err) return next(err);
      try {
        const allowed = ROLES[req.user.role] || [];
        if (modules.length && !modules.some(m => allowed.includes(m))) {
          await audit(req, "ACCESS_DENIED", { detail: `${req.method} ${req.originalUrl} butuh ${modules.join("/")}`, ok: false });
          return res.status(403).json({ error: `Akses ditolak: role '${req.user.role}' tidak boleh membuka modul ini`, code: "FORBIDDEN" });
        }
        if (!req.session.unlocked) return res.status(423).json({ error: "Terkunci. Masukkan PIN untuk melanjutkan", code: "LOCKED" });
        next();
      } catch (e) { next(e); }
    });
  }

  const publicUser = u => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, modules: ROLES[u.role] || [] });

  // ---------- login ----------
  app.post("/api/auth/login", wrap(async (req, res) => {
    if (tooMany("login:" + req.ip, 20, 5 * 60000)) {
      await audit(req, "LOGIN_RATE_LIMIT", { detail: `IP ${req.ip}`, ok: false });
      throw new HttpError(429, "Terlalu banyak percobaan login. Coba lagi beberapa menit lagi.", "RATE_LIMIT");
    }
    const username = String(req.body.username || "").trim().toLowerCase().slice(0, 40);
    const password = String(req.body.password || "");
    const { rows } = await pool.query("SELECT * FROM users WHERE username=$1", [username]);
    const u = rows[0];

    if (u && u.locked_until && new Date(u.locked_until) > new Date()) {
      await audit(req, "LOGIN_BLOCKED", { username, detail: "akun sedang terkunci", ok: false });
      const t = new Date(u.locked_until).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });
      throw new HttpError(423, `Akun terkunci karena terlalu banyak percobaan gagal. Coba lagi setelah pukul ${t.replace(".", ":")}.`, "ACCOUNT_LOCKED");
    }

    const passOk = await bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
    if (!u || !u.active || !passOk) {
      if (u) {
        const { rows: [r] } = await pool.query(
          `UPDATE users SET
             locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + interval '${POLICY.lockMinutes} minutes' ELSE locked_until END,
             failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
           WHERE id=$1 RETURNING locked_until, failed_attempts`, [u.id, POLICY.maxLoginFails]);
        if (r.failed_attempts === 0) {
          await audit(req, "ACCOUNT_LOCKED", { username, detail: `${POLICY.maxLoginFails}x password salah, dikunci ${POLICY.lockMinutes} menit`, ok: false });
          throw new HttpError(423, `Terlalu banyak percobaan gagal. Akun dikunci ${POLICY.lockMinutes} menit.`, "ACCOUNT_LOCKED");
        }
      }
      await audit(req, "LOGIN_FAIL", { username, detail: u ? "password salah / akun nonaktif" : "username tidak dikenal", ok: false });
      throw new HttpError(401, "Username atau password salah", "BAD_LOGIN");
    }

    await pool.query("UPDATE users SET failed_attempts=0, locked_until=NULL, last_login=now() WHERE id=$1", [u.id]);
    await pool.query("DELETE FROM sessions WHERE expires_at < now() OR last_seen < now() - interval '" + POLICY.sessionIdleMin + " minutes'");
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      `INSERT INTO sessions(token_hash, user_id, expires_at, ip, user_agent)
       VALUES($1,$2, now() + interval '${POLICY.sessionMaxHours} hours', $3, $4)`,
      [sha(token), u.id, req.ip, String(req.headers["user-agent"] || "").slice(0, 200)]);
    await audit(req, "LOGIN_OK", { user: u });
    res.json({ token, user: publicUser(u) });
  }));

  app.get("/api/auth/me", needSession, wrap(async (req, res) => {
    res.json({ user: publicUser({ ...req.user, id: req.user.id }), unlocked: req.session.unlocked });
  }));

  // Cek hak akses ke modul (dipakai UI sebelum membuka menu)
  app.get("/api/auth/check/:module", needSession, wrap(async (req, res) => {
    const m = String(req.params.module);
    if (!MODULES.includes(m) || !(ROLES[req.user.role] || []).includes(m)) {
      await audit(req, "ACCESS_DENIED", { detail: `membuka modul ${m.slice(0, 20)}`, ok: false });
      throw new HttpError(403, `Akses ditolak: role '${req.user.role}' tidak boleh membuka modul ini`, "FORBIDDEN");
    }
    res.json({ ok: true });
  }));

  app.post("/api/auth/pin", needSession, wrap(async (req, res) => {
    const { rows: [u] } = await pool.query("SELECT pin_hash FROM users WHERE id=$1", [req.user.id]);
    if (!(await bcrypt.compare(String(req.body.pin || ""), u.pin_hash))) {
      const { rows: [s] } = await pool.query(
        "UPDATE sessions SET pin_failed = pin_failed + 1 WHERE token_hash=$1 RETURNING pin_failed", [req.session.token_hash]);
      if (s.pin_failed >= POLICY.maxPinFails) {
        await pool.query("DELETE FROM sessions WHERE token_hash=$1", [req.session.token_hash]);
        await audit(req, "PIN_LOCKOUT", { detail: `${POLICY.maxPinFails}x PIN salah, sesi dihentikan`, ok: false });
        throw new HttpError(401, "Terlalu banyak PIN salah. Sesi dihentikan, silakan login ulang.", "UNAUTH");
      }
      await audit(req, "PIN_FAIL", { detail: `PIN salah (${s.pin_failed}/${POLICY.maxPinFails})`, ok: false });
      throw new HttpError(401, `PIN salah (sisa percobaan: ${POLICY.maxPinFails - s.pin_failed})`, "PIN_WRONG");
    }
    await pool.query("UPDATE sessions SET unlocked=true, pin_failed=0 WHERE token_hash=$1", [req.session.token_hash]);
    res.json({ ok: true });
  }));

  app.post("/api/auth/lock", needSession, wrap(async (req, res) => {
    await pool.query("UPDATE sessions SET unlocked=false WHERE token_hash=$1", [req.session.token_hash]);
    res.json({ ok: true });
  }));

  app.post("/api/auth/logout", needSession, wrap(async (req, res) => {
    await pool.query("DELETE FROM sessions WHERE token_hash=$1", [req.session.token_hash]);
    await audit(req, "LOGOUT");
    res.json({ ok: true });
  }));

  async function checkOwnPassword(req, pw) {
    const { rows: [u] } = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.user.id]);
    if (!(await bcrypt.compare(String(pw || ""), u.password_hash))) {
      await audit(req, "PASSWORD_CHECK_FAIL", { detail: "verifikasi password gagal", ok: false });
      throw new HttpError(400, "Password saat ini salah", "BAD_PASSWORD");
    }
  }

  app.post("/api/auth/change-password", needSession, wrap(async (req, res) => {
    await checkOwnPassword(req, req.body.old);
    if (!validPassword(req.body.password)) throw new HttpError(400, PASS_MSG);
    await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2", [await bcrypt.hash(req.body.password, 10), req.user.id]);
    await pool.query("DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2", [req.user.id, req.session.token_hash]);
    await audit(req, "PASSWORD_CHANGE");
    res.json({ ok: true });
  }));

  app.post("/api/auth/change-pin", needSession, wrap(async (req, res) => {
    await checkOwnPassword(req, req.body.password);
    if (!validPin(req.body.pin)) throw new HttpError(400, PIN_MSG);
    await pool.query("UPDATE users SET pin_hash=$1 WHERE id=$2", [await bcrypt.hash(String(req.body.pin), 10), req.user.id]);
    await audit(req, "PIN_CHANGE");
    res.json({ ok: true });
  }));

  // ---------- Admin (hanya role dengan modul "admin" = owner) ----------
  app.get("/api/admin/rbac", auth("admin"), wrap(async (req, res) => res.json({ roles: ROLES, modules: MODULES, policy: POLICY })));

  app.get("/api/admin/users", auth("admin"), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, username, full_name, role, active, failed_attempts, last_login, created_at,
              (locked_until IS NOT NULL AND locked_until > now()) AS locked
         FROM users ORDER BY id`);
    res.json(rows);
  }));

  app.post("/api/admin/users", auth("admin"), wrap(async (req, res) => {
    const username = String(req.body.username || "").trim().toLowerCase();
    const full_name = String(req.body.full_name || "").trim().slice(0, 60);
    const role = req.body.role;
    if (!validUsername(username)) throw new HttpError(400, "Username 3-30 karakter: huruf kecil, angka, titik, strip, atau underscore");
    if (!full_name) throw new HttpError(400, "Nama lengkap wajib diisi");
    if (!ROLES[role]) throw new HttpError(400, "Role tidak valid");
    if (!validPassword(req.body.password)) throw new HttpError(400, PASS_MSG);
    if (!validPin(req.body.pin)) throw new HttpError(400, PIN_MSG);
    try {
      await pool.query(
        "INSERT INTO users(username, full_name, role, password_hash, pin_hash) VALUES($1,$2,$3,$4,$5)",
        [username, full_name, role, await bcrypt.hash(req.body.password, 10), await bcrypt.hash(String(req.body.pin), 10)]);
    } catch (e) {
      if (e.code === "23505") throw new HttpError(400, "Username sudah dipakai");
      throw e;
    }
    res.json({ ok: true });
  }));

  app.put("/api/admin/users/:id", auth("admin"), wrap(async (req, res) => {
    const id = parseInt(req.params.id) || 0;
    if (id === req.user.id) throw new HttpError(400, "Akun sendiri tidak bisa diubah dari sini");
    const full_name = String(req.body.full_name || "").trim().slice(0, 60);
    if (!full_name) throw new HttpError(400, "Nama lengkap wajib diisi");
    if (!ROLES[req.body.role]) throw new HttpError(400, "Role tidak valid");
    const r = await pool.query("UPDATE users SET full_name=$1, role=$2, active=$3 WHERE id=$4",
      [full_name, req.body.role, req.body.active !== false, id]);
    if (!r.rowCount) throw new HttpError(404, "Pengguna tidak ditemukan");
    await pool.query("DELETE FROM sessions WHERE user_id=$1", [id]);   // perubahan hak akses berlaku segera
    res.json({ ok: true });
  }));

  app.post("/api/admin/users/:id/reset", auth("admin"), wrap(async (req, res) => {
    const id = parseInt(req.params.id) || 0;
    const { password, pin } = req.body;
    if (!password && !pin) throw new HttpError(400, "Isi password baru dan/atau PIN baru");
    if (password && !validPassword(password)) throw new HttpError(400, PASS_MSG);
    if (pin && !validPin(pin)) throw new HttpError(400, PIN_MSG);
    const { rows } = await pool.query("SELECT id FROM users WHERE id=$1", [id]);
    if (!rows[0]) throw new HttpError(404, "Pengguna tidak ditemukan");
    if (password) await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2", [await bcrypt.hash(password, 10), id]);
    if (pin) await pool.query("UPDATE users SET pin_hash=$1 WHERE id=$2", [await bcrypt.hash(String(pin), 10), id]);
    await pool.query("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=$1", [id]);
    await pool.query("DELETE FROM sessions WHERE user_id=$1", [id]);
    res.json({ ok: true });
  }));

  app.post("/api/admin/users/:id/unlock", auth("admin"), wrap(async (req, res) => {
    await pool.query("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=$1", [parseInt(req.params.id) || 0]);
    res.json({ ok: true });
  }));

  app.get("/api/admin/audit", auth("admin"), wrap(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 50);
    const onlyFail = req.query.ok === "false";
    const { rows } = await pool.query(
      `SELECT id, username, action, detail, ip, ok, created_at FROM audit_log
        WHERE ($1::text = '' OR username ILIKE '%' || $1::text || '%' OR action ILIKE '%' || $1::text || '%' OR detail ILIKE '%' || $1::text || '%')
          AND (NOT $2::boolean OR NOT ok)
        ORDER BY id DESC LIMIT 200`, [q, onlyFail]);
    res.json(rows);
  }));

  // ---------- akun owner pertama (dari .env) ----------
  async function bootstrapOwner() {
    const { rows: [c] } = await pool.query("SELECT COUNT(*)::int AS n FROM users");
    if (c.n > 0) return;
    const username = String(process.env.ADMIN_USERNAME || "").trim().toLowerCase();
    const { ADMIN_PASSWORD: password, ADMIN_PIN: pin } = process.env;
    if (!validUsername(username)) throw new Error("ADMIN_USERNAME di .env tidak valid (3-30 karakter huruf kecil/angka)");
    if (!validPassword(password)) throw new Error("ADMIN_PASSWORD di .env: " + PASS_MSG);
    if (!validPin(pin)) throw new Error("ADMIN_PIN di .env: " + PIN_MSG);
    await pool.query(
      "INSERT INTO users(username, full_name, role, password_hash, pin_hash) VALUES($1,'Owner','owner',$2,$3)",
      [username, await bcrypt.hash(password, 10), await bcrypt.hash(String(pin), 10)]);
    console.log("Akun owner pertama dibuat:", username);
  }

  return { auth, needSession, bootstrapOwner };
};
