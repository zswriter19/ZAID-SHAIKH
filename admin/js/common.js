// Shared UI utilities for Syr (theme toggle, dialog fallback, ARIA validation sync, toasts, formatting)

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDateLong(dateStr) {
  if (!dateStr) return '';
  // Accept YYYY-MM-DD or ISO timestamp
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T00:00:00` : dateStr;
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T00:00:00` : dateStr;
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatMonthLabel(ym) {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

export function categoryLabel(cat) {
  if (cat === 'shayari') return 'Shayari';
  if (cat === 'thought') return 'Thought';
  if (cat === 'note') return 'Note';
  return cat || 'Writing';
}

export function recTypeLabel(type) {
  const map = {
    book: 'Book',
    music: 'Music',
    topic: 'Topic',
    movie: 'Movie',
    prompt: 'Prompt',
    other: 'Other',
  };
  return map[type] || type;
}

export function starsText(rating) {
  if (!rating) return '';
  const n = Math.max(1, Math.min(5, Math.round(rating)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

export function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function showToast(message, type = 'ok') {
  const container = document.getElementById('toasts');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'err' ? 'toast-err' : 'toast-ok'}`;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

// Remote API base & auth helpers (works identically same-origin OR standalone remote)
const STORAGE_API_BASE = 'syr_api_base';
const STORAGE_ADMIN_TOKEN = 'syr_admin_token';
const STORAGE_VOTER_ID = 'syr_voter_id';

export function normalizeBaseUrl(raw) {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

export function getApiBase() {
  try {
    const saved = localStorage.getItem(STORAGE_API_BASE);
    if (saved !== null) return normalizeBaseUrl(saved);
  } catch {}
  return normalizeBaseUrl(window.SYR_API_BASE || '');
}

export function setApiBase(url) {
  const clean = normalizeBaseUrl(url);
  try {
    if (clean) localStorage.setItem(STORAGE_API_BASE, clean);
    else localStorage.removeItem(STORAGE_API_BASE);
  } catch {}
  return clean;
}

export function getPublicSiteBase() {
  const base = getApiBase();
  return base || window.location.origin;
}

export function getAdminToken() {
  try {
    return localStorage.getItem(STORAGE_ADMIN_TOKEN) || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token) {
  try {
    if (token) localStorage.setItem(STORAGE_ADMIN_TOKEN, token);
    else localStorage.removeItem(STORAGE_ADMIN_TOKEN);
  } catch {}
}

export function getOrCreateLocalVoterId() {
  try {
    let v = localStorage.getItem(STORAGE_VOTER_ID);
    if (!v || !/^[a-f0-9]{32}$/.test(v)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      v = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(STORAGE_VOTER_ID, v);
    }
    return v;
  } catch {
    return '';
  }
}

export function apiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBase();
  return base ? `${base}${path}` : path;
}

export async function apiFetch(url, options = {}) {
  const fullUrl = apiUrl(url);
  const headers = { ...(options.headers || {}) };
  const token = getAdminToken();
  if (token && !headers.Authorization && url.startsWith('/api/admin/')) {
    headers.Authorization = `Bearer ${token}`;
  }
  const voterId = getOrCreateLocalVoterId();
  if (voterId && !headers['X-Syr-Voter'] && !url.startsWith('/api/admin/')) {
    headers['X-Syr-Voter'] = voterId;
  }

  const opts = {
    credentials: getApiBase() ? 'omit' : 'same-origin',
    ...options,
    headers,
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(fullUrl, opts);
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    data = await res.json();
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// Theme toggle following Modern Web Guidance (light-dark meta override, divergence checked only on toggle)
export function getSystemScheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getStoredScheme() {
  try {
    const v = localStorage.getItem('color-scheme');
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function applyColorScheme(value) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = value === 'light' || value === 'dark' ? value : 'light dark';
  }
}

export function setColorSchemePreference(pref) {
  try {
    if (pref === 'light' || pref === 'dark') {
      localStorage.setItem('color-scheme', pref);
    } else {
      localStorage.removeItem('color-scheme');
    }
  } catch {
    // Ignore storage restriction errors
  }
  applyColorScheme(pref);
}

export function initThemeToggle(buttonId = 'theme-toggle') {
  const btn = document.getElementById(buttonId);
  if (btn) {
    btn.addEventListener('click', () => {
      const currentStored = getStoredScheme();
      const system = getSystemScheme();
      const rendered = currentStored || system;
      const target = rendered === 'dark' ? 'light' : 'dark';
      if (target === system) {
        setColorSchemePreference(null);
      } else {
        setColorSchemePreference(target);
      }
    });
  }
  window.addEventListener('storage', (e) => {
    if (e.key === 'color-scheme') {
      applyColorScheme(e.newValue);
    }
  });
}

// Fallback for <dialog closedby="any"> in browsers without native support
export function initDialogLightDismissFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

// Sync aria-invalid / aria-describedby with :user-invalid (Modern Web Guidance)
export function initAriaValidationSync() {
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirtyState = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();

  const linkError = (el, shown) => {
    const errorId = el.dataset?.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.classList.add('visually-hidden');
  document.body.append(announcer);
  let announceTimer;
  let announcedField;

  const announceError = (el) => {
    const error = el.dataset?.error ? document.getElementById(el.dataset.error) : null;
    if (!error) return;
    const label = el.labels?.[0]?.textContent?.trim();
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = `${label ? label + ': ' : ''}${error.textContent.trim()}`;
    }, 450);
  };

  const sync = (el, announce = false) => {
    if (!el.matches?.('input, select, textarea')) return;
    let invalid = false;
    if (supportsUserInvalid) {
      invalid = el.matches(':user-invalid');
    } else {
      const state = dirtyState.get(el);
      if (state?.hasInteracted && state?.hasBlurred) {
        invalid = !el.validity.valid;
        el.classList.toggle('user-invalid-fallback', invalid);
        el.classList.toggle('user-valid-fallback', !invalid);
      }
    }

    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  document.querySelectorAll('input, select, textarea').forEach((el) => sync(el));

  document.addEventListener(
    'blur',
    (e) => {
      const el = e.target;
      if (!supportsUserInvalid && el.checkValidity) {
        const s = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
        s.hasBlurred = true;
        dirtyState.set(el, s);
      }
      sync(el, true);
    },
    true
  );

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!supportsUserInvalid && el.checkValidity) {
      const s = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
      s.hasInteracted = true;
      dirtyState.set(el, s);
    }
    if (el.hasAttribute?.('aria-invalid')) sync(el);
  });

  document.addEventListener(
    'change',
    (e) => {
      const el = e.target;
      if (!supportsUserInvalid && el.checkValidity) {
        const s = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
        s.hasInteracted = true;
        dirtyState.set(el, s);
      }
      sync(el, true);
    },
    true
  );

  document.addEventListener(
    'invalid',
    (e) => {
      const el = e.target;
      if (!supportsUserInvalid) {
        dirtyState.set(el, { hasInteracted: true, hasBlurred: true });
      }
      announced.add(el);
      sync(el);
    },
    true
  );

  document.addEventListener(
    'reset',
    (e) => {
      const form = e.target;
      setTimeout(() => {
        for (const el of form.elements || []) {
          dirtyState.delete(el);
          el.classList?.remove('user-invalid-fallback', 'user-valid-fallback');
          sync(el);
        }
      });
    },
    true
  );
}

export function safeUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return null;
}

export function debounce(fn, delay = 220) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}
