# Syr — Shayari, Thoughts & Notes Journal

A zero-dependency full-stack writing journal featuring **two standalone `index.html` apps** — one for **public reading** and one for **remote admin & review operation** — backed by a single Node.js + SQLite server (`node:http` & `node:sqlite`).

## Project Structure (Two Separate `index.html` Files)

```text
Syr/
├── server.js            # Node.js API & static server (supports CORS + Bearer auth + LAN remote access)
├── src/db.js            # SQLite database schema & seed data (data/syr.db)
├── public/
│   ├── index.html       # 1. Public Reading Website
│   ├── css/             # tokens.css, public.css
│   └── js/              # config.js, common.js, public.js
└── admin/
    ├── index.html       # 2. Remote Admin & Review Operator Studio
    ├── css/             # tokens.css, admin.css
    └── js/              # config.js, common.js, admin.js
```

Both `public/` and `admin/` use relative `./` asset paths and hash routing (`#/post/<slug>`, `#/recommendations`), so you can:
1. Run everything together from `server.js`, **or**
2. Host `public/` and `admin/` separately on different domains, devices, GitHub Pages, Netlify, Vercel, or another computer and connect remotely to `server.js`.

## Quick Start

Requires **Node.js 22.5+** (tested on Node v24.19.0). No `npm install` needed.

```powershell
node server.js
```

By default `server.js` listens on `0.0.0.0:3000`, so it works both locally and from other devices on your Wi-Fi / LAN:
- **Public Reading Site:** `http://127.0.0.1:3000/`
- **Admin & Review Operator Studio:** `http://127.0.0.1:3000/admin/`
- **From a phone / another laptop on the same network:** `http://<your-computer-LAN-IP>:3000/` *(printed in terminal on startup)*

### Default Admin Login (first run)
- **Username:** `admin`
- Set your password in **Admin Studio → Settings → Admin Credentials** (or via `ADMIN_PASSWORD` env var before creating the database). For public `https://` hosting, use a strong password rather than a short PIN.

## Using `admin/index.html` or `public/index.html` Remotely

### Remote Admin (`admin/index.html`)
- Open `admin/index.html` from any host or device.
- On the Sign-In screen, expand **Remote Server Connection**, enter your running server URL (for example `http://192.168.1.10:3000` or `https://api.yourdomain.com`), click **Test**, and sign in.
- Remote admin uses **`Authorization: Bearer <token>`** authentication (stored per browser in `localStorage`) so it works smoothly across domains where cookies are blocked.
- You can also hardcode a default server URL in [admin/js/config.js](admin/js/config.js) (`window.SYR_API_BASE`).

### Remote Public (`public/index.html`)
- To host `public/` on a separate static host, set `window.SYR_API_BASE` in [public/js/config.js](public/js/config.js) to your server URL.
- Recommend & upvote toggles work cross-origin via a local voter ID header (`X-Syr-Voter`).

### Optional Server Environment Variables
- `PORT` (default `3000`)
- `HOST` (default `0.0.0.0` — set `127.0.0.1` for local-only)
- `ALLOWED_ORIGINS` (optional comma-separated allowlist for CORS in production, e.g. `https://journal.example.com,https://admin.example.com`)
- `ADMIN_USER` / `ADMIN_PASSWORD` (used on first database creation)

## Features

### Public Website (`public/index.html`)
- Read **Shayari**, **Thoughts**, and **Notes** with **title**, **category**, and **written date**.
- Centered poetic formatting for Shayari and RTL (`Noto Nastaliq Urdu`) support for Urdu entries.
- Filter by category, archive month, tags, search query, and sort order.
- Full-entry reader modal with shareable `#/post/<slug>` links, adjustable font size (`A−` / `A+`), copy link & copy text.
- **Recommend (heart)** button and **Public Reviews** (1–5 stars + comment, moderated by the operator).
- **Community Recommendations** board (`#/recommendations`) with upvotes and reader submissions.
- Light / dark reading theme following system preference with manual toggle.

### Admin & Review Operator Studio (`admin/index.html`)
- **Overview Dashboard:** counts and quick approve/reject controls for pending reviews & recommendations.
- **Writings Manager:** create, edit, delete, date, tag, feature, and publish/unpublish entries with a **live public preview**.
- **Review Operator Queue:** filter `Pending / Approved / Rejected / All`, approve/reject reviews, add public **Operator Replies**, or delete.
- **Recommendations Operator:** moderate reader suggestions, add public **Operator Notes**, feature picks, edit, or add curated recommendations directly.
- **Settings & Backup:** edit site title/author/tagline/about text, auto-approve switches, 3-state appearance selector (`System` / `Light` / `Dark`), credential changes, and JSON backup download.
