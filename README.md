# rizQoffee

Sistem kasir (POS) kedai kopi berbasis web yang dijalankan sepenuhnya di Docker. Mencakup kasir, stok bahan dengan metode FIFO, laporan finansial, pengelolaan operasional, serta login berbasis role (RBAC), audit log, dan hardening container.

> Proyek tugas mata kuliah *Secure Containerized Application*.

## Fitur

| Modul | Isi |
|---|---|
| Dashboard | Sapaan dan jam, slide promo/info, checklist harian, jadwal jaga hari ini |
| POS Kasir | Cari menu, opsi tambahan (ukuran, topping, kemasan), bayar tunai/QRIS (demo)/voucher, struk |
| Stok | Barang masuk/keluar, stok opname, riwayat, resep per menu, nilai stok FIFO, stok berkurang otomatis saat terjual |
| Finansial & Operasional | Laba rugi, grafik penjualan, kas dan tutup kas, menu dan resep, jadwal barista, promo dan voucher |
| Admin | Kelola pengguna, audit log, matriks RBAC |

## Teknologi

Node.js 22 + Express 4, PostgreSQL 16, Nginx (unprivileged), HTML/CSS/JavaScript, Docker dan Docker Compose.

```
Browser -> Nginx :8080 (hanya 127.0.0.1) -> API Express :3000 -> PostgreSQL :5432
           [jaringan frontend]               [jaringan backend, internal]
```

## Cara menjalankan

Prasyarat: Docker Desktop (atau Docker Engine + Compose v2).

```bash
git clone https://github.com/rizqikegelapan/rizQoffee.git
cd rizQoffee
cp .env.example .env        # Windows PowerShell: copy .env.example .env
# edit .env: isi semua nilainya (password minimal 8 karakter, huruf + angka)
docker compose up -d --build
```

Buka **http://127.0.0.1:8080** lalu login dengan `ADMIN_USERNAME` dan `ADMIN_PASSWORD` yang kamu isi di `.env`. PIN awal diambil dari `ADMIN_PIN`. Pengguna lain (kasir, gudang, manajer) dibuat oleh owner di menu **Admin**.

Reset total (menghapus data): `docker compose down -v`.

## Hak akses (RBAC)

| Role | POS Kasir | Stok | Finansial & Operasional | Admin |
|---|:-:|:-:|:-:|:-:|
| owner | ✔ | ✔ | ✔ | ✔ |
| manajer | ✖ | ✔ | ✔ | ✖ |
| gudang | ✖ | ✔ | ✖ | ✖ |
| kasir | ✔ | ✖ | ✖ | ✖ |

Pemeriksaan role dilakukan di server pada setiap request (HTTP 403 jika ditolak), bukan hanya menyembunyikan menu di tampilan.

## Kontrol keamanan

**Aplikasi**
- Login username dan password (bcrypt), lalu PIN pribadi saat pindah menu dan setelah 60 detik tanpa aktivitas.
- Lockout: 5 kali password salah mengunci akun 5 menit. Rate limit login per IP. 5 kali PIN salah menghentikan sesi.
- Token sesi acak 256-bit, di database hanya disimpan hash SHA-256. Sesi kedaluwarsa karena idle atau batas waktu.
- Audit log untuk login, kegagalan, akses ditolak, dan perubahan data (password dan PIN tidak pernah dicatat).
- Harga pesanan dihitung di server, query berparameter, output di-escape, token lewat header Authorization (bukan cookie).
- Secret hanya dari file `.env` (tidak masuk repository).

**Container**
- Proses non-root: api (`node`), web (`nginx-unprivileged`), db (`postgres`).
- `read_only` (api dan web), `tmpfs` untuk `/tmp` dengan `noexec,nosuid`, `cap_drop: ALL`, `no-new-privileges`, batas memori/CPU/pids.
- Hanya web yang membuka port, dan hanya ke `127.0.0.1`. Database tidak punya port ke host. Jaringan `backend` bersifat internal.
- Dockerfile multi-stage untuk API, `HEALTHCHECK` untuk api dan web, `.dockerignore`.
- Least privilege database: aplikasi memakai user `kopi_app` (hanya SELECT/INSERT/UPDATE/DELETE, bukan superuser), dan `audit_log` bersifat append-only.
- Header HTTP: Content-Security-Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy.

## Pengujian

Panduan uji manual (login gagal, lockout, RBAC, token palsu, SQL injection, header, konfigurasi container, scan Trivy dan hadolint) ada di folder `docs/`. Tambahkan hasil dan screenshot-nya di `docs/screenshots/`.

## Screenshot

Taruh gambar di `docs/screenshots/` lalu tampilkan di sini, misalnya:

```markdown
![Halaman login](docs/screenshots/login.png)
![Docker ps](docs/screenshots/docker-ps.png)
![Akses ditolak](docs/screenshots/akses-ditolak.png)
```

## Struktur folder

```
rizQoffee/
├── docker-compose.yml
├── .env.example
├── api/        # Express API (server.js, auth.js, Dockerfile)
├── db/         # init.sql dan 02-app-user.sh (user database hak minimum)
└── web/        # Nginx + front-end (index.html, app.js, ...)
```

## Keterbatasan

- Belum memakai HTTPS (akses lokal saja; untuk publik gunakan reverse proxy dengan TLS).
- Pembayaran QRIS masih demo (QR contoh), belum terhubung ke payment gateway.
- `style-src 'unsafe-inline'` masih dipakai karena tampilan memakai atribut style inline.
- Image dipin ke tag versi, belum ke digest. Belum ada `package-lock.json`.
- Token sesi disimpan di memori browser, jadi muat ulang halaman berarti login ulang.
