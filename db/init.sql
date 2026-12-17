CREATE TABLE menu_items (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price INT NOT NULL,
  active BOOLEAN DEFAULT true
);

-- Opsi tambahan (additional) per menu
CREATE TABLE addon_groups (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  multi BOOLEAN DEFAULT false,
  sort INT DEFAULT 0
);

CREATE TABLE addons (
  id SERIAL PRIMARY KEY,
  grp TEXT REFERENCES addon_groups(code),
  name TEXT NOT NULL,
  price INT DEFAULT 0,
  is_default BOOLEAN DEFAULT false,
  sort INT DEFAULT 0
);

CREATE TABLE vouchers (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('nominal','persen')),
  value INT NOT NULL,
  active BOOLEAN DEFAULT true
);

CREATE TABLE promos (
  id SERIAL PRIMARY KEY,
  tag TEXT NOT NULL DEFAULT 'INFO',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  icon TEXT DEFAULT '🎉',
  color TEXT DEFAULT 'green',
  sort INT DEFAULT 0,
  active BOOLEAN DEFAULT true
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  subtotal INT NOT NULL,
  discount INT DEFAULT 0,
  total INT NOT NULL,
  method TEXT NOT NULL,
  voucher_code TEXT,
  paid INT NOT NULL,
  change_amount INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE order_items (
  id SERIAL PRIMARY KEY,
  order_id INT REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id INT REFERENCES menu_items(id),
  name TEXT NOT NULL,
  base_price INT NOT NULL,
  unit_price INT NOT NULL,
  qty INT NOT NULL,
  options JSONB DEFAULT '[]'
);

INSERT INTO menu_items (name, price) VALUES
  ('Americano', 18000),
  ('Kopi Gula Aren', 22000),
  ('Espresso', 15000),
  ('Cappuccino', 24000),
  ('Caramel Macchiato', 28000),
  ('Aren Latte', 25000);

INSERT INTO addon_groups (code, label, multi, sort) VALUES
  ('size',    'Ukuran Cup',        false, 1),
  ('suhu',    'Hot / Ice',         false, 2),
  ('gula',    'Gula',              false, 3),
  ('topping', 'Topping Tambahan',  true,  4),
  ('kemasan', 'Kemasan',           false, 5);

INSERT INTO addons (grp, name, price, is_default, sort) VALUES
  ('size',    'Regular',                0,     true,  1),
  ('size',    'Upsize (Large)',         5000,  false, 2),
  ('suhu',    'Ice / Dingin',           0,     true,  1),
  ('suhu',    'Hot / Panas',            0,     false, 2),
  ('gula',    'Normal',                 0,     true,  1),
  ('gula',    'Less Sugar',             0,     false, 2),
  ('gula',    'Extra Gula',             3000,  false, 3),
  ('topping', 'Jelly',                  5000,  false, 1),
  ('topping', 'Boba',                   5000,  false, 2),
  ('topping', 'Cream Cheese',           10000, false, 3),
  ('kemasan', 'Dine In (cup saja)',     0,     true,  1),
  ('kemasan', 'Takeaway',               3000,  false, 2),
  ('kemasan', 'Takeaway + Tote Bag',    10000, false, 3);

INSERT INTO vouchers (code, kind, value) VALUES
  ('HEMAT5K',  'nominal', 5000),
  ('DISKON10', 'persen',  10);

INSERT INTO promos (tag, title, body, icon, color, sort) VALUES
  ('PROMO', 'Promo Pagi', 'Beli 2 cup, pakai voucher HEMAT5K potongan Rp 5.000.', '🌅', 'amber', 1),
  ('DISKON', 'Diskon 10% Semua Menu', 'Pakai kode DISKON10 untuk potongan 10% di semua menu.', '🏷️', 'coral', 2),
  ('MENU BARU', 'Aren Latte Sudah Tersedia', 'Manis legit gula aren dipadu espresso dan susu. Tawarkan ke setiap pelanggan!', '🧋', 'green', 3),
  ('BESOK', 'Besok: Pengiriman Susu & Beans', 'Stok susu dan beans datang pagi hari. Siapkan ruang di chiller dan catat di menu Stok.', '📦', 'blue', 4),
  ('INFO', 'Ingat Cek Kebersihan', 'Selesaikan checklist harian sebelum buka dan sebelum tutup.', '✨', 'purple', 5);

-- =====================  FASE 2: STOK  =====================
CREATE TABLE ingredients (
  id SERIAL PRIMARY KEY,
  code INT UNIQUE NOT NULL,                       -- "value" untuk kata kunci cepat
  name TEXT NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('ml','g','pcs')),  -- satuan dasar
  min_qty NUMERIC(14,3) DEFAULT 0                 -- batas "menipis"
);

-- Satu baris = satu batch barang masuk (dasar FIFO)
CREATE TABLE stock_batches (
  id SERIAL PRIMARY KEY,
  ingredient_id INT REFERENCES ingredients(id),
  qty_initial NUMERIC(14,3) NOT NULL,
  qty_remaining NUMERIC(14,3) NOT NULL,
  unit_cost NUMERIC(14,4) DEFAULT 0,              -- harga per satuan dasar
  exp_date DATE,
  received_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE stock_movements (
  id SERIAL PRIMARY KEY,
  ingredient_id INT REFERENCES ingredients(id),
  type TEXT NOT NULL CHECK (type IN ('masuk','keluar','opname')),
  qty NUMERIC(14,3) NOT NULL,                     -- + masuk, - keluar
  cost_value NUMERIC(16,2) DEFAULT 0,
  reason TEXT NOT NULL,                           -- Terjual, Expired, dll
  note TEXT,
  order_id INT REFERENCES orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE recipes (
  id SERIAL PRIMARY KEY,
  menu_item_id INT REFERENCES menu_items(id) ON DELETE CASCADE,
  ingredient_id INT REFERENCES ingredients(id),
  qty NUMERIC(14,3) NOT NULL,
  UNIQUE (menu_item_id, ingredient_id)
);

INSERT INTO ingredients (code, name, unit, min_qty) VALUES
  (10, 'Air Mineral',     'ml', 5000),
  (20, 'Susu Full Cream', 'ml', 3000),
  (30, 'Gula Aren Cair',  'ml', 1000),
  (35, 'Sirup Karamel',   'ml', 500),
  (50, 'Kopi Beans',      'g',  1000);

-- stok awal (harga per ml / gram)
INSERT INTO stock_batches (ingredient_id, qty_initial, qty_remaining, unit_cost, exp_date)
SELECT id, q, q, c, CURRENT_DATE + d FROM ingredients
JOIN (VALUES (10, 20000, 1.5,  365), (20, 20000, 16.5, 14), (30, 5000, 22, 90),
             (35, 2000, 38, 90),     (50, 5000,  45,  180)) AS v(code, q, c, d)
USING (code);

INSERT INTO stock_movements (ingredient_id, type, qty, cost_value, reason)
SELECT ingredient_id, 'masuk', qty_initial, qty_initial * unit_cost, 'Stok awal' FROM stock_batches;

-- resep per 1 porsi (ml / gram) - bisa diubah nanti lewat menu Admin
INSERT INTO recipes (menu_item_id, ingredient_id, qty)
SELECT m.id, i.id, v.qty FROM (VALUES
  ('Americano', 10, 200), ('Americano', 50, 50),
  ('Kopi Gula Aren', 20, 200), ('Kopi Gula Aren', 30, 30), ('Kopi Gula Aren', 50, 50),
  ('Espresso', 50, 50),
  ('Cappuccino', 20, 300), ('Cappuccino', 30, 10), ('Cappuccino', 50, 50), ('Cappuccino', 10, 30),
  ('Caramel Macchiato', 20, 200), ('Caramel Macchiato', 35, 30), ('Caramel Macchiato', 50, 50),
  ('Aren Latte', 20, 250), ('Aren Latte', 30, 30), ('Aren Latte', 50, 50)
) AS v(menu, code, qty)
JOIN menu_items m ON m.name = v.menu
JOIN ingredients i ON i.code = v.code;

-- =====================  FASE 3: FINANSIAL & OPERASIONAL  =====================
CREATE TABLE expenses (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('keluar','masuk')),
  category TEXT NOT NULL,
  amount INT NOT NULL,
  note TEXT,
  in_pnl BOOLEAN DEFAULT true,          -- false = tidak masuk laba rugi (mis. belanja bahan, sudah dihitung lewat HPP)
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE cash_closings (
  id SERIAL PRIMARY KEY,
  opening INT NOT NULL,
  cash_sales INT NOT NULL,
  kas_masuk INT NOT NULL,
  kas_keluar INT NOT NULL,
  system_cash INT NOT NULL,
  actual_cash INT NOT NULL,
  diff INT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE staff (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  active BOOLEAN DEFAULT true
);

CREATE TABLE schedule (
  id SERIAL PRIMARY KEY,
  day INT NOT NULL CHECK (day BETWEEN 0 AND 6),     -- 0 = Senin
  shift INT NOT NULL CHECK (shift IN (1,2)),
  staff_id INT REFERENCES staff(id) ON DELETE CASCADE,
  UNIQUE (day, shift, staff_id)
);

CREATE TABLE checklist_items (
  id SERIAL PRIMARY KEY,
  section TEXT NOT NULL CHECK (section IN ('Buka','Tutup')),
  label TEXT NOT NULL,
  sort INT DEFAULT 0,
  active BOOLEAN DEFAULT true
);

CREATE TABLE checklist_done (
  item_id INT REFERENCES checklist_items(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  done_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (item_id, day)
);

INSERT INTO staff (name) VALUES ('Andi'), ('Budi'), ('Citra'), ('Dewi'), ('Eko');

INSERT INTO schedule (day, shift, staff_id)
SELECT v.day, v.shift, s.id FROM (VALUES
  (0,1,'Andi'), (0,1,'Budi'), (0,2,'Citra'), (0,2,'Dewi'), (0,2,'Eko'),
  (1,1,'Citra'), (1,1,'Dewi'), (1,2,'Andi'), (1,2,'Budi'), (1,2,'Eko')
) AS v(day, shift, name) JOIN staff s ON s.name = v.name;

INSERT INTO checklist_items (section, label, sort) VALUES
  ('Buka', 'Lap meja, kursi, dan sapu/pel lantai', 1),
  ('Buka', 'Bersihkan mesin espresso (portafilter, group head, steam wand)', 2),
  ('Buka', 'Bersihkan grinder dan cek hasil gilingan', 3),
  ('Buka', 'Cuci tangan dan pakai apron bersih', 4),
  ('Buka', 'Cek stok susu, beans, dan sirup di menu Stok', 5),
  ('Buka', 'Cek tanggal expired semua bahan', 6),
  ('Buka', 'Isi galon air dan es batu', 7),
  ('Buka', 'Hitung modal awal di laci kasir', 8),
  ('Buka', 'Nyalakan lampu, AC, dan musik', 9),
  ('Tutup', 'Backflush mesin espresso dan bersihkan steam wand', 1),
  ('Tutup', 'Cuci semua pitcher, shaker, dan peralatan', 2),
  ('Tutup', 'Simpan susu dan bahan mudah rusak di chiller', 3),
  ('Tutup', 'Buang sampah dan bersihkan area bar', 4),
  ('Tutup', 'Tutup kas dan hitung uang di menu Finansial', 5),
  ('Tutup', 'Matikan mesin, lampu, AC, dan kunci pintu', 6);

-- =====================  FASE 4: LOGIN, RBAC, AUDIT  =====================
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL CHECK (username = lower(username)),
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','manajer','gudang','kasir')),
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  active BOOLEAN DEFAULT true,
  failed_attempts INT DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Token sesi TIDAK disimpan mentah, hanya hash SHA-256
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  last_seen TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  unlocked BOOLEAN DEFAULT true,
  pin_failed INT DEFAULT 0,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE audit_log (
  id SERIAL PRIMARY KEY,
  user_id INT,
  username TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  ok BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX audit_log_created ON audit_log (created_at DESC);
