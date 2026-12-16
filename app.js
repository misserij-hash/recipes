(() => {
  'use strict';

  const GITHUB_REPO = 'misserij-hash/recipes';
  const STORAGE_KEYS = {
    favorites: 'recipe-index:favorites:v1',
    checks: 'recipe-index:checks:v1',
    steps: 'recipe-index:steps:v1',
    collapsed: 'recipe-index:collapsed:v1',
    theme: 'recipe-index-theme'
  };

  const FILTER_PILLS = [
    { id: 'All', label: 'All' },
    { id: 'Saved', label: 'Saved', isFav: true },
    { id: 'Quick30', label: '≤ 30m' },
    { id: 'Pasta & Risotto', label: 'Pasta & Risotto' },
    { id: 'Beef', label: 'Beef' },
    { id: 'Pork', label: 'Pork' },
    { id: 'Chicken', label: 'Chicken' },
    { id: 'Seafood', label: 'Seafood' },
    { id: 'Vegetarian', label: 'Vegetarian' },
    { id: 'Asian', label: 'Asian & Curry' },
    { id: 'Sides & Baking', label: 'Sides & Baking' }
  ];

  const state = {
    recipes: [],
    categories: [],
    query: '',
    filter: 'All',
    activeSlug: null,
    mobileTab: 'ingredients',
    scale: 1,
    surpriseActive: false,
    favorites: new Set(),
    collapsedCategories: new Set(),
    checkedIngredients: {},
    doneSteps: {},
    keepAwake: false,
    wakeLock: null
  };

  let toastTimer = null;

  /* ---------------- Storage Helpers ---------------- */

  function loadStorage() {
    try {
      const favs = JSON.parse(localStorage.getItem(STORAGE_KEYS.favorites) || '[]');
      if (Array.isArray(favs)) state.favorites = new Set(favs);
    } catch (_) {}
    try {
      const collapsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.collapsed) || '[]');
      if (Array.isArray(collapsed)) state.collapsedCategories = new Set(collapsed);
    } catch (_) {}
    try {
      const checks = JSON.parse(localStorage.getItem(STORAGE_KEYS.checks) || '{}');
      if (checks && typeof checks === 'object') state.checkedIngredients = checks;
    } catch (_) {}
    try {
      const steps = JSON.parse(localStorage.getItem(STORAGE_KEYS.steps) || '{}');
      if (steps && typeof steps === 'object') state.doneSteps = steps;
    } catch (_) {}
  }

  function saveFavorites() {
    try {
      localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify([...state.favorites]));
    } catch (_) {}
  }

  function saveCollapsed() {
    try {
      localStorage.setItem(STORAGE_KEYS.collapsed, JSON.stringify([...state.collapsedCategories]));
    } catch (_) {}
  }

  function saveChecks() {
    try {
      localStorage.setItem(STORAGE_KEYS.checks, JSON.stringify(state.checkedIngredients));
    } catch (_) {}
  }

  function saveDoneSteps() {
    try {
      localStorage.setItem(STORAGE_KEYS.steps, JSON.stringify(state.doneSteps));
    } catch (_) {}
  }

  /* ---------------- Text & Fraction Utilities ---------------- */

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2300);
  }

  function parseNumberToken(token) {
    const t = token.trim();
    const mixed = t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
    if (mixed) return parseInt(mixed[1], 10) + parseInt(mixed[2], 10) / parseInt(mixed[3], 10);
    const frac = t.match(/^(\d+)\/(\d+)$/);
    if (frac) return parseInt(frac[1], 10) / parseInt(frac[2], 10);
    const num = parseFloat(t);
    return Number.isFinite(num) ? num : null;
  }

  function formatNumber(val) {
    if (!Number.isFinite(val) || val <= 0) return '';
    // Snap cleanly to common culinary fractions (1/8, 1/4, 1/3, 1/2, 2/3, 3/4)
    const whole = Math.floor(val + 1e-6);
    const rem = val - whole;
    const fractions = [
      [0, ''],
      [1 / 8, '⅛'],
      [1 / 4, '¼'],
      [1 / 3, '⅓'],
      [3 / 8, '⅜'],
      [1 / 2, '½'],
      [5 / 8, '⅝'],
      [2 / 3, '⅔'],
      [3 / 4, '¾'],
      [7 / 8, '⅞'],
      [1, '1']
    ];
    let best = fractions[0];
    let minDiff = Infinity;
    for (const f of fractions) {
      const diff = Math.abs(rem - f[0]);
      if (diff < minDiff) {
        minDiff = diff;
        best = f;
      }
    }
    if (minDiff < 0.045) {
      if (best[1] === '1') return String(whole + 1);
      if (whole > 0 && best[1]) return `${whole} ${best[1]}`;
      if (best[1]) return best[1];
      return String(whole);
    }
    const fixed = Math.round(val * 10) / 10;
    return String(fixed).replace(/\.0$/, '');
  }

  function formatInlineMarkup(raw) {
    // 1. Protect markdown links [text](url)
    const linkTokens = [];
    let text = String(raw || '').replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_, label, url) => {
      const idx = linkTokens.length;
      linkTokens.push(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${esc(label)}</a>`);
      return `@@LINK_${idx}@@`;
    });

    text = esc(text);

    // 2. Softly emphasize inline personal notes in {braces} or [brackets]
    text = text.replace(/(\{[^}]+\}|\[[^\]]+\])/g, '<span class="inline-note">$1</span>');

    // 3. Restore links
    text = text.replace(/@@LINK_(\d+)@@/g, (_, idx) => linkTokens[Number(idx)] || '');
    return text;
  }

  function formatIngredientHtml(raw, scale) {
    const str = String(raw || '').trim();
    // Skip scaling when leading pattern is "3 or 4 ..." or "1 (4 oz.) ..."
    const leadingRange = str.match(/^(\d+(?:\.\d+)?)\s*(or|-|–)\s*(\d+(?:\.\d+)?)\b(.*)$/i);
    if (leadingRange) {
      const a = parseFloat(leadingRange[1]);
      const b = parseFloat(leadingRange[3]);
      const lead = scale === 1
        ? `${leadingRange[1]} ${leadingRange[2]} ${leadingRange[3]}`
        : `${formatNumber(a * scale)} ${leadingRange[2]} ${formatNumber(b * scale)}`;
      return `<span class="qty-strong">${esc(lead)}</span>${formatInlineMarkup(leadingRange[4])}`;
    }

    // Match leading mixed fraction, fraction, or decimal (e.g. "1 1/2", "3/4", "10", "4.5")
    const m = str.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(\s*(?:lb|lbs|oz\.?|cups?|tbsp\.?|tsp\.?|tablespoons?|teaspoons?|cloves?|cans?|ears?|jars?|sprigs?|slices?|packets?|fillets?|heads?|sticks?|thumb)\b\.?)?(.*)$/i);
    if (!m) {
      return formatInlineMarkup(str);
    }

    const baseVal = parseNumberToken(m[1]);
    if (baseVal === null) return formatInlineMarkup(str);

    const qtyDisplay = scale === 1 ? formatNumber(baseVal) : formatNumber(baseVal * scale);
    const unitClean = (m[2] || '').trim();
    const restPart = m[3] || '';
    const qtyUnit = unitClean ? `${qtyDisplay} ${unitClean}` : qtyDisplay;
    return `<span class="qty-strong">${esc(qtyUnit)}</span>${formatInlineMarkup(restPart)}`;
  }

  function scaleServesLabel(serves, scale) {
    if (!serves) return '';
    if (scale === 1) return `Serves ${serves}`;
    const range = serves.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (range) {
      return `Serves ${formatNumber(Number(range[1]) * scale)}–${formatNumber(Number(range[2]) * scale)}`;
    }
    const single = parseFloat(serves);
    if (Number.isFinite(single)) {
      return `Serves ${formatNumber(single * scale)}`;
    }
    return `Serves ${serves} (${scale}×)`;
  }

  function primaryTagInfo(recipe) {
    const tags = recipe.tags || [];
    const pick = tags.find((t) => !['Dinner'].includes(t)) || tags[0] || '';
    let tone = 'tone-neutral';
    if (['Quick', 'Easy', 'Vegetarian', 'Salad', 'Light'].includes(pick)) tone = 'tone-sage';
    else if (['Pasta', 'Risotto', 'Curry', 'Burgers', 'Baking', 'Asian'].includes(pick)) tone = 'tone-terra';
    return { label: pick, tone };
  }

  /* ---------------- Filtering & Routing ---------------- */

  function matchesFilter(recipe, filterId) {
    if (filterId === 'All') return true;
    if (filterId === 'Saved') return state.favorites.has(recipe.slug);
    if (filterId === 'Quick30') return typeof recipe.timeMinutes === 'number' && recipe.timeMinutes <= 30;
    if (filterId === 'Pasta & Risotto') return recipe.category === 'Pasta & Risotto';
    if (filterId === 'Sides & Baking') {
      return recipe.category === 'Sides & Snacks' || recipe.category === 'Baking & Sweets';
    }
    return (recipe.tags || []).includes(filterId);
  }

  function getFilteredRecipes() {
    const q = state.query.trim().toLowerCase();
    return state.recipes.filter((r) => {
      if (!matchesFilter(r, state.filter)) return false;
      if (!q) return true;
      const hay = [
        r.title,
        r.category,
        r.equipment,
        r.wine,
        r.wineNote,
        r.sourceLabel,
        ...(r.tags || []),
        ...(r.keyIngredients || []),
        ...(r.ingredients || []),
        ...(r.notes || [])
      ]
        .join(' ')
        .toLowerCase();
      return q.split(/\s+/).every((word) => hay.includes(word));
    });
  }

  function parseHash() {
    const h = window.location.hash || '';
    const m = h.match(/^#\/recipe\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function navigateToRecipe(slug, { surprise = false } = {}) {
    state.surpriseActive = surprise;
    state.mobileTab = 'ingredients';
    state.scale = 1;
    const targetHash = `#/recipe/${encodeURIComponent(slug)}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    } else {
      state.activeSlug = slug;
      render();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function navigateHome() {
    state.surpriseActive = false;
    releaseWakeLock();
    if (window.location.hash) {
      history.pushState(null, '', window.location.pathname + window.location.search);
    }
    state.activeSlug = null;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /* ---------------- Wake Lock & Theme ---------------- */

  async function requestWakeLock() {
    state.keepAwake = true;
    if ('wakeLock' in navigator) {
      try {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => {
          state.wakeLock = null;
        });
        showToast('Screen will stay awake while cooking');
      } catch (_) {
        showToast('Keep Awake on');
      }
    } else {
      showToast('Keep Awake not supported by this browser');
    }
    render();
  }

  async function releaseWakeLock() {
    state.keepAwake = false;
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch (_) {}
      state.wakeLock = null;
    }
  }

  async function toggleWakeLock() {
    if (state.keepAwake) {
      await releaseWakeLock();
      showToast('Screen timeout restored');
      render();
    } else {
      await requestWakeLock();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.keepAwake && !state.wakeLock && 'wakeLock' in navigator) {
      navigator.wakeLock.request('screen').then((s) => { state.wakeLock = s; }).catch(() => {});
    }
  });

  function toggleTheme() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    const next = isDark ? 'light' : 'dark';
    if (next === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    const meta = document.getElementById('meta-theme-color');
    if (meta) meta.setAttribute('content', next === 'dark' ? '#121D26' : '#FFFCF5');
    try {
      localStorage.setItem(STORAGE_KEYS.theme, next);
    } catch (_) {}
    render();
  }

  function categoryKey(name) {
    const low = String(name || '').toLowerCase();
    if (low.includes('pasta')) return 'pasta';
    if (low.includes('main')) return 'mains';
    if (low.includes('curr')) return 'curry';
    if (low.includes('side')) return 'sides';
    if (low.includes('bak') || low.includes('sweet')) return 'sweets';
    return 'pasta';
  }

  /* ---------------- Lightbox ---------------- */

  function openLightbox(src, title) {
    const box = document.getElementById('lightbox');
    const img = document.getElementById('lightbox-img');
    const cap = document.getElementById('lightbox-caption');
    if (!box || !img) return;
    img.src = src;
    img.alt = title;
    if (cap) cap.textContent = title;
    box.hidden = false;
  }

  function closeLightbox() {
    const box = document.getElementById('lightbox');
    if (box) box.hidden = true;
  }

  /* ---------------- Icons (Inline SVG) ---------------- */

  const ICONS = {
    search: '<svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>',
    sparkle: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>',
    starOutline: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    starFilled: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    moon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    sun: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
    back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    share: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>',
    chevron: '<svg class="index-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>'
  };

  /* ---------------- Rendering ---------------- */

  function renderIndexListMarkup(filtered) {
    if (!filtered.length) {
      const emptyMsg = state.filter === 'Saved' && !state.favorites.size
        ? 'Tap the star next to any recipe to bookmark your go-tos here.'
        : 'Try searching a simpler ingredient like “garlic”, “shrimp”, or “rice”.';
      return `
        <div class="empty-state">
          <h2>No matching recipes</h2>
          <p>${esc(emptyMsg)}</p>
          <button type="button" id="empty-reset-btn" class="btn-secondary">Show all ${state.recipes.length} recipes</button>
        </div>`;
    }

    const groups = [];
    const byCat = new Map();
    for (const r of filtered) {
      if (!byCat.has(r.category)) {
        const arr = [];
        byCat.set(r.category, arr);
        groups.push({ name: r.category, items: arr });
      }
      byCat.get(r.category).push(r);
    }

    const forceExpanded = state.query.trim() !== '';

    return `
      <div class="index-sections">
        ${groups.map((g) => {
          const isCollapsed = !forceExpanded && state.collapsedCategories.has(g.name);
          return `
          <section class="index-group ${isCollapsed ? 'is-collapsed' : ''}" data-cat="${categoryKey(g.name)}" aria-label="${esc(g.name)}">
            <button
              type="button"
              class="index-group-toggle"
              data-toggle-cat="${esc(g.name)}"
              aria-expanded="${!isCollapsed}"
            >
              <span class="index-group-heading">
                <span class="cat-dot" aria-hidden="true"></span>
                <h2 class="index-group-title">${esc(g.name)}</h2>
              </span>
              <span class="index-group-meta">
                <span class="index-group-count">${g.items.length}</span>
                ${ICONS.chevron}
              </span>
            </button>
            <ul class="recipe-list" ${isCollapsed ? 'hidden' : ''}>
              ${g.items.map((r) => {
                const saved = state.favorites.has(r.slug);
                const preview = (r.keyIngredients || []).join(' · ');
                return `
                  <li class="recipe-row">
                    <a href="#/recipe/${encodeURIComponent(r.slug)}" class="recipe-row-link" data-open-recipe="${esc(r.slug)}" title="${esc(r.title)}">
                      <div class="recipe-row-top">
                        <span class="recipe-row-title">${esc(r.title)}</span>
                      </div>
                      <p class="recipe-row-ingredients">${esc(preview)}</p>
                    </a>
                    <div class="recipe-row-aside">
                      ${r.timeLabel ? `<span class="time-mono" title="Prep & cook total">${esc(r.timeLabel)}</span>` : ''}
                      <button
                        type="button"
                        class="star-btn ${saved ? 'is-saved' : ''}"
                        data-toggle-fav="${esc(r.slug)}"
                        aria-label="${saved ? 'Remove from saved' : 'Save recipe'}"
                        aria-pressed="${saved}"
                      >${saved ? ICONS.starFilled : ICONS.starOutline}</button>
                    </div>
                  </li>`;
              }).join('')}
            </ul>
          </section>`;
        }).join('')}
      </div>`;
  }

  function renderResultsMetaMarkup(filtered) {
    const isFiltering = state.query.trim() !== '' || state.filter !== 'All';
    if (!isFiltering) return '';
    return `
      <div class="results-meta">
        <span>Showing ${filtered.length} of ${state.recipes.length} recipes</span>
        <button type="button" id="reset-filters-btn" class="results-reset">Reset</button>
      </div>`;
  }

  function renderIndexView() {
    const filtered = getFilteredRecipes();
    const isDark = document.documentElement.dataset.theme === 'dark';

    document.title = 'Recipe Index — Kitchen Reference';

    const pillsHtml = FILTER_PILLS.map((p) => {
      const active = state.filter === p.id;
      const favCount = p.id === 'Saved' && state.favorites.size ? ` (${state.favorites.size})` : '';
      const cls = ['filter-pill', active ? 'is-active' : '', p.isFav ? 'is-fav' : ''].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-filter="${esc(p.id)}" aria-pressed="${active}">
        ${p.isFav ? '★ ' : ''}${esc(p.label)}${favCount}
      </button>`;
    }).join('');

    return `
      <main class="index-wrap">
        <header class="top-header">
          <div class="brand-group">
            <h1 class="brand-title">Recipe Index</h1>
          </div>
          <div class="header-actions">
            <button type="button" id="surprise-btn" class="surprise-btn" title="Pick a random recipe">
              ${ICONS.sparkle}
              <span>Surprise Me</span>
            </button>
            <button type="button" id="theme-btn" class="icon-btn" aria-label="${isDark ? 'Switch to light paper theme' : 'Switch to dark theme'}" title="Toggle theme">
              ${isDark ? ICONS.sun : ICONS.moon}
            </button>
          </div>
        </header>

        <div class="controls-sticky">
          <div class="search-box">
            ${ICONS.search}
            <input
              id="search-input"
              class="search-input"
              type="search"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              placeholder="Search dish, ingredient, or tag…"
              value="${esc(state.query)}"
              aria-label="Search recipes and ingredients"
            />
            <button type="button" id="search-clear" class="search-clear" aria-label="Clear search" ${state.query ? '' : 'hidden'}>✕</button>
          </div>
          <nav class="filter-strip" aria-label="Filter recipes">
            ${pillsHtml}
          </nav>
          <div id="results-meta-slot">${renderResultsMetaMarkup(filtered)}</div>
        </div>

        <div id="index-results">${renderIndexListMarkup(filtered)}</div>

        <footer class="site-footer">
          <span>${state.recipes.length} recipes · Offline ready</span>
          <a href="https://github.com/${GITHUB_REPO}/tree/main/recipes" target="_blank" rel="noopener noreferrer">Add / edit on GitHub ↗</a>
        </footer>
      </main>`;
  }

  function renderDetailView(recipe) {
    const saved = state.favorites.has(recipe.slug);
    const checksMap = state.checkedIngredients[recipe.slug] || {};
    const stepsMap = state.doneSteps[recipe.slug] || {};
    const checkedCount = Object.values(checksMap).filter(Boolean).length;
    const totalSteps = (recipe.sections || []).reduce((acc, s) => acc + s.steps.length, 0);
    const doneStepsCount = Object.values(stepsMap).filter(Boolean).length;

    document.title = `${recipe.title} — Recipe Index`;

    const ingPaneClass = `ingredients-pane ${state.mobileTab === 'ingredients' ? '' : 'pane-hidden-mobile'}`;
    const stepPaneClass = `steps-pane ${state.mobileTab === 'steps' ? '' : 'pane-hidden-mobile'}`;

    const ingredientsHtml = (recipe.ingredients || []).map((line, idx) => {
      const isChecked = !!checksMap[idx];
      return `
        <li class="ingredient-item ${isChecked ? 'is-checked' : ''}" data-check-ing="${idx}" role="checkbox" aria-checked="${isChecked}" tabindex="0">
          <span class="check-box" aria-hidden="true">${isChecked ? '✓' : ''}</span>
          <span class="ingredient-text">${formatIngredientHtml(line, state.scale)}</span>
        </li>`;
    }).join('');

    let globalStepIdx = 0;
    const sectionsHtml = (recipe.sections || []).map((sec) => `
      <section class="step-section">
        ${sec.heading ? `<h3 class="step-section-title">${esc(sec.heading)}</h3>` : ''}
        <ol class="steps-ol">
          ${sec.steps.map((stepText, localIdx) => {
            const key = globalStepIdx++;
            const isDone = !!stepsMap[key];
            return `
              <li class="step-card ${isDone ? 'is-done' : ''}" data-done-step="${key}" role="checkbox" aria-checked="${isDone}" tabindex="0">
                <span class="step-num" aria-hidden="true">${isDone ? '✓' : localIdx + 1}</span>
                <p class="step-text">${formatInlineMarkup(stepText)}</p>
              </li>`;
          }).join('')}
        </ol>
      </section>
    `).join('');

    const sourceHtml = recipe.sourceUrl
      ? `Source: <a href="${esc(recipe.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(recipe.sourceLabel || recipe.sourceUrl)} ↗</a>`
      : recipe.sourceLabel
        ? `Source: ${esc(recipe.sourceLabel)}`
        : '';

    return `
      <header class="detail-topbar">
        <div class="detail-topbar-inner">
          <a href="./" id="back-to-index" class="back-btn">${ICONS.back}<span>Index</span></a>
          <div class="detail-actions">
            <button type="button" id="awake-btn" class="awake-btn ${state.keepAwake ? 'is-on' : ''}" aria-pressed="${state.keepAwake}">
              <span>${state.keepAwake ? '☀ Awake' : '☀ Keep Awake'}</span>
            </button>
            <button type="button" id="share-btn" class="icon-btn" aria-label="Share recipe link" title="Share / copy link">
              ${ICONS.share}
            </button>
            <button type="button" class="icon-btn star-btn ${saved ? 'is-saved' : ''}" data-toggle-fav="${esc(recipe.slug)}" aria-label="${saved ? 'Remove from saved' : 'Save recipe'}" aria-pressed="${saved}" style="margin:0;">
              ${saved ? ICONS.starFilled : ICONS.starOutline}
            </button>
          </div>
        </div>
      </header>

      ${state.surpriseActive ? `
        <div class="surprise-ribbon">
          <div class="surprise-ribbon-inner">
            <span>✦ Tonight’s random pick</span>
            <button type="button" id="surprise-again-btn" class="surprise-ribbon-btn">Roll another</button>
          </div>
        </div>` : ''}

      <article class="detail-wrap">
        ${recipe.image ? `
          <div id="recipe-hero" class="recipe-hero" role="button" tabindex="0" aria-label="Expand recipe photo">
            <img src="./${esc(recipe.image)}" alt="${esc(recipe.title)}" loading="eager" />
            <span class="hero-zoom-hint">Tap to zoom</span>
          </div>` : ''}

        <div class="recipe-header">
          <div class="recipe-kicker" data-cat="${categoryKey(recipe.category)}">${esc(recipe.category)}</div>
          <h1 class="recipe-title">${esc(recipe.title)}</h1>
          <div class="recipe-meta-row">
            ${recipe.timeLabel ? `<span class="meta-chip is-mono">${esc(recipe.timeLabel)} total</span>` : ''}
            ${recipe.serves ? `<span class="meta-chip is-mono">${esc(scaleServesLabel(recipe.serves, state.scale))}</span>` : ''}
            ${(recipe.tags || []).map((t) => `<span class="meta-chip">${esc(t)}</span>`).join('')}
          </div>
        </div>

        ${(recipe.equipment || recipe.wine) ? `
          <div class="detail-callouts">
            ${recipe.equipment ? `
              <div class="equipment-bar">
                <span class="equipment-label">Equipment</span>
                <span class="equipment-text">${esc(recipe.equipment)}</span>
              </div>` : ''}
            ${recipe.wine ? `
              <aside class="wine-card" aria-label="Wine pairing">
                <div class="wine-label-row">
                  <svg class="wine-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M8 22h8"/>
                    <path d="M12 15v7"/>
                    <path d="M7 2h10l-1 7a4 4 0 0 1-8 0L7 2z"/>
                    <path d="M7.6 7h8.8"/>
                  </svg>
                  <span>Wine Pairing</span>
                </div>
                <p class="wine-name">${esc(recipe.wine)}</p>
                ${recipe.wineNote ? `<p class="wine-note">${esc(recipe.wineNote)}</p>` : ''}
              </aside>` : ''}
          </div>` : ''}

        <div class="mobile-tabs" role="tablist" aria-label="Recipe sections">
          <button type="button" role="tab" id="tab-ingredients" class="mobile-tab-btn ${state.mobileTab === 'ingredients' ? 'is-active' : ''}" aria-selected="${state.mobileTab === 'ingredients'}">
            Ingredients (${recipe.ingredients.length})
          </button>
          <button type="button" role="tab" id="tab-steps" class="mobile-tab-btn ${state.mobileTab === 'steps' ? 'is-active' : ''}" aria-selected="${state.mobileTab === 'steps'}">
            Steps (${totalSteps})
          </button>
        </div>

        <div class="detail-grid">
          <section class="${ingPaneClass}" aria-label="Ingredients">
            <div class="pane-header">
              <h2 class="pane-heading">Ingredients</h2>
              <div class="pane-tools">
                ${checkedCount > 0 ? '<button type="button" id="clear-checks-btn" class="reset-link">Clear</button>' : ''}
                <div class="scaler-group" role="group" aria-label="Scale recipe servings">
                  ${[0.5, 1, 2].map((s) => `
                    <button type="button" class="scale-btn ${state.scale === s ? 'is-active' : ''}" data-scale="${s}" aria-pressed="${state.scale === s}">${s}×</button>
                  `).join('')}
                </div>
              </div>
            </div>
            <ul class="ingredients-list">
              ${ingredientsHtml}
            </ul>
          </section>

          <section class="${stepPaneClass}" aria-label="Instructions">
            <div class="pane-header">
              <h2 class="pane-heading">Instructions</h2>
              <div class="pane-tools">
                ${doneStepsCount > 0 ? '<button type="button" id="clear-steps-btn" class="reset-link">Reset steps</button>' : '<span class="serves-mono">Tap step to dim</span>'}
              </div>
            </div>
            <div class="steps-sections">
              ${sectionsHtml}
            </div>
            ${recipe.notes && recipe.notes.length ? `
              <aside class="notes-card" aria-label="Notes">
                <h3 class="notes-heading">Notes</h3>
                <ul class="notes-list">
                  ${recipe.notes.map((n) => `<li>${formatInlineMarkup(n)}</li>`).join('')}
                </ul>
              </aside>` : ''}
          </section>
        </div>

        ${sourceHtml ? `
          <footer class="detail-footer">
            <div>${sourceHtml}</div>
          </footer>` : ''}
      </article>`;
  }

  function render() {
    const app = document.getElementById('app');
    if (!app) return;

    const activeEl = document.activeElement;
    const preserveSearch = activeEl && activeEl.id === 'search-input';
    const selStart = preserveSearch ? activeEl.selectionStart : null;
    const selEnd = preserveSearch ? activeEl.selectionEnd : null;

    if (state.activeSlug) {
      const recipe = state.recipes.find((r) => r.slug === state.activeSlug);
      if (recipe) {
        app.innerHTML = renderDetailView(recipe);
        bindDetailEvents(recipe);
        return;
      }
      state.activeSlug = null;
    }

    app.innerHTML = renderIndexView();
    bindIndexEvents();

    if (preserveSearch) {
      const input = document.getElementById('search-input');
      if (input) {
        input.focus();
        if (selStart !== null) input.setSelectionRange(selStart, selEnd);
      }
    }
  }

  /* ---------------- Event Binding ---------------- */

  function toggleCategory(catName) {
    if (state.collapsedCategories.has(catName)) {
      state.collapsedCategories.delete(catName);
    } else {
      state.collapsedCategories.add(catName);
    }
    saveCollapsed();
    updateIndexResultsInPlace();
  }

  function bindIndexListEvents() {
    const resetBtn = document.getElementById('reset-filters-btn') || document.getElementById('empty-reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        state.query = '';
        state.filter = 'All';
        render();
      });
    }

    document.querySelectorAll('#index-results [data-toggle-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleCategory(btn.dataset.toggleCat);
      });
    });

    document.querySelectorAll('#index-results [data-toggle-fav]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFavorite(btn.dataset.toggleFav);
      });
    });

    document.querySelectorAll('#index-results [data-open-recipe]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigateToRecipe(link.dataset.openRecipe);
      });
    });
  }

  function updateIndexResultsInPlace() {
    const filtered = getFilteredRecipes();
    const metaSlot = document.getElementById('results-meta-slot');
    const resultsEl = document.getElementById('index-results');
    const clearBtn = document.getElementById('search-clear');
    if (clearBtn) clearBtn.hidden = !state.query;
    if (metaSlot) metaSlot.innerHTML = renderResultsMetaMarkup(filtered);
    if (resultsEl) resultsEl.innerHTML = renderIndexListMarkup(filtered);
    bindIndexListEvents();
  }

  function bindIndexEvents() {
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.query = e.target.value;
        updateIndexResultsInPlace();
      });
    }

    const searchClear = document.getElementById('search-clear');
    if (searchClear) {
      searchClear.addEventListener('click', () => {
        state.query = '';
        const inp = document.getElementById('search-input');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        updateIndexResultsInPlace();
      });
    }

    document.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter;
        render();
      });
    });

    const surpriseBtn = document.getElementById('surprise-btn');
    if (surpriseBtn) {
      surpriseBtn.addEventListener('click', pickSurpriseRecipe);
    }

    const themeBtn = document.getElementById('theme-btn');
    if (themeBtn) {
      themeBtn.addEventListener('click', toggleTheme);
    }

    bindIndexListEvents();
  }

  function bindDetailEvents(recipe) {
    const backBtn = document.getElementById('back-to-index');
    if (backBtn) {
      backBtn.addEventListener('click', (e) => {
        e.preventDefault();
        navigateHome();
      });
    }

    const awakeBtn = document.getElementById('awake-btn');
    if (awakeBtn) awakeBtn.addEventListener('click', toggleWakeLock);

    const shareBtn = document.getElementById('share-btn');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        const shareUrl = window.location.href;
        if (navigator.share) {
          try {
            await navigator.share({ title: recipe.title, url: shareUrl });
            return;
          } catch (_) {}
        }
        try {
          await navigator.clipboard.writeText(shareUrl);
          showToast('Recipe link copied');
        } catch (_) {
          showToast('Copy URL from address bar');
        }
      });
    }

    document.querySelectorAll('[data-toggle-fav]').forEach((btn) => {
      btn.addEventListener('click', () => toggleFavorite(btn.dataset.toggleFav));
    });

    const againBtn = document.getElementById('surprise-again-btn');
    if (againBtn) againBtn.addEventListener('click', () => pickSurpriseRecipe(recipe.slug));

    const hero = document.getElementById('recipe-hero');
    if (hero && recipe.image) {
      const open = () => openLightbox(`./${recipe.image}`, recipe.title);
      hero.addEventListener('click', open);
      hero.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      });
    }

    const tabIng = document.getElementById('tab-ingredients');
    const tabSteps = document.getElementById('tab-steps');
    if (tabIng) tabIng.addEventListener('click', () => { state.mobileTab = 'ingredients'; render(); });
    if (tabSteps) tabSteps.addEventListener('click', () => { state.mobileTab = 'steps'; render(); });

    document.querySelectorAll('[data-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scale = parseFloat(btn.dataset.scale) || 1;
        render();
      });
    });

    document.querySelectorAll('[data-check-ing]').forEach((item) => {
      const toggle = () => {
        const idx = item.dataset.checkIng;
        if (!state.checkedIngredients[recipe.slug]) state.checkedIngredients[recipe.slug] = {};
        state.checkedIngredients[recipe.slug][idx] = !state.checkedIngredients[recipe.slug][idx];
        saveChecks();
        render();
      };
      item.addEventListener('click', toggle);
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
    });

    const clearChecks = document.getElementById('clear-checks-btn');
    if (clearChecks) {
      clearChecks.addEventListener('click', () => {
        delete state.checkedIngredients[recipe.slug];
        saveChecks();
        render();
      });
    }

    document.querySelectorAll('[data-done-step]').forEach((card) => {
      const toggle = () => {
        const idx = card.dataset.doneStep;
        if (!state.doneSteps[recipe.slug]) state.doneSteps[recipe.slug] = {};
        state.doneSteps[recipe.slug][idx] = !state.doneSteps[recipe.slug][idx];
        saveDoneSteps();
        render();
      };
      card.addEventListener('click', toggle);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
    });

    const clearSteps = document.getElementById('clear-steps-btn');
    if (clearSteps) {
      clearSteps.addEventListener('click', () => {
        delete state.doneSteps[recipe.slug];
        saveDoneSteps();
        render();
      });
    }
  }

  function toggleFavorite(slug) {
    if (state.favorites.has(slug)) {
      state.favorites.delete(slug);
      showToast('Removed from Saved');
    } else {
      state.favorites.add(slug);
      showToast('Saved to Favorites ★');
    }
    saveFavorites();
    render();
  }

  function pickSurpriseRecipe(excludeSlug) {
    let pool = getFilteredRecipes();
    if (!pool.length) pool = state.recipes;
    if (pool.length > 1 && excludeSlug) {
      pool = pool.filter((r) => r.slug !== excludeSlug);
    }
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    navigateToRecipe(pick.slug, { surprise: true });
  }

  /* ---------------- Global Listeners & Boot ---------------- */

  window.addEventListener('hashchange', () => {
    const slug = parseHash();
    if (!slug) {
      state.surpriseActive = false;
      releaseWakeLock();
    }
    state.activeSlug = slug;
    render();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const box = document.getElementById('lightbox');
      if (box && !box.hidden) {
        closeLightbox();
      }
    }
  });

  const lightbox = document.getElementById('lightbox');
  const lightboxClose = document.getElementById('lightbox-close');
  if (lightbox) {
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) closeLightbox();
    });
  }
  if (lightboxClose) {
    lightboxClose.addEventListener('click', closeLightbox);
  }

  async function init() {
    loadStorage();
    if (document.documentElement.dataset.theme === 'dark') {
      const meta = document.getElementById('meta-theme-color');
      if (meta) meta.setAttribute('content', '#121D26');
    }

    try {
      const resp = await fetch('./data/recipes.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.recipes = data.recipes || [];
      state.categories = data.categories || [];
      state.activeSlug = parseHash();
      render();
    } catch (err) {
      const app = document.getElementById('app');
      if (app) {
        app.innerHTML = `<div class="loading-state">Could not load recipes (${esc(err.message)}).</div>`;
      }
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
