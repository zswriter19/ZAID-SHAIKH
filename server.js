'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { db, hashPassword, verifyPassword, uniqueSlug } = require('./src/db');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_DIR = path.join(__dirname, 'admin');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const SESSION_COOKIE = 'syr_admin_session';
const VOTER_COOKIE = 'syr_voter';
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const VALID_CATEGORIES = new Set(['shayari', 'thought', 'note']);
const VALID_STATUSES = new Set(['published', 'draft']);
const VALID_MOD_STATUSES = new Set(['pending', 'approved', 'rejected']);
const VALID_REC_TYPES = new Set(['book', 'music', 'topic', 'movie', 'prompt', 'other']);
const VALID_DIRS = new Set(['ltr', 'rtl']);

// Clean up expired sessions periodically
function cleanupExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
}
cleanupExpiredSessions();
setInterval(cleanupExpiredSessions, 60 * 60 * 1000).unref();

// ---------------- CORS Support for Remote Public & Admin ----------------

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;

  // If ALLOWED_ORIGINS env var is configured, enforce it strictly
  if (ALLOWED_ORIGINS.length > 0) {
    if (!ALLOWED_ORIGINS.includes('*') && !ALLOWED_ORIGINS.includes(origin)) {
      return false;
    }
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Syr-Voter'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Access-Control-Max-Age', '86400');
  return true;
}

// ---------------- Cookies & Auth Helpers ----------------

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }
}

function extractRawVoterId(req) {
  // Support X-Syr-Voter header for standalone remote public/index.html
  const headerVal = req.headers['x-syr-voter'];
  if (typeof headerVal === 'string' && /^[a-f0-9]{32}$/.test(headerVal.trim())) {
    return headerVal.trim();
  }
  const cookies = parseCookies(req);
  const raw = cookies[VOTER_COOKIE];
  if (raw && /^[a-f0-9]{32}$/.test(raw)) return raw;
  return null;
}

function getOrCreateVoterKey(req, res) {
  let raw = extractRawVoterId(req);
  if (!raw) {
    raw = crypto.randomBytes(16).toString('hex');
    appendSetCookie(
      res,
      `${VOTER_COOKIE}=${raw}; Path=/; Max-Age=${60 * 60 * 24 * 365}; HttpOnly; SameSite=Lax`
    );
  }
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function getVoterKeyIfPresent(req) {
  const raw = extractRawVoterId(req);
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function extractSessionToken(req) {
  // 1. Prefer Authorization: Bearer <token> for remote admin clients
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const bearer = auth.slice(7).trim();
    if (/^[a-f0-9]{64}$/.test(bearer)) return bearer;
  }
  // 2. Fallback to HttpOnly cookie for same-origin /admin/
  const cookies = parseCookies(req);
  const cookieToken = cookies[SESSION_COOKIE];
  if (cookieToken && /^[a-f0-9]{64}$/.test(cookieToken)) return cookieToken;
  return null;
}

function getSession(req) {
  const token = extractSessionToken(req);
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.token, s.admin_id, s.expires_at, a.username
       FROM sessions s
       JOIN admin_users a ON a.id = s.admin_id
       WHERE s.token = ?`
    )
    .get(token);
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        const err = new Error('Request payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed);
        } else {
          const err = new Error('JSON body must be an object');
          err.statusCode = 400;
          reject(err);
        }
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function cleanText(val, maxLen) {
  return String(val ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanSingleLine(val, maxLen) {
  return String(val ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanTags(val) {
  const list = String(val ?? '')
    .split(',')
    .map((t) => cleanSingleLine(t, 28).toLowerCase())
    .filter(Boolean);
  return [...new Set(list)].slice(0, 8).join(',');
}

function validateDate(val) {
  const s = String(val ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return s;
}

function validateOptionalUrl(val) {
  const s = cleanSingleLine(val, 400);
  if (!s) return { ok: true, value: '' };
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Link must start with http:// or https://' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'Please enter a valid link URL (starting with https://)' };
  }
}

function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function autoExcerpt(content, fallbackMax = 140) {
  const lines = String(content || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const joined = lines.slice(0, 2).join(' ');
  if (joined.length <= fallbackMax) return joined;
  return `${joined.slice(0, fallbackMax - 1).trimEnd()}…`;
}

function formatWriting(row, extras = {}) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    category: row.category,
    content: row.content,
    excerpt: row.excerpt || autoExcerpt(row.content),
    mood: row.mood || '',
    tags: row.tags ? row.tags.split(',').filter(Boolean) : [],
    script_dir: row.script_dir || 'ltr',
    language: row.language || '',
    written_date: row.written_date,
    status: row.status,
    is_featured: Boolean(row.is_featured),
    recommend_count: row.recommend_count || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    approved_reviews: row.approved_reviews ?? 0,
    pending_reviews: row.pending_reviews ?? 0,
    avg_rating: row.avg_rating != null ? Number(Number(row.avg_rating).toFixed(1)) : null,
    ...extras,
  };
}

function formatRecommendation(row, extras = {}) {
  return {
    id: row.id,
    title: row.title,
    rec_type: row.rec_type,
    description: row.description,
    link_url: row.link_url || '',
    suggested_by: row.suggested_by,
    status: row.status,
    operator_note: row.operator_note || '',
    is_featured: Boolean(row.is_featured),
    upvotes: row.upvotes || 0,
    created_at: row.created_at,
    moderated_at: row.moderated_at,
    ...extras,
  };
}

function getVoterReactions(voterKey, targetType) {
  if (!voterKey) return new Set();
  const rows = db
    .prepare('SELECT target_id FROM reaction_log WHERE target_type = ? AND voter_key = ?')
    .all(targetType, voterKey);
  return new Set(rows.map((r) => r.target_id));
}

function requireAdmin(req, res) {
  const session = getSession(req);
  if (!session) {
    sendError(res, 401, 'Admin authentication required');
    return null;
  }
  return session;
}

function serveStaticFile(res, baseDir, relPath) {
  const resolved = path.resolve(baseDir, relPath);
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

// Simple in-memory login throttle per IP
const loginAttempts = new Map();
function isLoginRateLimited(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginAttempts.delete(ip);
    return false;
  }
  return entry.count >= 10;
}
function recordFailedLogin(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';

  // ---------------- Public Endpoints ----------------

  if (pathname === '/api/health' && method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'syr-writing-journal' });
    return;
  }

  if (pathname === '/api/meta' && method === 'GET') {
    const settings = getAllSettings();
    const categoryRows = db
      .prepare(
        `SELECT category, COUNT(*) AS count
         FROM writings
         WHERE status = 'published'
         GROUP BY category`
      )
      .all();
    const counts = { all: 0, shayari: 0, thought: 0, note: 0 };
    for (const r of categoryRows) {
      counts[r.category] = r.count;
      counts.all += r.count;
    }
    const recCount = db
      .prepare("SELECT COUNT(*) AS count FROM recommendations WHERE status = 'approved'")
      .get().count;
    const totalRecommends = db
      .prepare("SELECT COALESCE(SUM(recommend_count), 0) AS total FROM writings WHERE status = 'published'")
      .get().total;
    const reviewCount = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM reviews r
         JOIN writings w ON w.id = r.writing_id
         WHERE r.status = 'approved' AND w.status = 'published'`
      )
      .get().count;

    sendJson(res, 200, {
      site: {
        site_title: settings.site_title || 'Syr',
        site_tagline: settings.site_tagline || '',
        author_name: settings.author_name || '',
        about_text: settings.about_text || '',
        auto_approve_reviews: settings.auto_approve_reviews === 'true',
        auto_approve_recommendations: settings.auto_approve_recommendations === 'true',
      },
      stats: {
        writings: counts,
        approved_recommendations: recCount,
        approved_reviews: reviewCount,
        total_recommends: totalRecommends,
      },
    });
    return;
  }

  if (pathname === '/api/writings' && method === 'GET') {
    const category = (urlObj.searchParams.get('category') || 'all').toLowerCase();
    const q = cleanSingleLine(urlObj.searchParams.get('q') || '', 120);
    const month = (urlObj.searchParams.get('month') || '').trim();
    const tag = cleanSingleLine(urlObj.searchParams.get('tag') || '', 30).toLowerCase();
    const sort = (urlObj.searchParams.get('sort') || 'newest').toLowerCase();
    const featuredOnly = urlObj.searchParams.get('featured') === '1';

    const where = ["w.status = 'published'"];
    const params = [];

    if (category !== 'all' && VALID_CATEGORIES.has(category)) {
      where.push('w.category = ?');
      params.push(category);
    }
    if (q) {
      const like = `%${q}%`;
      where.push('(w.title LIKE ? OR w.content LIKE ? OR w.excerpt LIKE ? OR w.tags LIKE ? OR w.mood LIKE ? OR w.written_date LIKE ?)');
      params.push(like, like, like, like, like, like);
    }
    if (/^\d{4}-\d{2}$/.test(month)) {
      where.push('substr(w.written_date, 1, 7) = ?');
      params.push(month);
    }
    if (tag) {
      where.push("(',' || lower(w.tags) || ',') LIKE ?");
      params.push(`%,${tag},%`);
    }
    if (featuredOnly) {
      where.push('w.is_featured = 1');
    }

    let orderBy = 'w.is_featured DESC, w.written_date DESC, w.id DESC';
    if (sort === 'oldest') orderBy = 'w.written_date ASC, w.id ASC';
    else if (sort === 'recommended') orderBy = 'w.recommend_count DESC, w.written_date DESC, w.id DESC';
    else if (sort === 'latest') orderBy = 'w.written_date DESC, w.id DESC';

    const rows = db
      .prepare(
        `SELECT w.*,
                (SELECT COUNT(*) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'approved') AS approved_reviews,
                (SELECT AVG(r.rating) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'approved' AND r.rating IS NOT NULL) AS avg_rating
         FROM writings w
         WHERE ${where.join(' AND ')}
         ORDER BY ${orderBy}`
      )
      .all(...params);

    const voterKey = getVoterKeyIfPresent(req);
    const likedIds = getVoterReactions(voterKey, 'writing');

    const months = db
      .prepare(
        `SELECT substr(written_date, 1, 7) AS month, COUNT(*) AS count
         FROM writings
         WHERE status = 'published'
         GROUP BY month
         ORDER BY month DESC`
      )
      .all();

    const tagRows = db
      .prepare("SELECT tags FROM writings WHERE status = 'published' AND tags != ''")
      .all();
    const tagCounts = new Map();
    for (const r of tagRows) {
      for (const t of r.tags.split(',')) {
        const clean = t.trim().toLowerCase();
        if (clean) tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
      }
    }
    const tags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 16)
      .map(([name, count]) => ({ name, count }));

    sendJson(res, 200, {
      items: rows.map((row) =>
        formatWriting(row, { viewer_recommended: likedIds.has(row.id) })
      ),
      months,
      tags,
    });
    return;
  }

  const writingMatch = pathname.match(/^\/api\/writings\/([^/]+)$/);
  if (writingMatch && method === 'GET') {
    const key = decodeURIComponent(writingMatch[1]);
    const isPreview = urlObj.searchParams.get('preview') === '1';
    const isAdmin = isPreview && Boolean(getSession(req));

    let row;
    if (/^\d+$/.test(key)) {
      row = isAdmin
        ? db.prepare('SELECT * FROM writings WHERE id = ?').get(Number(key))
        : db.prepare("SELECT * FROM writings WHERE id = ? AND status = 'published'").get(Number(key));
    } else {
      row = isAdmin
        ? db.prepare('SELECT * FROM writings WHERE slug = ?').get(key)
        : db.prepare("SELECT * FROM writings WHERE slug = ? AND status = 'published'").get(key);
    }

    if (!row) {
      sendError(res, 404, 'Writing not found');
      return;
    }

    const reviews = db
      .prepare(
        `SELECT id, author_name, rating, comment, operator_reply, created_at
         FROM reviews
         WHERE writing_id = ? AND status = 'approved'
         ORDER BY created_at DESC, id DESC`
      )
      .all(row.id);

    const ratings = reviews.map((r) => r.rating).filter((x) => x != null);
    const avg = ratings.length
      ? Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1))
      : null;

    const voterKey = getVoterKeyIfPresent(req);
    const likedIds = getVoterReactions(voterKey, 'writing');

    sendJson(res, 200, {
      writing: formatWriting(row, {
        approved_reviews: reviews.length,
        avg_rating: avg,
        viewer_recommended: likedIds.has(row.id),
      }),
      reviews,
    });
    return;
  }

  const recommendWritingMatch = pathname.match(/^\/api\/writings\/(\d+)\/recommend$/);
  if (recommendWritingMatch && method === 'POST') {
    const id = Number(recommendWritingMatch[1]);
    const row = db
      .prepare("SELECT id, recommend_count FROM writings WHERE id = ? AND status = 'published'")
      .get(id);
    if (!row) {
      sendError(res, 404, 'Writing not found');
      return;
    }
    const voterKey = getOrCreateVoterKey(req, res);
    const existing = db
      .prepare("SELECT id FROM reaction_log WHERE target_type = 'writing' AND target_id = ? AND voter_key = ?")
      .get(id, voterKey);

    let recommended;
    if (existing) {
      db.prepare('DELETE FROM reaction_log WHERE id = ?').run(existing.id);
      db.prepare('UPDATE writings SET recommend_count = MAX(0, recommend_count - 1) WHERE id = ?').run(id);
      recommended = false;
    } else {
      db.prepare(
        "INSERT INTO reaction_log (target_type, target_id, voter_key, created_at) VALUES ('writing', ?, ?, ?)"
      ).run(id, voterKey, new Date().toISOString());
      db.prepare('UPDATE writings SET recommend_count = recommend_count + 1 WHERE id = ?').run(id);
      recommended = true;
    }

    const updated = db.prepare('SELECT recommend_count FROM writings WHERE id = ?').get(id);
    sendJson(res, 200, {
      id,
      recommended,
      recommend_count: updated.recommend_count,
    });
    return;
  }

  const reviewPostMatch = pathname.match(/^\/api\/writings\/(\d+)\/reviews$/);
  if (reviewPostMatch && method === 'POST') {
    const writingId = Number(reviewPostMatch[1]);
    const exists = db
      .prepare("SELECT id FROM writings WHERE id = ? AND status = 'published'")
      .get(writingId);
    if (!exists) {
      sendError(res, 404, 'Writing not found');
      return;
    }

    const body = await readJsonBody(req);
    const authorName = cleanSingleLine(body.author_name, 60);
    const comment = cleanText(body.comment, 1200);
    let rating = null;
    if (body.rating !== null && body.rating !== undefined && body.rating !== '') {
      const parsed = Number(body.rating);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
        sendError(res, 400, 'Rating must be between 1 and 5');
        return;
      }
      rating = parsed;
    }

    if (!authorName || authorName.length < 2) {
      sendError(res, 400, 'Please enter your name (at least 2 characters).');
      return;
    }
    if (!comment || comment.length < 5) {
      sendError(res, 400, 'Please write a thoughtful review (at least 5 characters).');
      return;
    }

    const settings = getAllSettings();
    const autoApprove = settings.auto_approve_reviews === 'true';
    const status = autoApprove ? 'approved' : 'pending';
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO reviews (writing_id, author_name, rating, comment, status, operator_reply, created_at, moderated_at)
         VALUES (?, ?, ?, ?, ?, '', ?, ?)`
      )
      .run(writingId, authorName, rating, comment, status, now, autoApprove ? now : null);

    sendJson(res, 201, {
      id: Number(info.lastInsertRowid),
      status,
      message: autoApprove
        ? 'Thank you! Your review is now live.'
        : 'Thank you! Your review has been sent to the review operator for approval.',
    });
    return;
  }

  if (pathname === '/api/recommendations' && method === 'GET') {
    const type = (urlObj.searchParams.get('type') || 'all').toLowerCase();
    const q = cleanSingleLine(urlObj.searchParams.get('q') || '', 120);
    const sort = (urlObj.searchParams.get('sort') || 'featured').toLowerCase();

    const where = ["status = 'approved'"];
    const params = [];

    if (type !== 'all' && VALID_REC_TYPES.has(type)) {
      where.push('rec_type = ?');
      params.push(type);
    }
    if (q) {
      const like = `%${q}%`;
      where.push('(title LIKE ? OR description LIKE ? OR suggested_by LIKE ? OR operator_note LIKE ?)');
      params.push(like, like, like, like);
    }

    let orderBy = 'is_featured DESC, upvotes DESC, created_at DESC';
    if (sort === 'newest') orderBy = 'created_at DESC, id DESC';
    else if (sort === 'top') orderBy = 'upvotes DESC, created_at DESC';

    const rows = db
      .prepare(`SELECT * FROM recommendations WHERE ${where.join(' AND ')} ORDER BY ${orderBy}`)
      .all(...params);

    const voterKey = getVoterKeyIfPresent(req);
    const upvotedIds = getVoterReactions(voterKey, 'recommendation');

    sendJson(res, 200, {
      items: rows.map((r) => formatRecommendation(r, { viewer_upvoted: upvotedIds.has(r.id) })),
    });
    return;
  }

  if (pathname === '/api/recommendations' && method === 'POST') {
    const body = await readJsonBody(req);
    const title = cleanSingleLine(body.title, 120);
    const recType = String(body.rec_type || 'topic').toLowerCase();
    const description = cleanText(body.description, 800);
    const suggestedBy = cleanSingleLine(body.suggested_by, 60);
    const urlCheck = validateOptionalUrl(body.link_url);

    if (!title || title.length < 2) {
      sendError(res, 400, 'Please provide a title for your recommendation.');
      return;
    }
    if (!VALID_REC_TYPES.has(recType)) {
      sendError(res, 400, 'Invalid recommendation type.');
      return;
    }
    if (!description || description.length < 8) {
      sendError(res, 400, 'Please share a short note about why you recommend this.');
      return;
    }
    if (!suggestedBy || suggestedBy.length < 2) {
      sendError(res, 400, 'Please enter your name.');
      return;
    }
    if (!urlCheck.ok) {
      sendError(res, 400, urlCheck.error);
      return;
    }

    const settings = getAllSettings();
    const autoApprove = settings.auto_approve_recommendations === 'true';
    const status = autoApprove ? 'approved' : 'pending';
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO recommendations (
          title, rec_type, description, link_url, suggested_by, status, operator_note, is_featured, upvotes, created_at, moderated_at
        ) VALUES (?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?)`
      )
      .run(title, recType, description, urlCheck.value, suggestedBy, status, now, autoApprove ? now : null);

    sendJson(res, 201, {
      id: Number(info.lastInsertRowid),
      status,
      message: autoApprove
        ? 'Thank you! Your recommendation is now published.'
        : 'Thank you! Your recommendation was sent to the review operator.',
    });
    return;
  }

  const recUpvoteMatch = pathname.match(/^\/api\/recommendations\/(\d+)\/upvote$/);
  if (recUpvoteMatch && method === 'POST') {
    const id = Number(recUpvoteMatch[1]);
    const row = db
      .prepare("SELECT id, upvotes FROM recommendations WHERE id = ? AND status = 'approved'")
      .get(id);
    if (!row) {
      sendError(res, 404, 'Recommendation not found');
      return;
    }

    const voterKey = getOrCreateVoterKey(req, res);
    const existing = db
      .prepare("SELECT id FROM reaction_log WHERE target_type = 'recommendation' AND target_id = ? AND voter_key = ?")
      .get(id, voterKey);

    let upvoted;
    if (existing) {
      db.prepare('DELETE FROM reaction_log WHERE id = ?').run(existing.id);
      db.prepare('UPDATE recommendations SET upvotes = MAX(0, upvotes - 1) WHERE id = ?').run(id);
      upvoted = false;
    } else {
      db.prepare(
        "INSERT INTO reaction_log (target_type, target_id, voter_key, created_at) VALUES ('recommendation', ?, ?, ?)"
      ).run(id, voterKey, new Date().toISOString());
      db.prepare('UPDATE recommendations SET upvotes = upvotes + 1 WHERE id = ?').run(id);
      upvoted = true;
    }

    const updated = db.prepare('SELECT upvotes FROM recommendations WHERE id = ?').get(id);
    sendJson(res, 200, { id, upvoted, upvotes: updated.upvotes });
    return;
  }

  // ---------------- Admin Auth ----------------

  if (pathname === '/api/admin/session' && method === 'GET') {
    const session = getSession(req);
    if (!session) {
      sendJson(res, 200, { authenticated: false });
      return;
    }
    sendJson(res, 200, { authenticated: true, username: session.username });
    return;
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const ip = req.socket.remoteAddress || 'local';
    if (isLoginRateLimited(ip)) {
      sendError(res, 429, 'Too many sign-in attempts. Please wait a few minutes and try again.');
      return;
    }

    const body = await readJsonBody(req);
    const username = cleanSingleLine(body.username, 60);
    const password = String(body.password || '');

    const admin = db.prepare('SELECT * FROM admin_users WHERE username = ?').get(username);
    if (!admin || !verifyPassword(password, admin.password_hash)) {
      recordFailedLogin(ip);
      sendError(res, 401, 'Invalid username or password.');
      return;
    }

    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    db.prepare('INSERT INTO sessions (token, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      admin.id,
      now.toISOString(),
      expires.toISOString()
    );

    // Set cookie for same-origin use AND return token for remote Bearer-auth use
    appendSetCookie(
      res,
      `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${7 * 24 * 60 * 60}; HttpOnly; SameSite=Lax`
    );

    sendJson(res, 200, {
      authenticated: true,
      username: admin.username,
      token,
      expires_at: expires.toISOString(),
    });
    return;
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const token = extractSessionToken(req);
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    }
    appendSetCookie(res, `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
    sendJson(res, 200, { ok: true });
    return;
  }

  // ---------------- Protected Admin Routes ----------------

  if (pathname.startsWith('/api/admin/')) {
    const session = requireAdmin(req, res);
    if (!session) return;

    if (pathname === '/api/admin/overview' && method === 'GET') {
      const writingStats = db
        .prepare(
          `SELECT status, category, COUNT(*) AS count, COALESCE(SUM(recommend_count), 0) AS recommends
           FROM writings
           GROUP BY status, category`
        )
        .all();

      const summary = {
        published: 0,
        draft: 0,
        shayari: 0,
        thought: 0,
        note: 0,
        total_recommends: 0,
      };
      for (const r of writingStats) {
        summary[r.status] += r.count;
        summary[r.category] += r.count;
        summary.total_recommends += r.recommends;
      }

      const reviewStats = db
        .prepare('SELECT status, COUNT(*) AS count FROM reviews GROUP BY status')
        .all();
      const reviews = { pending: 0, approved: 0, rejected: 0 };
      for (const r of reviewStats) reviews[r.status] = r.count;

      const recStats = db
        .prepare('SELECT status, COUNT(*) AS count, COALESCE(SUM(upvotes), 0) AS upvotes FROM recommendations GROUP BY status')
        .all();
      const recommendations = { pending: 0, approved: 0, rejected: 0, total_upvotes: 0 };
      for (const r of recStats) {
        recommendations[r.status] = r.count;
        recommendations.total_upvotes += r.upvotes;
      }

      const pendingReviews = db
        .prepare(
          `SELECT r.*, w.title AS writing_title, w.slug AS writing_slug
           FROM reviews r
           JOIN writings w ON w.id = r.writing_id
           WHERE r.status = 'pending'
           ORDER BY r.created_at DESC
           LIMIT 5`
        )
        .all();

      const pendingRecs = db
        .prepare(
          `SELECT * FROM recommendations WHERE status = 'pending' ORDER BY created_at DESC LIMIT 5`
        )
        .all();

      sendJson(res, 200, {
        writings: summary,
        reviews,
        recommendations,
        recent_pending_reviews: pendingReviews,
        recent_pending_recommendations: pendingRecs.map((r) => formatRecommendation(r)),
      });
      return;
    }

    if (pathname === '/api/admin/writings' && method === 'GET') {
      const category = (urlObj.searchParams.get('category') || 'all').toLowerCase();
      const status = (urlObj.searchParams.get('status') || 'all').toLowerCase();
      const q = cleanSingleLine(urlObj.searchParams.get('q') || '', 120);

      const where = [];
      const params = [];

      if (category !== 'all' && VALID_CATEGORIES.has(category)) {
        where.push('w.category = ?');
        params.push(category);
      }
      if (status !== 'all' && VALID_STATUSES.has(status)) {
        where.push('w.status = ?');
        params.push(status);
      }
      if (q) {
        const like = `%${q}%`;
        where.push('(w.title LIKE ? OR w.content LIKE ? OR w.tags LIKE ? OR w.written_date LIKE ?)');
        params.push(like, like, like, like);
      }

      const sql = `
        SELECT w.*,
               (SELECT COUNT(*) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'approved') AS approved_reviews,
               (SELECT COUNT(*) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'pending') AS pending_reviews,
               (SELECT AVG(r.rating) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'approved' AND r.rating IS NOT NULL) AS avg_rating
        FROM writings w
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY w.written_date DESC, w.id DESC
      `;
      const rows = db.prepare(sql).all(...params);
      sendJson(res, 200, { items: rows.map((r) => formatWriting(r)) });
      return;
    }

    if (pathname === '/api/admin/writings' && method === 'POST') {
      const body = await readJsonBody(req);
      const title = cleanSingleLine(body.title, 160);
      const category = String(body.category || 'shayari').toLowerCase();
      const content = cleanText(body.content, 20000);
      const excerpt = cleanSingleLine(body.excerpt || '', 240);
      const mood = cleanSingleLine(body.mood || '', 40);
      const tags = cleanTags(body.tags || '');
      const scriptDir = VALID_DIRS.has(body.script_dir) ? body.script_dir : 'ltr';
      const language = cleanSingleLine(body.language || 'English / Hinglish', 40);
      const writtenDate = body.written_date ? validateDate(body.written_date) : todayIsoDate();
      const status = VALID_STATUSES.has(body.status) ? body.status : 'published';
      const isFeatured = body.is_featured ? 1 : 0;

      if (!title) {
        sendError(res, 400, 'Title is required.');
        return;
      }
      if (!VALID_CATEGORIES.has(category)) {
        sendError(res, 400, 'Category must be shayari, thought, or note.');
        return;
      }
      if (!content) {
        sendError(res, 400, 'Content cannot be empty.');
        return;
      }
      if (!writtenDate) {
        sendError(res, 400, 'Please choose a valid date (YYYY-MM-DD).');
        return;
      }

      const now = new Date().toISOString();
      const slug = uniqueSlug(title);
      const info = db
        .prepare(
          `INSERT INTO writings (
            slug, title, category, content, excerpt, mood, tags, script_dir, language,
            written_date, status, is_featured, recommend_count, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          slug,
          title,
          category,
          content,
          excerpt,
          mood,
          tags,
          scriptDir,
          language,
          writtenDate,
          status,
          isFeatured,
          now,
          now
        );

      const created = db.prepare('SELECT * FROM writings WHERE id = ?').get(Number(info.lastInsertRowid));
      sendJson(res, 201, { item: formatWriting(created) });
      return;
    }

    const adminWritingMatch = pathname.match(/^\/api\/admin\/writings\/(\d+)$/);
    if (adminWritingMatch) {
      const id = Number(adminWritingMatch[1]);
      const existing = db.prepare('SELECT * FROM writings WHERE id = ?').get(id);
      if (!existing) {
        sendError(res, 404, 'Writing not found');
        return;
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const title = body.title !== undefined ? cleanSingleLine(body.title, 160) : existing.title;
        const category = body.category !== undefined ? String(body.category).toLowerCase() : existing.category;
        const content = body.content !== undefined ? cleanText(body.content, 20000) : existing.content;
        const excerpt = body.excerpt !== undefined ? cleanSingleLine(body.excerpt, 240) : existing.excerpt;
        const mood = body.mood !== undefined ? cleanSingleLine(body.mood, 40) : existing.mood;
        const tags = body.tags !== undefined ? cleanTags(body.tags) : existing.tags;
        const scriptDir =
          body.script_dir !== undefined
            ? VALID_DIRS.has(body.script_dir)
              ? body.script_dir
              : 'ltr'
            : existing.script_dir;
        const language = body.language !== undefined ? cleanSingleLine(body.language, 40) : existing.language;
        const writtenDate =
          body.written_date !== undefined ? validateDate(body.written_date) : existing.written_date;
        const status =
          body.status !== undefined && VALID_STATUSES.has(body.status) ? body.status : existing.status;
        const isFeatured =
          body.is_featured !== undefined ? (body.is_featured ? 1 : 0) : existing.is_featured;

        if (!title) {
          sendError(res, 400, 'Title is required.');
          return;
        }
        if (!VALID_CATEGORIES.has(category)) {
          sendError(res, 400, 'Invalid category.');
          return;
        }
        if (!content) {
          sendError(res, 400, 'Content cannot be empty.');
          return;
        }
        if (!writtenDate) {
          sendError(res, 400, 'Please enter a valid date.');
          return;
        }

        const slug = title !== existing.title ? uniqueSlug(title, id) : existing.slug;
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE writings
           SET slug = ?, title = ?, category = ?, content = ?, excerpt = ?, mood = ?, tags = ?,
               script_dir = ?, language = ?, written_date = ?, status = ?, is_featured = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          slug,
          title,
          category,
          content,
          excerpt,
          mood,
          tags,
          scriptDir,
          language,
          writtenDate,
          status,
          isFeatured,
          now,
          id
        );

        const updated = db
          .prepare(
            `SELECT w.*,
                    (SELECT COUNT(*) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'approved') AS approved_reviews,
                    (SELECT COUNT(*) FROM reviews r WHERE r.writing_id = w.id AND r.status = 'pending') AS pending_reviews
             FROM writings w WHERE w.id = ?`
          )
          .get(id);
        sendJson(res, 200, { item: formatWriting(updated) });
        return;
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM reaction_log WHERE target_type = ? AND target_id = ?').run('writing', id);
        db.prepare('DELETE FROM writings WHERE id = ?').run(id);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    if (pathname === '/api/admin/reviews' && method === 'GET') {
      const status = (urlObj.searchParams.get('status') || 'all').toLowerCase();
      const q = cleanSingleLine(urlObj.searchParams.get('q') || '', 120);

      const where = [];
      const params = [];

      if (status !== 'all' && VALID_MOD_STATUSES.has(status)) {
        where.push('r.status = ?');
        params.push(status);
      }
      if (q) {
        const like = `%${q}%`;
        where.push('(r.author_name LIKE ? OR r.comment LIKE ? OR w.title LIKE ?)');
        params.push(like, like, like);
      }

      const rows = db
        .prepare(
          `SELECT r.*, w.title AS writing_title, w.slug AS writing_slug, w.category AS writing_category
           FROM reviews r
           JOIN writings w ON w.id = r.writing_id
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
           ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, r.created_at DESC`
        )
        .all(...params);

      sendJson(res, 200, { items: rows });
      return;
    }

    const adminReviewMatch = pathname.match(/^\/api\/admin\/reviews\/(\d+)$/);
    if (adminReviewMatch) {
      const id = Number(adminReviewMatch[1]);
      const existing = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
      if (!existing) {
        sendError(res, 404, 'Review not found');
        return;
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const status =
          body.status !== undefined && VALID_MOD_STATUSES.has(body.status) ? body.status : existing.status;
        const reply =
          body.operator_reply !== undefined
            ? cleanText(body.operator_reply, 800)
            : existing.operator_reply;
        const moderatedAt = status !== 'pending' ? new Date().toISOString() : existing.moderated_at;

        db.prepare('UPDATE reviews SET status = ?, operator_reply = ?, moderated_at = ? WHERE id = ?').run(
          status,
          reply,
          moderatedAt,
          id
        );

        const updated = db
          .prepare(
            `SELECT r.*, w.title AS writing_title, w.slug AS writing_slug, w.category AS writing_category
             FROM reviews r JOIN writings w ON w.id = r.writing_id WHERE r.id = ?`
          )
          .get(id);
        sendJson(res, 200, { item: updated });
        return;
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    if (pathname === '/api/admin/recommendations' && method === 'GET') {
      const status = (urlObj.searchParams.get('status') || 'all').toLowerCase();
      const type = (urlObj.searchParams.get('type') || 'all').toLowerCase();
      const q = cleanSingleLine(urlObj.searchParams.get('q') || '', 120);

      const where = [];
      const params = [];

      if (status !== 'all' && VALID_MOD_STATUSES.has(status)) {
        where.push('status = ?');
        params.push(status);
      }
      if (type !== 'all' && VALID_REC_TYPES.has(type)) {
        where.push('rec_type = ?');
        params.push(type);
      }
      if (q) {
        const like = `%${q}%`;
        where.push('(title LIKE ? OR description LIKE ? OR suggested_by LIKE ?)');
        params.push(like, like, like);
      }

      const rows = db
        .prepare(
          `SELECT * FROM recommendations
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
           ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at DESC`
        )
        .all(...params);

      sendJson(res, 200, { items: rows.map((r) => formatRecommendation(r)) });
      return;
    }

    if (pathname === '/api/admin/recommendations' && method === 'POST') {
      const body = await readJsonBody(req);
      const title = cleanSingleLine(body.title, 120);
      const recType = String(body.rec_type || 'book').toLowerCase();
      const description = cleanText(body.description, 800);
      const suggestedBy = cleanSingleLine(body.suggested_by || 'Curator', 60);
      const operatorNote = cleanText(body.operator_note || '', 500);
      const isFeatured = body.is_featured ? 1 : 0;
      const urlCheck = validateOptionalUrl(body.link_url);

      if (!title || !description || !VALID_REC_TYPES.has(recType)) {
        sendError(res, 400, 'Please fill in title, category, and description.');
        return;
      }
      if (!urlCheck.ok) {
        sendError(res, 400, urlCheck.error);
        return;
      }

      const now = new Date().toISOString();
      const info = db
        .prepare(
          `INSERT INTO recommendations (
            title, rec_type, description, link_url, suggested_by, status, operator_note, is_featured, upvotes, created_at, moderated_at
          ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, 0, ?, ?)`
        )
        .run(title, recType, description, urlCheck.value, suggestedBy, operatorNote, isFeatured, now, now);

      const created = db
        .prepare('SELECT * FROM recommendations WHERE id = ?')
        .get(Number(info.lastInsertRowid));
      sendJson(res, 201, { item: formatRecommendation(created) });
      return;
    }

    const adminRecMatch = pathname.match(/^\/api\/admin\/recommendations\/(\d+)$/);
    if (adminRecMatch) {
      const id = Number(adminRecMatch[1]);
      const existing = db.prepare('SELECT * FROM recommendations WHERE id = ?').get(id);
      if (!existing) {
        sendError(res, 404, 'Recommendation not found');
        return;
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const title = body.title !== undefined ? cleanSingleLine(body.title, 120) : existing.title;
        const recType =
          body.rec_type !== undefined && VALID_REC_TYPES.has(body.rec_type)
            ? body.rec_type
            : existing.rec_type;
        const description =
          body.description !== undefined ? cleanText(body.description, 800) : existing.description;
        const suggestedBy =
          body.suggested_by !== undefined
            ? cleanSingleLine(body.suggested_by, 60)
            : existing.suggested_by;
        const urlCheck =
          body.link_url !== undefined
            ? validateOptionalUrl(body.link_url)
            : { ok: true, value: existing.link_url };
        if (!urlCheck.ok) {
          sendError(res, 400, urlCheck.error);
          return;
        }
        const status =
          body.status !== undefined && VALID_MOD_STATUSES.has(body.status) ? body.status : existing.status;
        const operatorNote =
          body.operator_note !== undefined ? cleanText(body.operator_note, 500) : existing.operator_note;
        const isFeatured =
          body.is_featured !== undefined ? (body.is_featured ? 1 : 0) : existing.is_featured;
        const moderatedAt = status !== 'pending' ? new Date().toISOString() : existing.moderated_at;

        db.prepare(
          `UPDATE recommendations
           SET title = ?, rec_type = ?, description = ?, link_url = ?, suggested_by = ?,
               status = ?, operator_note = ?, is_featured = ?, moderated_at = ?
           WHERE id = ?`
        ).run(title, recType, description, urlCheck.value, suggestedBy, status, operatorNote, isFeatured, moderatedAt, id);

        const updated = db.prepare('SELECT * FROM recommendations WHERE id = ?').get(id);
        sendJson(res, 200, { item: formatRecommendation(updated) });
        return;
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM reaction_log WHERE target_type = ? AND target_id = ?').run('recommendation', id);
        db.prepare('DELETE FROM recommendations WHERE id = ?').run(id);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    if (pathname === '/api/admin/settings' && method === 'GET') {
      const settings = getAllSettings();
      sendJson(res, 200, {
        username: session.username,
        settings: {
          site_title: settings.site_title || 'Syr',
          site_tagline: settings.site_tagline || '',
          author_name: settings.author_name || '',
          about_text: settings.about_text || '',
          auto_approve_reviews: settings.auto_approve_reviews === 'true',
          auto_approve_recommendations: settings.auto_approve_recommendations === 'true',
        },
      });
      return;
    }

    if (pathname === '/api/admin/settings' && method === 'PUT') {
      const body = await readJsonBody(req);
      const updates = {
        site_title: cleanSingleLine(body.site_title || 'Syr', 60) || 'Syr',
        site_tagline: cleanSingleLine(body.site_tagline || '', 220),
        author_name: cleanSingleLine(body.author_name || '', 80),
        about_text: cleanText(body.about_text || '', 800),
        auto_approve_reviews: body.auto_approve_reviews ? 'true' : 'false',
        auto_approve_recommendations: body.auto_approve_recommendations ? 'true' : 'false',
      };
      const stmt = db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      for (const [k, v] of Object.entries(updates)) {
        stmt.run(k, v);
      }
      sendJson(res, 200, {
        settings: {
          ...updates,
          auto_approve_reviews: updates.auto_approve_reviews === 'true',
          auto_approve_recommendations: updates.auto_approve_recommendations === 'true',
        },
      });
      return;
    }

    if (pathname === '/api/admin/account' && method === 'POST') {
      const body = await readJsonBody(req);
      const currentPassword = String(body.current_password || '');
      const newUsername = cleanSingleLine(body.new_username || '', 40);
      const newPassword = String(body.new_password || '');

      const admin = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(session.admin_id);
      if (!admin || !verifyPassword(currentPassword, admin.password_hash)) {
        sendError(res, 400, 'Current password is incorrect.');
        return;
      }

      const finalUsername = newUsername || admin.username;
      if (finalUsername.length < 3) {
        sendError(res, 400, 'Username must be at least 3 characters.');
        return;
      }

      if (newPassword && newPassword.length < 8) {
        sendError(res, 400, 'New password must be at least 8 characters.');
        return;
      }

      const now = new Date().toISOString();
      const nextHash = newPassword ? hashPassword(newPassword) : admin.password_hash;

      try {
        db.prepare('UPDATE admin_users SET username = ?, password_hash = ?, updated_at = ? WHERE id = ?').run(
          finalUsername,
          nextHash,
          now,
          admin.id
        );
      } catch {
        sendError(res, 409, 'That username is already taken.');
        return;
      }

      sendJson(res, 200, { ok: true, username: finalUsername });
      return;
    }

    if (pathname === '/api/admin/export' && method === 'GET') {
      const payload = {
        exported_at: new Date().toISOString(),
        settings: getAllSettings(),
        writings: db.prepare('SELECT * FROM writings ORDER BY written_date DESC').all(),
        reviews: db.prepare('SELECT * FROM reviews ORDER BY created_at DESC').all(),
        recommendations: db.prepare('SELECT * FROM recommendations ORDER BY created_at DESC').all(),
      };
      const json = JSON.stringify(payload, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="syr-backup-${todayIsoDate()}.json"`,
        'Content-Length': Buffer.byteLength(json),
        'Cache-Control': 'no-store',
      });
      res.end(json);
      return;
    }
  }

  sendError(res, 404, 'API endpoint not found');
}

function getLanAddresses() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getRequestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // SEO: robots.txt (allow public site, keep admin & API out of Google search)
    if (pathname === '/robots.txt') {
      const origin = getRequestOrigin(req);
      const body = [
        'User-agent: *',
        'Allow: /',
        'Disallow: /admin/',
        'Disallow: /api/',
        `Sitemap: ${origin}/sitemap.xml`,
        '',
      ].join('\n');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(body);
      return;
    }

    // SEO: dynamic sitemap.xml with every published writing
    if (pathname === '/sitemap.xml') {
      const origin = getRequestOrigin(req);
      const rows = db
        .prepare("SELECT slug, written_date FROM writings WHERE status = 'published' ORDER BY written_date DESC")
        .all();
      const urls = [
        `  <url><loc>${escapeXml(origin)}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
        `  <url><loc>${escapeXml(origin)}/recommendations</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`,
        ...rows.map(
          (r) =>
            `  <url><loc>${escapeXml(origin)}/post/${escapeXml(encodeURIComponent(r.slug))}</loc><lastmod>${escapeXml(r.written_date)}</lastmod><priority>0.7</priority></url>`
        ),
      ];
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (pathname.startsWith('/api/')) {
      const allowed = applyCorsHeaders(req, res);
      if (!allowed) {
        sendError(res, 403, 'Origin not allowed by ALLOWED_ORIGINS');
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      await handleApi(req, res, urlObj);
      return;
    }

    // Admin standalone folder mounted at /admin/
    if (pathname === '/admin' || pathname === '/admin.html') {
      res.writeHead(302, { Location: '/admin/' });
      res.end();
      return;
    }
    if (pathname === '/admin/') {
      serveStaticFile(res, ADMIN_DIR, 'index.html');
      return;
    }
    if (pathname.startsWith('/admin/')) {
      const rel = pathname.slice('/admin/'.length);
      serveStaticFile(res, ADMIN_DIR, rel);
      return;
    }

    // Public standalone folder mounted at /
    if (pathname === '/' || pathname === '/index.html' || pathname === '/recommendations' || pathname.startsWith('/post/')) {
      serveStaticFile(res, PUBLIC_DIR, 'index.html');
      return;
    }

    // Allow static files from public/
    const trimmed = pathname.replace(/^\/+/, '');
    serveStaticFile(res, PUBLIC_DIR, trimmed);
  } catch (err) {
    console.error('[Syr server error]', err);
    if (!res.headersSent) {
      sendError(res, err.statusCode || 500, err.message || 'Internal server error');
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Syr — Writing Journal server is running!`);
  console.log(`  Public site (local) : http://127.0.0.1:${PORT}/`);
  console.log(`  Admin studio (local): http://127.0.0.1:${PORT}/admin/`);
  const lanIps = getLanAddresses();
  if (HOST === '0.0.0.0' && lanIps.length) {
    console.log(`  Remote / Wi-Fi LAN  : http://${lanIps[0]}:${PORT}/  (Admin: /admin/)`);
  }
  console.log(`  Two standalone index files:`);
  console.log(`    - public/index.html`);
  console.log(`    - admin/index.html`);
  console.log(`  SEO endpoints: /robots.txt, /sitemap.xml\n`);
});
