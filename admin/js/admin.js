import {
  escapeHtml,
  formatDateLong,
  formatDateShort,
  categoryLabel,
  recTypeLabel,
  starsText,
  todayIsoDate,
  showToast,
  apiFetch,
  apiUrl,
  getApiBase,
  setApiBase,
  getAdminToken,
  setAdminToken,
  getPublicSiteBase,
  getStoredScheme,
  setColorSchemePreference,
  initDialogLightDismissFallback,
  debounce,
} from './common.js';

const state = {
  tab: 'overview',
  wCat: 'all',
  wStatus: 'all',
  wQ: '',
  revStatus: 'pending',
  revQ: '',
  recStatus: 'pending',
  recType: 'all',
  recQ: '',
  writingsCache: [],
  recsCache: [],
};

const loginView = document.getElementById('login-view');
const studioView = document.getElementById('studio-view');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');

const editorDialog = document.getElementById('editor-dialog');
const writingForm = document.getElementById('writing-form');
const recEditorDialog = document.getElementById('rec-editor-dialog');
const recEditorForm = document.getElementById('rec-editor-form');
const confirmDialog = document.getElementById('confirm-dialog');

async function confirmAction(title, message) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  confirmDialog.returnValue = '';
  confirmDialog.showModal();
  return new Promise((resolve) => {
    confirmDialog.addEventListener(
      'close',
      () => {
        const result = confirmDialog.returnValue === 'confirm';
        confirmDialog.returnValue = '';
        resolve(result);
      },
      { once: true }
    );
  });
}

function syncServerLabels() {
  const base = getApiBase();
  const label = base ? base : 'This host';
  const dot = document.getElementById('remote-status-dot');
  if (dot) dot.textContent = base ? `(Remote: ${base})` : '(This server)';
  const conn = document.getElementById('connected-server-label');
  if (conn) conn.textContent = `Server: ${label}`;
  const pubUrl = base ? `${base}/` : '../';
  const lp = document.getElementById('login-public-link');
  const sp = document.getElementById('sidebar-public-link');
  if (lp) lp.href = pubUrl;
  if (sp) sp.href = pubUrl;
  const serverInput = document.getElementById('login-server-url');
  if (serverInput && document.activeElement !== serverInput) {
    serverInput.value = base;
  }
}

function publicPostUrl(slug) {
  return `${getPublicSiteBase()}/#/post/${encodeURIComponent(slug)}`;
}

function showLogin() {
  syncServerLabels();
  loginView.hidden = false;
  studioView.hidden = true;
}

function showStudio(username) {
  syncServerLabels();
  loginView.hidden = true;
  studioView.hidden = false;
  document.getElementById('signed-in-user').textContent = username || 'admin';
  switchTab(state.tab);
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.setAttribute('aria-current', btn.dataset.tab === tab ? 'page' : 'false');
  });
  for (const name of ['overview', 'writings', 'reviews', 'recommendations', 'settings']) {
    document.getElementById(`tab-${name}`).hidden = name !== tab;
  }

  if (tab === 'overview') loadOverview();
  else if (tab === 'writings') loadAdminWritings();
  else if (tab === 'reviews') loadAdminReviews();
  else if (tab === 'recommendations') loadAdminRecs();
  else if (tab === 'settings') loadSettings();
}

function updateQueueBadges(pendingReviews, pendingRecs) {
  const rb = document.getElementById('nav-badge-reviews');
  rb.textContent = pendingReviews;
  rb.hidden = !pendingReviews;

  const recb = document.getElementById('nav-badge-recs');
  recb.textContent = pendingRecs;
  recb.hidden = !pendingRecs;
}

async function loadOverview() {
  try {
    const data = await apiFetch('/api/admin/overview');
    const { writings, reviews, recommendations } = data;
    updateQueueBadges(reviews.pending, recommendations.pending);

    document.getElementById('overview-kpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Published</div>
        <div class="kpi-value">${writings.published}</div>
        <div class="kpi-sub">${writings.shayari} Shayari · ${writings.thought} Thoughts · ${writings.note} Notes</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Drafts</div>
        <div class="kpi-value">${writings.draft}</div>
        <div class="kpi-sub">Private, editable anytime</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Appreciations</div>
        <div class="kpi-value">${writings.total_recommends}</div>
        <div class="kpi-sub">Public recommends on writings</div>
      </div>
      <div class="kpi-card ${reviews.pending ? 'is-alert' : ''}">
        <div class="kpi-label">Pending Reviews</div>
        <div class="kpi-value">${reviews.pending}</div>
        <div class="kpi-sub">${reviews.approved} approved · ${reviews.rejected} rejected</div>
      </div>
      <div class="kpi-card ${recommendations.pending ? 'is-alert' : ''}">
        <div class="kpi-label">Pending Picks</div>
        <div class="kpi-value">${recommendations.pending}</div>
        <div class="kpi-sub">${recommendations.approved} live · ${recommendations.total_upvotes} votes</div>
      </div>
    `;

    const pr = document.getElementById('overview-pending-reviews');
    if (!data.recent_pending_reviews.length) {
      pr.innerHTML = '<div class="empty-mini">All reader reviews are moderated.</div>';
    } else {
      pr.innerHTML = data.recent_pending_reviews
        .map(
          (r) => `
          <div class="queue-item is-pending" style="margin-bottom:0.7rem;">
            <div class="queue-top">
              <strong>${escapeHtml(r.author_name)}</strong>
              <span class="queue-meta">on “${escapeHtml(r.writing_title)}”</span>
            </div>
            <p class="queue-text">${escapeHtml(r.comment)}</p>
            <div class="queue-actions">
              <button type="button" class="btn btn-sm btn-primary" data-quick-rev="${r.id}" data-status="approved">Approve</button>
              <button type="button" class="btn btn-sm btn-danger" data-quick-rev="${r.id}" data-status="rejected">Reject</button>
            </div>
          </div>
        `
        )
        .join('');
    }

    const pc = document.getElementById('overview-pending-recs');
    if (!data.recent_pending_recommendations.length) {
      pc.innerHTML = '<div class="empty-mini">No pending recommendations right now.</div>';
    } else {
      pc.innerHTML = data.recent_pending_recommendations
        .map(
          (r) => `
          <div class="queue-item is-pending" style="margin-bottom:0.7rem;">
            <div class="queue-top">
              <strong>${escapeHtml(r.title)}</strong>
              <span class="badge badge-thought">${escapeHtml(recTypeLabel(r.rec_type))}</span>
            </div>
            <p class="queue-text">${escapeHtml(r.description)}</p>
            <div class="queue-actions">
              <button type="button" class="btn btn-sm btn-primary" data-quick-rec="${r.id}" data-status="approved">Approve</button>
              <button type="button" class="btn btn-sm btn-danger" data-quick-rec="${r.id}" data-status="rejected">Reject</button>
            </div>
          </div>
        `
        )
        .join('');
    }
  } catch (err) {
    if (err.status === 401) showLogin();
    else showToast(err.message, 'err');
  }
}

async function refreshBadgesOnly() {
  try {
    const data = await apiFetch('/api/admin/overview');
    updateQueueBadges(data.reviews.pending, data.recommendations.pending);
  } catch {}
}

// ---------------- Writings CRUD ----------------

async function loadAdminWritings() {
  const params = new URLSearchParams();
  if (state.wCat !== 'all') params.set('category', state.wCat);
  if (state.wStatus !== 'all') params.set('status', state.wStatus);
  if (state.wQ) params.set('q', state.wQ);

  try {
    const data = await apiFetch(`/api/admin/writings?${params.toString()}`);
    const items = data.items || [];
    state.writingsCache = items;

    const tbody = document.getElementById('admin-writings-tbody');
    const empty = document.getElementById('admin-writings-empty');

    if (!items.length) {
      tbody.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    tbody.innerHTML = items
      .map(
        (w) => `
        <tr>
          <td>
            <span class="row-title">${w.is_featured ? '✦ ' : ''}${escapeHtml(w.title)}</span>
            <span class="row-excerpt">${escapeHtml(w.excerpt || w.content.slice(0, 80))}</span>
          </td>
          <td><span class="badge badge-${escapeHtml(w.category)}">${escapeHtml(categoryLabel(w.category))}</span></td>
          <td style="white-space:nowrap; font-variant-numeric:tabular-nums;">${escapeHtml(formatDateShort(w.written_date))}</td>
          <td><span class="badge badge-${escapeHtml(w.status)}">${escapeHtml(w.status)}</span></td>
          <td style="white-space:nowrap;">
            ♥ ${w.recommend_count} · 💬 ${w.approved_reviews}${
          w.pending_reviews ? ` <span class="badge badge-pending" title="Pending reviews">+${w.pending_reviews}</span>` : ''
        }
          </td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-sm" data-edit-w="${w.id}">Edit</button>
              <button type="button" class="btn btn-sm btn-ghost" data-toggle-pub="${w.id}" title="Toggle published/draft">${w.status === 'published' ? 'Unpublish' : 'Publish'}</button>
              <button type="button" class="btn btn-sm btn-ghost" data-toggle-feat="${w.id}" title="Toggle featured">${w.is_featured ? '★' : '☆'}</button>
              ${w.status === 'published' ? `<a href="${escapeHtml(publicPostUrl(w.slug))}" target="_blank" rel="noopener" class="btn btn-sm btn-ghost" title="Open public link">↗</a>` : ''}
              <button type="button" class="btn btn-sm btn-danger" data-del-w="${w.id}">Delete</button>
            </div>
          </td>
        </tr>
      `
      )
      .join('');
  } catch (err) {
    if (err.status === 401) showLogin();
    else showToast(err.message, 'err');
  }
}

function openWritingEditor(writing = null) {
  const isEdit = Boolean(writing);
  document.getElementById('editor-dialog-title').textContent = isEdit ? 'Edit Writing' : 'New Writing';
  document.getElementById('w-id').value = isEdit ? String(writing.id) : '';
  document.getElementById('w-title').value = isEdit ? writing.title : '';
  document.getElementById('w-category').value = isEdit ? writing.category : 'shayari';
  document.getElementById('w-date').value = isEdit ? writing.written_date : todayIsoDate();
  document.getElementById('w-status-field').value = isEdit ? writing.status : 'published';
  document.getElementById('w-content').value = isEdit ? writing.content : '';
  document.getElementById('w-mood').value = isEdit ? writing.mood || '' : '';
  document.getElementById('w-tags').value = isEdit ? (writing.tags || []).join(', ') : '';
  document.getElementById('w-language').value = isEdit ? writing.language || 'English / Hinglish' : 'English / Hinglish';
  document.getElementById('w-dir').value = isEdit ? writing.script_dir || 'ltr' : 'ltr';
  document.getElementById('w-featured').checked = isEdit ? Boolean(writing.is_featured) : false;

  updateLivePreview();
  editorDialog.showModal();
}

function updateLivePreview() {
  const title = document.getElementById('w-title').value.trim() || 'Untitled writing';
  const cat = document.getElementById('w-category').value;
  const dateVal = document.getElementById('w-date').value;
  const content = document.getElementById('w-content').value || 'Your lines will appear here as readers see them.';
  const dir = document.getElementById('w-dir').value;

  const badge = document.getElementById('prev-badge');
  badge.className = `badge badge-${cat}`;
  badge.textContent = categoryLabel(cat);

  document.getElementById('prev-date').textContent = formatDateLong(dateVal);
  document.getElementById('prev-title').textContent = title;

  const body = document.getElementById('prev-body');
  body.textContent = content;
  body.className = 'preview-body';
  if (cat === 'shayari') body.classList.add('is-shayari');
  if (dir === 'rtl') body.classList.add('rtl-text');
}

// ---------------- Reviews Operator ----------------

async function loadAdminReviews() {
  const params = new URLSearchParams();
  if (state.revStatus !== 'all') params.set('status', state.revStatus);
  if (state.revQ) params.set('q', state.revQ);

  try {
    const data = await apiFetch(`/api/admin/reviews?${params.toString()}`);
    const items = data.items || [];
    const list = document.getElementById('admin-reviews-list');
    const empty = document.getElementById('admin-reviews-empty');

    if (!items.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    list.innerHTML = items
      .map(
        (r) => `
        <article class="queue-item is-${escapeHtml(r.status)}" data-rev-card="${r.id}">
          <div class="queue-top">
            <div style="display:flex; align-items:center; gap:0.55rem; flex-wrap:wrap;">
              <strong>${escapeHtml(r.author_name)}</strong>
              ${r.rating ? `<span style="color:#c5882a;">${starsText(r.rating)}</span>` : ''}
              <span class="badge badge-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
            </div>
            <span class="queue-meta">
              On <a href="${escapeHtml(publicPostUrl(r.writing_slug))}" target="_blank" rel="noopener" style="color:var(--accent); text-decoration:none;">${escapeHtml(r.writing_title)}</a> · ${escapeHtml(formatDateShort(r.created_at))}
            </span>
          </div>

          <p class="queue-text">${escapeHtml(r.comment)}</p>

          <div class="queue-reply-row">
            <input type="text" data-reply-input="${r.id}" value="${escapeHtml(r.operator_reply || '')}" placeholder="Add an optional public operator reply…">
            <button type="button" class="btn btn-sm" data-save-reply="${r.id}">Save Reply</button>
          </div>

          <div class="queue-actions">
            ${r.status !== 'approved' ? `<button type="button" class="btn btn-sm btn-primary" data-mod-rev="${r.id}" data-status="approved">Approve &amp; Publish</button>` : ''}
            ${r.status !== 'rejected' ? `<button type="button" class="btn btn-sm" data-mod-rev="${r.id}" data-status="rejected">Reject</button>` : ''}
            ${r.status !== 'pending' ? `<button type="button" class="btn btn-sm btn-ghost" data-mod-rev="${r.id}" data-status="pending">Move to Pending</button>` : ''}
            <button type="button" class="btn btn-sm btn-danger" data-del-rev="${r.id}" style="margin-left:auto;">Delete</button>
          </div>
        </article>
      `
      )
      .join('');
  } catch (err) {
    if (err.status === 401) showLogin();
    else showToast(err.message, 'err');
  }
}

// ---------------- Recommendations Operator ----------------

async function loadAdminRecs() {
  const params = new URLSearchParams();
  if (state.recStatus !== 'all') params.set('status', state.recStatus);
  if (state.recType !== 'all') params.set('type', state.recType);
  if (state.recQ) params.set('q', state.recQ);

  try {
    const data = await apiFetch(`/api/admin/recommendations?${params.toString()}`);
    const items = data.items || [];
    state.recsCache = items;
    const list = document.getElementById('admin-recs-list');
    const empty = document.getElementById('admin-recs-empty');

    if (!items.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    list.innerHTML = items
      .map(
        (r) => `
        <article class="queue-item is-${escapeHtml(r.status)}">
          <div class="queue-top">
            <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              <strong>${r.is_featured ? '✦ ' : ''}${escapeHtml(r.title)}</strong>
              <span class="badge badge-thought">${escapeHtml(recTypeLabel(r.rec_type))}</span>
              <span class="badge badge-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
            </div>
            <span class="queue-meta">By ${escapeHtml(r.suggested_by)} · ${escapeHtml(formatDateShort(r.created_at))} · ▲ ${r.upvotes}</span>
          </div>

          <p class="queue-text">${escapeHtml(r.description)}${r.link_url ? `\n\nLink: ${escapeHtml(r.link_url)}` : ''}</p>

          <div class="queue-reply-row">
            <input type="text" data-rec-note-input="${r.id}" value="${escapeHtml(r.operator_note || '')}" placeholder="Operator note shown on public card…">
            <button type="button" class="btn btn-sm" data-save-rec-note="${r.id}">Save Note</button>
          </div>

          <div class="queue-actions">
            ${r.status !== 'approved' ? `<button type="button" class="btn btn-sm btn-primary" data-mod-rec="${r.id}" data-status="approved">Approve &amp; Publish</button>` : ''}
            ${r.status !== 'rejected' ? `<button type="button" class="btn btn-sm" data-mod-rec="${r.id}" data-status="rejected">Reject</button>` : ''}
            <button type="button" class="btn btn-sm btn-ghost" data-feat-rec="${r.id}">${r.is_featured ? 'Unfeature' : '★ Feature'}</button>
            <button type="button" class="btn btn-sm btn-ghost" data-edit-rec="${r.id}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-rec="${r.id}" style="margin-left:auto;">Delete</button>
          </div>
        </article>
      `
      )
      .join('');
  } catch (err) {
    if (err.status === 401) showLogin();
    else showToast(err.message, 'err');
  }
}

function openRecEditor(rec = null) {
  const isEdit = Boolean(rec);
  document.getElementById('rec-editor-title').textContent = isEdit ? 'Edit Recommendation' : 'Add Curated Pick';
  document.getElementById('ar-id').value = isEdit ? String(rec.id) : '';
  document.getElementById('ar-title').value = isEdit ? rec.title : '';
  document.getElementById('ar-type').value = isEdit ? rec.rec_type : 'book';
  document.getElementById('ar-by').value = isEdit ? rec.suggested_by : 'Curator';
  document.getElementById('ar-desc').value = isEdit ? rec.description : '';
  document.getElementById('ar-url').value = isEdit ? rec.link_url || '' : '';
  document.getElementById('ar-note').value = isEdit ? rec.operator_note || '' : '';
  document.getElementById('ar-featured').checked = isEdit ? Boolean(rec.is_featured) : false;
  recEditorDialog.showModal();
}

// ---------------- Settings ----------------

async function loadSettings() {
  try {
    const data = await apiFetch('/api/admin/settings');
    const s = data.settings;
    document.getElementById('studio-brand-title').textContent = s.site_title || 'Syr';
    document.getElementById('set-title').value = s.site_title || 'Syr';
    document.getElementById('set-author').value = s.author_name || '';
    document.getElementById('set-tagline').value = s.site_tagline || '';
    document.getElementById('set-about').value = s.about_text || '';
    document.getElementById('set-auto-reviews').checked = Boolean(s.auto_approve_reviews);
    document.getElementById('set-auto-recs').checked = Boolean(s.auto_approve_recommendations);
    document.getElementById('acc-username').value = data.username || '';

    const pref = getStoredScheme() || 'system';
    updateThemeSegmentedUI(pref);
  } catch (err) {
    if (err.status === 401) showLogin();
    else showToast(err.message, 'err');
  }
}

function updateThemeSegmentedUI(pref) {
  document.querySelectorAll('[data-theme-pref]').forEach((btn) => {
    btn.setAttribute('aria-pressed', btn.dataset.themePref === pref ? 'true' : 'false');
  });
}

// ---------------- Event Wiring ----------------

function wireEvents() {
  // Remote server connection test
  const testServerBtn = document.getElementById('test-server-btn');
  const testServerResult = document.getElementById('test-server-result');
  const serverUrlInput = document.getElementById('login-server-url');
  testServerBtn.addEventListener('click', async () => {
    const candidate = serverUrlInput.value.trim().replace(/\/+$/, '');
    testServerResult.textContent = 'Checking connection…';
    testServerResult.style.color = 'var(--ink-muted)';
    try {
      const target = candidate ? `${candidate}/api/health` : '/api/health';
      const r = await fetch(target);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (!j.ok) throw new Error('Unexpected response');
      setApiBase(candidate);
      syncServerLabels();
      testServerResult.textContent = candidate ? `Connected to ${candidate}` : 'Connected to this server';
      testServerResult.style.color = 'var(--ok-fg)';
    } catch (err) {
      testServerResult.textContent = `Could not reach server (${err.message})`;
      testServerResult.style.color = 'var(--bad-fg)';
    }
  });

  // Login
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.hidden = true;
    const btn = document.getElementById('login-submit-btn');
    btn.disabled = true;
    try {
      // Apply remote server URL if specified
      setApiBase(serverUrlInput.value.trim());
      syncServerLabels();

      const res = await apiFetch('/api/admin/login', {
        method: 'POST',
        body: {
          username: document.getElementById('login-user').value.trim(),
          password: document.getElementById('login-pass').value,
        },
      });
      if (res.token) setAdminToken(res.token);
      document.getElementById('login-pass').value = '';
      showStudio(res.username);
      showToast('Signed in to Syr Studio');
    } catch (err) {
      loginError.textContent = err.message || 'Sign in failed';
      loginError.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/admin/logout', { method: 'POST' });
    } catch {}
    setAdminToken('');
    showLogin();
    showToast('Signed out');
  });

  // Nav tabs
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.jumpTab));
  });

  // New writing triggers
  document.getElementById('quick-new-writing-btn').addEventListener('click', () => openWritingEditor());
  document.getElementById('new-writing-btn').addEventListener('click', () => openWritingEditor());
  document.getElementById('editor-close-btn').addEventListener('click', () => editorDialog.close());
  document.getElementById('editor-cancel-btn').addEventListener('click', () => editorDialog.close());

  // Live preview inputs
  for (const id of ['w-title', 'w-category', 'w-date', 'w-content', 'w-dir']) {
    document.getElementById(id).addEventListener('input', updateLivePreview);
    document.getElementById(id).addEventListener('change', updateLivePreview);
  }

  // Save writing
  writingForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('w-id').value;
    const payload = {
      title: document.getElementById('w-title').value.trim(),
      category: document.getElementById('w-category').value,
      written_date: document.getElementById('w-date').value,
      status: document.getElementById('w-status-field').value,
      content: document.getElementById('w-content').value,
      mood: document.getElementById('w-mood').value.trim(),
      tags: document.getElementById('w-tags').value.trim(),
      language: document.getElementById('w-language').value.trim(),
      script_dir: document.getElementById('w-dir').value,
      is_featured: document.getElementById('w-featured').checked,
    };

    const btn = document.getElementById('editor-save-btn');
    btn.disabled = true;
    try {
      if (id) {
        await apiFetch(`/api/admin/writings/${id}`, { method: 'PUT', body: payload });
        showToast('Writing updated');
      } else {
        await apiFetch('/api/admin/writings', { method: 'POST', body: payload });
        showToast('New writing saved');
      }
      editorDialog.close();
      if (state.tab === 'overview') loadOverview();
      else loadAdminWritings();
    } catch (err) {
      showToast(err.message || 'Could not save writing', 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Writings filters
  document.querySelectorAll('[data-w-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.wCat = btn.dataset.wCat;
      document.querySelectorAll('[data-w-cat]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      loadAdminWritings();
    });
  });
  document.getElementById('w-status').addEventListener('change', (e) => {
    state.wStatus = e.target.value;
    loadAdminWritings();
  });
  document.getElementById('w-search').addEventListener(
    'input',
    debounce((e) => {
      state.wQ = e.target.value.trim();
      loadAdminWritings();
    }, 200)
  );

  // Writings table actions
  document.getElementById('admin-writings-tbody').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-w]');
    if (editBtn) {
      const w = state.writingsCache.find((x) => x.id === Number(editBtn.dataset.editW));
      if (w) openWritingEditor(w);
      return;
    }
    const pubBtn = e.target.closest('[data-toggle-pub]');
    if (pubBtn) {
      const w = state.writingsCache.find((x) => x.id === Number(pubBtn.dataset.togglePub));
      if (!w) return;
      const nextStatus = w.status === 'published' ? 'draft' : 'published';
      try {
        await apiFetch(`/api/admin/writings/${w.id}`, { method: 'PUT', body: { status: nextStatus } });
        showToast(nextStatus === 'published' ? 'Published to public site' : 'Moved to drafts');
        loadAdminWritings();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const featBtn = e.target.closest('[data-toggle-feat]');
    if (featBtn) {
      const w = state.writingsCache.find((x) => x.id === Number(featBtn.dataset.toggleFeat));
      if (!w) return;
      try {
        await apiFetch(`/api/admin/writings/${w.id}`, { method: 'PUT', body: { is_featured: !w.is_featured } });
        showToast(!w.is_featured ? 'Featured on homepage' : 'Removed from featured');
        loadAdminWritings();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const delBtn = e.target.closest('[data-del-w]');
    if (delBtn) {
      const w = state.writingsCache.find((x) => x.id === Number(delBtn.dataset.delW));
      if (!w) return;
      const ok = await confirmAction(
        'Delete writing?',
        `Delete “${w.title}” and all its attached reviews permanently?`
      );
      if (!ok) return;
      try {
        await apiFetch(`/api/admin/writings/${w.id}`, { method: 'DELETE' });
        showToast('Writing deleted');
        loadAdminWritings();
        refreshBadgesOnly();
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // Overview quick moderation
  document.getElementById('tab-overview').addEventListener('click', async (e) => {
    const revBtn = e.target.closest('[data-quick-rev]');
    if (revBtn) {
      try {
        await apiFetch(`/api/admin/reviews/${revBtn.dataset.quickRev}`, {
          method: 'PATCH',
          body: { status: revBtn.dataset.status },
        });
        showToast(`Review ${revBtn.dataset.status}`);
        loadOverview();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const recBtn = e.target.closest('[data-quick-rec]');
    if (recBtn) {
      try {
        await apiFetch(`/api/admin/recommendations/${recBtn.dataset.quickRec}`, {
          method: 'PATCH',
          body: { status: recBtn.dataset.status },
        });
        showToast(`Recommendation ${recBtn.dataset.status}`);
        loadOverview();
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // Reviews tab filters & actions
  document.querySelectorAll('[data-rev-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.revStatus = btn.dataset.revStatus;
      document.querySelectorAll('[data-rev-status]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      loadAdminReviews();
    });
  });
  document.getElementById('rev-search').addEventListener(
    'input',
    debounce((e) => {
      state.revQ = e.target.value.trim();
      loadAdminReviews();
    }, 200)
  );
  document.getElementById('admin-reviews-list').addEventListener('click', async (e) => {
    const saveReplyBtn = e.target.closest('[data-save-reply]');
    if (saveReplyBtn) {
      const id = saveReplyBtn.dataset.saveReply;
      const input = document.querySelector(`[data-reply-input="${id}"]`);
      try {
        await apiFetch(`/api/admin/reviews/${id}`, {
          method: 'PATCH',
          body: { operator_reply: input.value.trim() },
        });
        showToast('Operator reply saved');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const modBtn = e.target.closest('[data-mod-rev]');
    if (modBtn) {
      const id = modBtn.dataset.modRev;
      const status = modBtn.dataset.status;
      const input = document.querySelector(`[data-reply-input="${id}"]`);
      try {
        await apiFetch(`/api/admin/reviews/${id}`, {
          method: 'PATCH',
          body: { status, operator_reply: input ? input.value.trim() : undefined },
        });
        showToast(`Review marked ${status}`);
        loadAdminReviews();
        refreshBadgesOnly();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const delBtn = e.target.closest('[data-del-rev]');
    if (delBtn) {
      const ok = await confirmAction('Delete review?', 'Remove this reader review permanently?');
      if (!ok) return;
      try {
        await apiFetch(`/api/admin/reviews/${delBtn.dataset.delRev}`, { method: 'DELETE' });
        showToast('Review deleted');
        loadAdminReviews();
        refreshBadgesOnly();
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // Recommendations tab
  document.getElementById('admin-new-rec-btn').addEventListener('click', () => openRecEditor());
  document.getElementById('rec-ed-close').addEventListener('click', () => recEditorDialog.close());
  document.getElementById('rec-ed-cancel').addEventListener('click', () => recEditorDialog.close());

  recEditorForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('ar-id').value;
    const payload = {
      title: document.getElementById('ar-title').value.trim(),
      rec_type: document.getElementById('ar-type').value,
      suggested_by: document.getElementById('ar-by').value.trim() || 'Curator',
      description: document.getElementById('ar-desc').value.trim(),
      link_url: document.getElementById('ar-url').value.trim(),
      operator_note: document.getElementById('ar-note').value.trim(),
      is_featured: document.getElementById('ar-featured').checked,
    };
    try {
      if (id) {
        await apiFetch(`/api/admin/recommendations/${id}`, { method: 'PATCH', body: payload });
        showToast('Recommendation updated');
      } else {
        await apiFetch('/api/admin/recommendations', { method: 'POST', body: payload });
        showToast('Curated pick added');
      }
      recEditorDialog.close();
      loadAdminRecs();
      refreshBadgesOnly();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.querySelectorAll('[data-rec-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.recStatus = btn.dataset.recStatus;
      document.querySelectorAll('[data-rec-status]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      loadAdminRecs();
    });
  });
  document.getElementById('admin-rec-type').addEventListener('change', (e) => {
    state.recType = e.target.value;
    loadAdminRecs();
  });
  document.getElementById('admin-rec-search').addEventListener(
    'input',
    debounce((e) => {
      state.recQ = e.target.value.trim();
      loadAdminRecs();
    }, 200)
  );

  document.getElementById('admin-recs-list').addEventListener('click', async (e) => {
    const saveNoteBtn = e.target.closest('[data-save-rec-note]');
    if (saveNoteBtn) {
      const id = saveNoteBtn.dataset.saveRecNote;
      const input = document.querySelector(`[data-rec-note-input="${id}"]`);
      try {
        await apiFetch(`/api/admin/recommendations/${id}`, {
          method: 'PATCH',
          body: { operator_note: input.value.trim() },
        });
        showToast('Operator note saved');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const modBtn = e.target.closest('[data-mod-rec]');
    if (modBtn) {
      const id = modBtn.dataset.modRec;
      const status = modBtn.dataset.status;
      const input = document.querySelector(`[data-rec-note-input="${id}"]`);
      try {
        await apiFetch(`/api/admin/recommendations/${id}`, {
          method: 'PATCH',
          body: { status, operator_note: input ? input.value.trim() : undefined },
        });
        showToast(`Recommendation marked ${status}`);
        loadAdminRecs();
        refreshBadgesOnly();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const featBtn = e.target.closest('[data-feat-rec]');
    if (featBtn) {
      const r = state.recsCache.find((x) => x.id === Number(featBtn.dataset.featRec));
      if (!r) return;
      try {
        await apiFetch(`/api/admin/recommendations/${r.id}`, {
          method: 'PATCH',
          body: { is_featured: !r.is_featured },
        });
        showToast(!r.is_featured ? 'Pinned as featured' : 'Unfeatured');
        loadAdminRecs();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const editBtn = e.target.closest('[data-edit-rec]');
    if (editBtn) {
      const r = state.recsCache.find((x) => x.id === Number(editBtn.dataset.editRec));
      if (r) openRecEditor(r);
      return;
    }
    const delBtn = e.target.closest('[data-del-rec]');
    if (delBtn) {
      const ok = await confirmAction('Delete recommendation?', 'Remove this recommendation permanently?');
      if (!ok) return;
      try {
        await apiFetch(`/api/admin/recommendations/${delBtn.dataset.delRec}`, { method: 'DELETE' });
        showToast('Recommendation deleted');
        loadAdminRecs();
        refreshBadgesOnly();
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // Settings
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: {
          site_title: document.getElementById('set-title').value.trim(),
          author_name: document.getElementById('set-author').value.trim(),
          site_tagline: document.getElementById('set-tagline').value.trim(),
          about_text: document.getElementById('set-about').value.trim(),
          auto_approve_reviews: document.getElementById('set-auto-reviews').checked,
          auto_approve_recommendations: document.getElementById('set-auto-recs').checked,
        },
      });
      document.getElementById('studio-brand-title').textContent = res.settings.site_title;
      showToast('Settings saved');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('export-backup-btn').addEventListener('click', async () => {
    try {
      const headers = {};
      const token = getAdminToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(apiUrl('/api/admin/export'), {
        credentials: getApiBase() ? 'omit' : 'same-origin',
        headers,
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `syr-backup-${todayIsoDate()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Backup downloaded');
    } catch (err) {
      showToast(err.message || 'Could not download backup', 'err');
    }
  });

  // Three-state theme preference in Settings
  document.querySelectorAll('[data-theme-pref]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pref = btn.dataset.themePref;
      setColorSchemePreference(pref === 'system' ? null : pref);
      updateThemeSegmentedUI(pref);
    });
  });

  // Account credentials change
  document.getElementById('account-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/admin/account', {
        method: 'POST',
        body: {
          current_password: document.getElementById('acc-current').value,
          new_username: document.getElementById('acc-username').value.trim(),
          new_password: document.getElementById('acc-new-pass').value,
        },
      });
      document.getElementById('acc-current').value = '';
      document.getElementById('acc-new-pass').value = '';
      document.getElementById('signed-in-user').textContent = res.username;
      showToast('Admin credentials updated');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}

// Init
async function init() {
  initDialogLightDismissFallback();
  wireEvents();
  try {
    const sess = await apiFetch('/api/admin/session');
    if (sess.authenticated) {
      showStudio(sess.username);
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
}

init();
