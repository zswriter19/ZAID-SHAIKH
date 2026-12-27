import {
  escapeHtml,
  formatDateLong,
  formatDateShort,
  formatMonthLabel,
  categoryLabel,
  recTypeLabel,
  starsText,
  showToast,
  apiFetch,
  getApiBase,
  getPublicSiteBase,
  initThemeToggle,
  initDialogLightDismissFallback,
  initAriaValidationSync,
  safeUrl,
  debounce,
} from './common.js';

const state = {
  view: 'writings', // 'writings' | 'recommendations'
  category: 'all',
  q: '',
  month: '',
  tag: '',
  sort: 'newest',
  recType: 'all',
  recQ: '',
  recSort: 'featured',
  currentWriting: null,
  selectedRating: null,
  readerFontSize: 1.08,
  meta: null,
};

// Elements
const navWritings = document.getElementById('nav-writings');
const navRecs = document.getElementById('nav-recommendations');
const heroSection = document.getElementById('hero-section');
const writingsView = document.getElementById('writings-view');
const recsView = document.getElementById('recommendations-view');

const writingsGrid = document.getElementById('writings-grid');
const writingsEmpty = document.getElementById('writings-empty');
const writingsCountLabel = document.getElementById('writings-count-label');
const searchInput = document.getElementById('search-input');
const monthFilter = document.getElementById('month-filter');
const sortSelect = document.getElementById('sort-select');
const tagsStrip = document.getElementById('tags-strip');

const recsGrid = document.getElementById('recs-grid');
const recsEmpty = document.getElementById('recs-empty');
const recSearchInput = document.getElementById('rec-search-input');
const recSortSelect = document.getElementById('rec-sort-select');

const readerDialog = document.getElementById('reader-dialog');
const recDialog = document.getElementById('rec-dialog');
const reviewForm = document.getElementById('review-form');
const recForm = document.getElementById('rec-form');

function setActiveView(view, pushUrl = true) {
  state.view = view;
  const isRecs = view === 'recommendations';
  writingsView.hidden = isRecs;
  heroSection.hidden = isRecs;
  recsView.hidden = !isRecs;
  navWritings.setAttribute('aria-current', isRecs ? 'false' : 'page');
  navRecs.setAttribute('aria-current', isRecs ? 'page' : 'false');

  if (pushUrl) {
    const nextHash = isRecs ? '#/recommendations' : '#/';
    if (window.location.hash !== nextHash) {
      history.pushState({ view }, '', nextHash);
    }
  }

  if (isRecs) {
    loadRecommendations();
  } else {
    loadWritings();
  }
}

async function loadMeta() {
  try {
    const data = await apiFetch('/api/meta');
    state.meta = data;
    const { site, stats } = data;

    document.title = `${site.site_title} — Shayari, Thoughts & Notes`;
    document.getElementById('site-brand-title').textContent = site.site_title;
    document.getElementById('footer-brand').textContent = site.site_title;
    document.getElementById('footer-copy-name').textContent = site.site_title;
    document.getElementById('hero-tagline').textContent = site.site_tagline;
    document.getElementById('hero-author').textContent = `${site.author_name || site.site_title} · Shayari · Thoughts · Notes`;
    document.getElementById('footer-about').textContent = site.about_text;

    document.getElementById('stat-writings').textContent = stats.writings.all;
    document.getElementById('stat-recommends').textContent = stats.total_recommends;
    document.getElementById('stat-reviews').textContent = stats.approved_reviews;
    document.getElementById('stat-suggestions').textContent = stats.approved_recommendations;

    document.getElementById('count-all').textContent = stats.writings.all;
    document.getElementById('count-shayari').textContent = stats.writings.shayari;
    document.getElementById('count-thought').textContent = stats.writings.thought;
    document.getElementById('count-note').textContent = stats.writings.note;

    const revNote = document.getElementById('review-policy-note');
    revNote.textContent = site.auto_approve_reviews
      ? 'Reviews appear immediately after posting.'
      : 'Reviews are checked by our review operator before appearing publicly.';

    const recNote = document.getElementById('rec-policy-note');
    recNote.textContent = site.auto_approve_recommendations
      ? 'Suggest a book, song, movie, shayari topic, or prompt. Approved entries publish immediately.'
      : 'Suggest a book, song, movie, shayari topic, or writing prompt for everyone to discover. The admin operator reviews submissions before publishing.';
  } catch (err) {
    showToast(err.message || 'Could not load journal details', 'err');
  }
}

function updateSpotlight(items) {
  const card = document.getElementById('spotlight-card');
  const titleEl = document.getElementById('spotlight-title');
  const dateEl = document.getElementById('spotlight-date');
  const bodyEl = document.getElementById('spotlight-body');
  const catEl = document.getElementById('spotlight-cat');
  const openBtn = document.getElementById('spotlight-open-btn');

  if (!items.length) {
    card.hidden = true;
    return;
  }

  const pick = items.find((x) => x.is_featured) || items[0];
  card.hidden = false;
  dateEl.textContent = formatDateLong(pick.written_date);
  titleEl.textContent = pick.title;
  catEl.innerHTML = `<span class="badge badge-${escapeHtml(pick.category)}">${escapeHtml(categoryLabel(pick.category))}</span>`;

  const previewLines = pick.content.split('\n').slice(0, 5).join('\n');
  bodyEl.textContent = previewLines;
  bodyEl.className = 'spotlight-body';
  if (pick.category === 'shayari') bodyEl.classList.add('center-poetry');
  if (pick.script_dir === 'rtl') bodyEl.classList.add('rtl-text');

  openBtn.hidden = false;
  openBtn.onclick = () => openReader(pick.slug);
  titleEl.onclick = () => openReader(pick.slug);
}

function renderWritingCard(w) {
  const previewClass = [
    'card-preview',
    w.category === 'shayari' ? 'is-shayari' : '',
    w.script_dir === 'rtl' ? 'rtl-text' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const tagsHtml = (w.tags || [])
    .slice(0, 3)
    .map((t) => `<span class="mini-tag">#${escapeHtml(t)}</span>`)
    .join('');

  const ratingHtml = w.avg_rating
    ? `<span class="meta-pill" title="Average rating">★ ${escapeHtml(w.avg_rating)}</span>`
    : '';

  return `
    <article class="writing-card" data-writing-id="${w.id}">
      <div class="card-meta-top">
        <div style="display:flex; align-items:center; gap:0.4rem;">
          <span class="badge badge-${escapeHtml(w.category)}">${escapeHtml(categoryLabel(w.category))}</span>
          ${w.is_featured ? '<span class="badge badge-featured" title="Featured">✦</span>' : ''}
        </div>
        <time class="card-date" datetime="${escapeHtml(w.written_date)}">${escapeHtml(formatDateLong(w.written_date))}</time>
      </div>

      <button type="button" class="card-title-btn" data-open-slug="${escapeHtml(w.slug)}">${escapeHtml(w.title)}</button>

      <p class="${previewClass}">${escapeHtml(w.content)}</p>

      ${tagsHtml ? `<div class="card-tags">${tagsHtml}</div>` : ''}

      <div class="card-footer">
        <div class="card-reactions">
          <button
            type="button"
            class="reaction-btn"
            data-recommend-id="${w.id}"
            aria-pressed="${w.viewer_recommended ? 'true' : 'false'}"
            aria-label="Recommend ${escapeHtml(w.title)}"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
            </svg>
            <span class="rec-num">${w.recommend_count}</span>
          </button>
          <span class="meta-pill" title="Approved reader reviews">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            </svg>
            ${w.approved_reviews}
          </span>
          ${ratingHtml}
        </div>

        <button type="button" class="btn btn-sm btn-ghost" data-open-slug="${escapeHtml(w.slug)}">Read →</button>
      </div>
    </article>
  `;
}

async function loadWritings(refreshSpotlight = false) {
  const params = new URLSearchParams();
  if (state.category !== 'all') params.set('category', state.category);
  if (state.q) params.set('q', state.q);
  if (state.month) params.set('month', state.month);
  if (state.tag) params.set('tag', state.tag);
  if (state.sort) params.set('sort', state.sort);

  try {
    const data = await apiFetch(`/api/writings?${params.toString()}`);
    const items = data.items || [];

    if (refreshSpotlight && state.category === 'all' && !state.q && !state.month && !state.tag) {
      updateSpotlight(items);
    }

    // Populate archive months once / keep selected
    const prevMonth = state.month;
    monthFilter.innerHTML =
      '<option value="">All dates</option>' +
      (data.months || [])
        .map(
          (m) =>
            `<option value="${escapeHtml(m.month)}" ${m.month === prevMonth ? 'selected' : ''}>${escapeHtml(formatMonthLabel(m.month))} (${m.count})</option>`
        )
        .join('');

    // Populate tags strip
    if (data.tags?.length) {
      tagsStrip.hidden = false;
      tagsStrip.innerHTML =
        '<span class="tags-label">Tags:</span>' +
        data.tags
          .map(
            (t) =>
              `<button type="button" class="tag-chip" data-tag="${escapeHtml(t.name)}" aria-pressed="${state.tag === t.name ? 'true' : 'false'}">#${escapeHtml(t.name)} (${t.count})</button>`
          )
          .join('') +
        (state.tag ? '<button type="button" class="btn btn-sm btn-ghost" id="clear-tag-btn">Clear tag</button>' : '');
    } else {
      tagsStrip.hidden = true;
    }

    writingsCountLabel.textContent = `${items.length} ${items.length === 1 ? 'entry' : 'entries'} shown`;

    if (!items.length) {
      writingsGrid.innerHTML = '';
      writingsEmpty.hidden = false;
    } else {
      writingsEmpty.hidden = true;
      writingsGrid.innerHTML = items.map(renderWritingCard).join('');
    }
  } catch (err) {
    showToast(err.message || 'Could not load writings', 'err');
  }
}

async function openReader(slugOrId, updateUrl = true) {
  try {
    const data = await apiFetch(`/api/writings/${encodeURIComponent(slugOrId)}`);
    const w = data.writing;
    state.currentWriting = w;

    document.getElementById('reader-category-badge').innerHTML =
      `<span class="badge badge-${escapeHtml(w.category)}">${escapeHtml(categoryLabel(w.category))}</span>`;
    document.getElementById('reader-date').textContent = formatDateLong(w.written_date);

    const extraParts = [];
    if (w.mood) extraParts.push(`Mood: ${w.mood}`);
    if (w.language) extraParts.push(w.language);
    if (w.is_featured) extraParts.push('✦ Featured');
    document.getElementById('reader-meta-extra').textContent = extraParts.join(' · ');

    document.getElementById('reader-title').textContent = w.title;

    const contentEl = document.getElementById('reader-content');
    contentEl.textContent = w.content;
    contentEl.className = 'reader-content';
    if (w.category === 'shayari') contentEl.classList.add('is-shayari');
    if (w.script_dir === 'rtl') contentEl.classList.add('rtl-text');
    contentEl.style.setProperty('--reader-font-size', `${state.readerFontSize}rem`);

    const recBtn = document.getElementById('reader-recommend-btn');
    recBtn.setAttribute('aria-pressed', w.viewer_recommended ? 'true' : 'false');
    recBtn.classList.toggle('btn-primary', w.viewer_recommended);
    document.getElementById('reader-recommend-label').textContent = w.viewer_recommended
      ? 'Recommended'
      : 'Recommend';
    document.getElementById('reader-recommend-count').textContent = w.recommend_count;

    document.getElementById('reader-tags').innerHTML = (w.tags || [])
      .map((t) => `<span class="tag-chip" style="cursor:default;">#${escapeHtml(t)}</span>`)
      .join('');

    renderReviews(data.reviews || [], w.avg_rating);

    // Reset review form
    reviewForm.reset();
    setSelectedStar(null);

    if (updateUrl) {
      history.pushState({ post: w.slug }, '', `#/post/${encodeURIComponent(w.slug)}`);
    }

    if (!readerDialog.open) {
      readerDialog.showModal();
    }
    document.getElementById('reader-scroll').scrollTop = 0;
  } catch (err) {
    showToast(err.message || 'Could not open writing', 'err');
  }
}

function renderReviews(reviews, avgRating) {
  const summaryEl = document.getElementById('reader-review-summary');
  const listEl = document.getElementById('reader-review-list');

  if (!reviews.length) {
    summaryEl.textContent = 'No reviews yet — be the first.';
    listEl.innerHTML = '<p class="hint" style="margin:0;">No approved reviews yet.</p>';
    return;
  }

  summaryEl.textContent = `${reviews.length} ${reviews.length === 1 ? 'review' : 'reviews'}${avgRating ? ` · ★ ${avgRating} avg` : ''}`;

  listEl.innerHTML = reviews
    .map(
      (r) => `
      <div class="review-card">
        <div class="review-top">
          <div style="display:flex; align-items:center; gap:0.55rem;">
            <span class="review-author">${escapeHtml(r.author_name)}</span>
            ${r.rating ? `<span class="review-stars" aria-label="${r.rating} out of 5 stars">${starsText(r.rating)}</span>` : ''}
          </div>
          <span class="card-date">${escapeHtml(formatDateShort(r.created_at))}</span>
        </div>
        <p class="review-comment">${escapeHtml(r.comment)}</p>
        ${
          r.operator_reply
            ? `<div class="review-reply"><strong>Operator reply</strong>${escapeHtml(r.operator_reply)}</div>`
            : ''
        }
      </div>
    `
    )
    .join('');
}

function setSelectedStar(val) {
  state.selectedRating = val;
  document.querySelectorAll('#star-picker .star-btn').forEach((btn) => {
    const n = Number(btn.dataset.star);
    btn.classList.toggle('is-active', val !== null && n <= val);
    btn.setAttribute('aria-pressed', val === n ? 'true' : 'false');
  });
  document.getElementById('clear-star-btn').hidden = val === null;
}

async function toggleRecommendWriting(id) {
  try {
    const res = await apiFetch(`/api/writings/${id}/recommend`, { method: 'POST' });

    // Update grid card button if present
    document.querySelectorAll(`[data-recommend-id="${id}"]`).forEach((btn) => {
      btn.setAttribute('aria-pressed', res.recommended ? 'true' : 'false');
      const num = btn.querySelector('.rec-num');
      if (num) num.textContent = res.recommend_count;
    });

    // Update open reader dialog if same writing
    if (state.currentWriting && state.currentWriting.id === id) {
      state.currentWriting.recommend_count = res.recommend_count;
      state.currentWriting.viewer_recommended = res.recommended;
      const recBtn = document.getElementById('reader-recommend-btn');
      recBtn.setAttribute('aria-pressed', res.recommended ? 'true' : 'false');
      recBtn.classList.toggle('btn-primary', res.recommended);
      document.getElementById('reader-recommend-label').textContent = res.recommended
        ? 'Recommended'
        : 'Recommend';
      document.getElementById('reader-recommend-count').textContent = res.recommend_count;
    }

    loadMeta();
  } catch (err) {
    showToast(err.message || 'Could not update recommendation', 'err');
  }
}

function renderRecCard(r) {
  const href = safeUrl(r.link_url);
  return `
    <article class="rec-card">
      <div class="card-meta-top">
        <div style="display:flex; align-items:center; gap:0.4rem;">
          <span class="badge badge-${r.rec_type === 'topic' || r.rec_type === 'prompt' ? 'thought' : r.rec_type === 'book' ? 'shayari' : 'note'}">${escapeHtml(recTypeLabel(r.rec_type))}</span>
          ${r.is_featured ? '<span class="badge badge-featured">✦ Pick</span>' : ''}
        </div>
        <span class="card-date">${escapeHtml(formatDateShort(r.created_at))}</span>
      </div>

      <h3 class="rec-title">${escapeHtml(r.title)}</h3>
      <p class="rec-desc">${escapeHtml(r.description)}</p>

      ${
        href
          ? `<a href="${escapeHtml(href)}" class="rec-ext-link" target="_blank" rel="noopener noreferrer">Open link ↗</a>`
          : ''
      }

      ${
        r.operator_note
          ? `<div class="operator-note"><strong>Operator note</strong>${escapeHtml(r.operator_note)}</div>`
          : ''
      }

      <div class="rec-footer">
        <span>Recommended by <strong style="color:var(--ink-soft);">${escapeHtml(r.suggested_by)}</strong></span>
        <button
          type="button"
          class="reaction-btn"
          data-upvote-rec="${r.id}"
          aria-pressed="${r.viewer_upvoted ? 'true' : 'false'}"
          aria-label="Upvote ${escapeHtml(r.title)}"
        >
          ▲ <span class="rec-upvote-num">${r.upvotes}</span>
        </button>
      </div>
    </article>
  `;
}

async function loadRecommendations() {
  const params = new URLSearchParams();
  if (state.recType !== 'all') params.set('type', state.recType);
  if (state.recQ) params.set('q', state.recQ);
  if (state.recSort) params.set('sort', state.recSort);

  try {
    const data = await apiFetch(`/api/recommendations?${params.toString()}`);
    const items = data.items || [];
    if (!items.length) {
      recsGrid.innerHTML = '';
      recsEmpty.hidden = false;
    } else {
      recsEmpty.hidden = true;
      recsGrid.innerHTML = items.map(renderRecCard).join('');
    }
  } catch (err) {
    showToast(err.message || 'Could not load recommendations', 'err');
  }
}

function wireEvents() {
  // Nav
  document.getElementById('brand-link').addEventListener('click', (e) => {
    e.preventDefault();
    setActiveView('writings');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  navWritings.addEventListener('click', () => setActiveView('writings'));
  navRecs.addEventListener('click', () => setActiveView('recommendations'));
  document.getElementById('hero-browse-btn').addEventListener('click', () => {
    writingsView.scrollIntoView({ behavior: 'smooth' });
  });
  document.getElementById('hero-rec-btn').addEventListener('click', () => recDialog.showModal());
  document.getElementById('open-rec-dialog-btn').addEventListener('click', () => recDialog.showModal());
  document.getElementById('empty-rec-btn').addEventListener('click', () => recDialog.showModal());

  // Footer links
  document.querySelectorAll('[data-footer-cat]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      state.category = a.dataset.footerCat;
      updateCategoryTabUI();
      setActiveView('writings');
      writingsView.scrollIntoView({ behavior: 'smooth' });
    });
  });
  document.getElementById('footer-rec-link').addEventListener('click', (e) => {
    e.preventDefault();
    setActiveView('recommendations');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Category tabs
  document.querySelectorAll('[data-category]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.category = btn.dataset.category;
      updateCategoryTabUI();
      loadWritings();
    });
  });

  // Search / filters
  searchInput.addEventListener(
    'input',
    debounce(() => {
      state.q = searchInput.value.trim();
      loadWritings();
    }, 220)
  );
  monthFilter.addEventListener('change', () => {
    state.month = monthFilter.value;
    loadWritings();
  });
  sortSelect.addEventListener('change', () => {
    state.sort = sortSelect.value;
    loadWritings();
  });

  tagsStrip.addEventListener('click', (e) => {
    const clearBtn = e.target.closest('#clear-tag-btn');
    if (clearBtn) {
      state.tag = '';
      loadWritings();
      return;
    }
    const chip = e.target.closest('[data-tag]');
    if (!chip) return;
    const tag = chip.dataset.tag;
    state.tag = state.tag === tag ? '' : tag;
    loadWritings();
  });

  document.getElementById('clear-filters-btn').addEventListener('click', () => {
    state.category = 'all';
    state.q = '';
    state.month = '';
    state.tag = '';
    searchInput.value = '';
    monthFilter.value = '';
    updateCategoryTabUI();
    loadWritings();
  });

  // Writings grid delegation
  writingsGrid.addEventListener('click', (e) => {
    const recBtn = e.target.closest('[data-recommend-id]');
    if (recBtn) {
      toggleRecommendWriting(Number(recBtn.dataset.recommendId));
      return;
    }
    const openBtn = e.target.closest('[data-open-slug]');
    if (openBtn) {
      openReader(openBtn.dataset.openSlug);
    }
  });

  // Rec filters
  document.querySelectorAll('[data-rec-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.recType = btn.dataset.recType;
      document.querySelectorAll('[data-rec-type]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      loadRecommendations();
    });
  });
  recSearchInput.addEventListener(
    'input',
    debounce(() => {
      state.recQ = recSearchInput.value.trim();
      loadRecommendations();
    }, 220)
  );
  recSortSelect.addEventListener('change', () => {
    state.recSort = recSortSelect.value;
    loadRecommendations();
  });

  recsGrid.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-upvote-rec]');
    if (!btn) return;
    const id = Number(btn.dataset.upvoteRec);
    try {
      const res = await apiFetch(`/api/recommendations/${id}/upvote`, { method: 'POST' });
      btn.setAttribute('aria-pressed', res.upvoted ? 'true' : 'false');
      const num = btn.querySelector('.rec-upvote-num');
      if (num) num.textContent = res.upvotes;
    } catch (err) {
      showToast(err.message || 'Could not update vote', 'err');
    }
  });

  // Reader Dialog Controls
  document.getElementById('reader-close-btn').addEventListener('click', () => readerDialog.close());
  readerDialog.addEventListener('close', () => {
    if (window.location.hash.startsWith('#/post/')) {
      history.pushState({ view: state.view }, '', state.view === 'recommendations' ? '#/recommendations' : '#/');
    }
  });

  document.getElementById('reader-recommend-btn').addEventListener('click', () => {
    if (state.currentWriting) toggleRecommendWriting(state.currentWriting.id);
  });

  document.getElementById('font-smaller-btn').addEventListener('click', () => {
    state.readerFontSize = Math.max(0.9, +(state.readerFontSize - 0.1).toFixed(2));
    document.getElementById('reader-content').style.setProperty('--reader-font-size', `${state.readerFontSize}rem`);
  });
  document.getElementById('font-larger-btn').addEventListener('click', () => {
    state.readerFontSize = Math.min(1.6, +(state.readerFontSize + 0.1).toFixed(2));
    document.getElementById('reader-content').style.setProperty('--reader-font-size', `${state.readerFontSize}rem`);
  });

  document.getElementById('copy-link-btn').addEventListener('click', async () => {
    if (!state.currentWriting) return;
    const url = `${getPublicSiteBase()}/#/post/${encodeURIComponent(state.currentWriting.slug)}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Link copied to clipboard');
    } catch {
      showToast('Copy failed — use the address bar URL', 'err');
    }
  });

  document.getElementById('copy-text-btn').addEventListener('click', async () => {
    if (!state.currentWriting) return;
    const w = state.currentWriting;
    const text = `${w.title} (${formatDateLong(w.written_date)})\n\n${w.content}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Writing text copied');
    } catch {
      showToast('Could not copy text', 'err');
    }
  });

  // Star rating picker
  document.querySelectorAll('#star-picker .star-btn').forEach((btn) => {
    btn.addEventListener('click', () => setSelectedStar(Number(btn.dataset.star)));
  });
  document.getElementById('clear-star-btn').addEventListener('click', () => setSelectedStar(null));

  // Submit Review
  reviewForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.currentWriting) return;
    if (!reviewForm.checkValidity()) {
      reviewForm.reportValidity();
      return;
    }
    const submitBtn = document.getElementById('rev-submit-btn');
    submitBtn.disabled = true;
    try {
      const payload = {
        author_name: document.getElementById('rev-name').value.trim(),
        rating: state.selectedRating,
        comment: document.getElementById('rev-comment').value.trim(),
      };
      const res = await apiFetch(`/api/writings/${state.currentWriting.id}/reviews`, {
        method: 'POST',
        body: payload,
      });
      showToast(res.message);
      reviewForm.reset();
      setSelectedStar(null);
      if (res.status === 'approved') {
        openReader(state.currentWriting.slug, false);
        loadMeta();
        loadWritings();
      }
    } catch (err) {
      showToast(err.message || 'Could not submit review', 'err');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Recommend Something dialog
  document.getElementById('rec-close-btn').addEventListener('click', () => recDialog.close());
  document.getElementById('rec-cancel-btn').addEventListener('click', () => recDialog.close());

  recForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!recForm.checkValidity()) {
      recForm.reportValidity();
      return;
    }
    const submitBtn = document.getElementById('rec-submit-btn');
    submitBtn.disabled = true;
    try {
      const res = await apiFetch('/api/recommendations', {
        method: 'POST',
        body: {
          title: document.getElementById('rec-title').value.trim(),
          rec_type: document.getElementById('rec-type').value,
          suggested_by: document.getElementById('rec-by').value.trim(),
          description: document.getElementById('rec-desc').value.trim(),
          link_url: document.getElementById('rec-url').value.trim(),
        },
      });
      showToast(res.message);
      recForm.reset();
      recDialog.close();
      if (res.status === 'approved') {
        loadMeta();
        if (state.view === 'recommendations') loadRecommendations();
      }
    } catch (err) {
      showToast(err.message || 'Could not submit recommendation', 'err');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Browser back/forward & hash changes
  window.addEventListener('popstate', () => routeFromUrl(false));
  window.addEventListener('hashchange', () => routeFromUrl(false));
}

function updateCategoryTabUI() {
  document.querySelectorAll('[data-category]').forEach((btn) => {
    btn.setAttribute('aria-pressed', btn.dataset.category === state.category ? 'true' : 'false');
  });
}

async function routeFromUrl(refreshSpotlight = true) {
  const hash = window.location.hash || '';
  const path = window.location.pathname || '';
  if (hash === '#/recommendations' || path === '/recommendations') {
    setActiveView('recommendations', false);
    if (readerDialog.open) readerDialog.close();
    return;
  }
  setActiveView('writings', false);
  if (hash.startsWith('#/post/')) {
    const slug = decodeURIComponent(hash.slice('#/post/'.length));
    if (refreshSpotlight) await loadWritings(true);
    openReader(slug, false);
  } else if (path.startsWith('/post/')) {
    const slug = decodeURIComponent(path.slice('/post/'.length));
    if (refreshSpotlight) await loadWritings(true);
    openReader(slug, false);
  } else {
    if (readerDialog.open) readerDialog.close();
    if (refreshSpotlight) await loadWritings(true);
  }
}

// Keep Admin links pointing to the configured remote server when hosted standalone
if (getApiBase()) {
  const adminHref = `${getApiBase()}/admin/`;
  const ha = document.getElementById('header-admin-link');
  const fa = document.getElementById('footer-admin-link');
  if (ha) ha.href = adminHref;
  if (fa) fa.href = adminHref;
}

// Init
initThemeToggle('theme-toggle');
initDialogLightDismissFallback();
initAriaValidationSync();
wireEvents();
loadMeta();
routeFromUrl(true);
