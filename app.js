(() => {
  'use strict';

  const STORAGE_KEYS = {
    favorites: 'recipe-index:favorites:v1',
    checks: 'recipe-index:checks:v1',
    steps: 'recipe-index:steps:v1',
    collapsed: 'recipe-index:collapsed:v1',
    grocery: 'recipe-index:grocery:v1',
    sort: 'recipe-index:sort:v1',
    units: 'recipe-index:units:v1',
    cookLogsCache: 'recipe-index:cook-logs-cache:v1',
    syncedUid: 'recipe-index:synced-uid:v1',
    theme: 'recipe-index-theme'
  };

  const FILTER_PILLS = [
    { id: 'All', label: 'All' },
    { id: 'Saved', label: 'Saved', isFav: true },
    { id: 'Made', label: 'Made', isMade: true },
    { id: 'Quick30', label: '≤ 30m' },
    { id: 'Air Fryer', label: 'Air Fryer' },
    { id: "Trader Joe's", label: "Trader Joe's", isTj: true },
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
    sortMode: 'grouped', // 'grouped' | 'quickest' | 'most-made'
    unitMode: 'us',      // 'us' | 'grams'
    view: 'index',       // 'index' | 'recipe' | 'grocery' | 'history'
    activeSlug: null,
    mobileTab: 'ingredients',
    scale: 1,
    surpriseActive: false,
    showAltImage: false,
    favorites: new Set(),
    collapsedCategories: new Set(),
    checkedIngredients: {},
    doneSteps: {},
    grocery: { items: [], checked: {} },
    timers: [],
    keepAwake: false,
    wakeLock: null,
    // Cloud-synced cook logs, Saved & Grocery List, and Google Sign-In state
    authUser: null,
    authReady: false,
    authBusy: false,
    authFallbackNeeded: false,
    cloudAvailable: true,
    syncFromCache: false,
    syncPending: false,
    syncError: '',
    cookLogs: [],
    cookLogsBySlug: new Map(),
    cookDialog: {
      mode: 'create',
      recipe: null,
      logId: null,
      scale: 1,
      saving: false
    },
    pendingDeleteLog: null
  };

  let cloudSync = null;
  let applyingCloudUserState = false;
  let userStateHydrated = false;
  let pendingLocalUserStateChange = false;
  let toastTimer = null;
  let timerInterval = null;
  let nextTimerId = 1;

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
    try {
      const g = JSON.parse(localStorage.getItem(STORAGE_KEYS.grocery) || '{}');
      if (g && Array.isArray(g.items)) {
        state.grocery = {
          items: g.items.filter((x) => x && typeof x.slug === 'string'),
          checked: g.checked && typeof g.checked === 'object' ? g.checked : {}
        };
      }
    } catch (_) {}
    try {
      const sort = localStorage.getItem(STORAGE_KEYS.sort);
      if (sort === 'grouped' || sort === 'quickest' || sort === 'most-made') {
        state.sortMode = sort;
      }
    } catch (_) {}
    try {
      const units = localStorage.getItem(STORAGE_KEYS.units);
      if (units === 'us' || units === 'grams') {
        state.unitMode = units;
      }
    } catch (_) {}
    try {
      const cached = JSON.parse(localStorage.getItem(STORAGE_KEYS.cookLogsCache) || 'null');
      if (cached && Array.isArray(cached.logs)) {
        state.cookLogs = cached.logs;
        state.syncFromCache = true;
        rebuildCookLogIndex();
      }
    } catch (_) {}
  }

  function saveCookLogsCache(uid, logs) {
    try {
      if (!uid) {
        localStorage.removeItem(STORAGE_KEYS.cookLogsCache);
        return;
      }
      localStorage.setItem(
        STORAGE_KEYS.cookLogsCache,
        JSON.stringify({ uid, logs, savedAt: Date.now() })
      );
    } catch (_) {}
  }

  function clearCookLogsCache() {
    try {
      localStorage.removeItem(STORAGE_KEYS.cookLogsCache);
    } catch (_) {}
  }

  function getSyncedUid() {
    try {
      return localStorage.getItem(STORAGE_KEYS.syncedUid) || '';
    } catch (_) {
      return '';
    }
  }

  function setSyncedUid(uid) {
    try {
      if (uid) localStorage.setItem(STORAGE_KEYS.syncedUid, uid);
      else localStorage.removeItem(STORAGE_KEYS.syncedUid);
    } catch (_) {}
  }

  function syncUserStateToCloud() {
    if (applyingCloudUserState || !state.authUser || !cloudSync || typeof cloudSync.saveUserState !== 'function') {
      return;
    }
    if (!userStateHydrated) {
      pendingLocalUserStateChange = true;
      return;
    }
    cloudSync
      .saveUserState({
        favorites: [...state.favorites],
        grocery: state.grocery
      })
      .catch(() => {});
  }

  function saveFavorites({ skipCloud = false } = {}) {
    try {
      localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify([...state.favorites]));
    } catch (_) {}
    if (!skipCloud) syncUserStateToCloud();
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

  function saveGrocery({ skipCloud = false } = {}) {
    try {
      localStorage.setItem(STORAGE_KEYS.grocery, JSON.stringify(state.grocery));
    } catch (_) {}
    if (!skipCloud) syncUserStateToCloud();
  }

  function saveSort() {
    try {
      localStorage.setItem(STORAGE_KEYS.sort, state.sortMode);
    } catch (_) {}
  }

  function saveUnitMode() {
    try {
      localStorage.setItem(STORAGE_KEYS.units, state.unitMode);
    } catch (_) {}
  }

  /* ---------------- Location-Agnostic Calendar Dates & Cook Log Helpers ---------------- */

  const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function todayIsoDate() {
    if (typeof Temporal !== 'undefined' && Temporal.Now && typeof Temporal.Now.plainDateISO === 'function') {
      try {
        return Temporal.Now.plainDateISO().toString();
      } catch (_) {}
    }
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function compareIsoDatesDesc(a, b) {
    const sa = String(a || '');
    const sb = String(b || '');
    if (sa === sb) return 0;
    if (typeof Temporal !== 'undefined' && Temporal.PlainDate && sa && sb) {
      try {
        return Temporal.PlainDate.compare(
          Temporal.PlainDate.from(sb),
          Temporal.PlainDate.from(sa)
        );
      } catch (_) {}
    }
    return sb.localeCompare(sa);
  }

  function formatCookDate(iso, { short = false } = {}) {
    const str = String(iso || '').trim();
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return str;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const currentYear = Number(todayIsoDate().slice(0, 4));
    const omitYear = short && year === currentYear;

    if (typeof Temporal !== 'undefined' && Temporal.PlainDate) {
      try {
        const pd = Temporal.PlainDate.from(str);
        return pd.toLocaleString(
          undefined,
          omitYear
            ? { month: 'short', day: 'numeric' }
            : { month: 'short', day: 'numeric', year: 'numeric' }
        );
      } catch (_) {}
    }

    const monthName = SHORT_MONTHS[month - 1] || m[2];
    return omitYear ? `${monthName} ${day}` : `${monthName} ${day}, ${year}`;
  }

  function formatMonthHeading(iso) {
    const str = String(iso || '').trim();
    const m = str.match(/^(\d{4})-(\d{2})/);
    if (!m) return 'Other';
    const year = Number(m[1]);
    const month = Number(m[2]);
    const monthName = LONG_MONTHS[month - 1] || m[2];
    return `${monthName} ${year}`;
  }

  function rebuildCookLogIndex() {
    const bySlug = new Map();
    for (const log of state.cookLogs) {
      if (!log || typeof log.recipeSlug !== 'string') continue;
      if (!bySlug.has(log.recipeSlug)) bySlug.set(log.recipeSlug, []);
      bySlug.get(log.recipeSlug).push(log);
    }
    for (const list of bySlug.values()) {
      list.sort((a, b) => {
        const dateCmp = compareIsoDatesDesc(a.cookedOn, b.cookedOn);
        if (dateCmp !== 0) return dateCmp;
        return (b.createdAtMs || 0) - (a.createdAtMs || 0);
      });
    }
    state.cookLogsBySlug = bySlug;
  }

  function getRecipeCookLogs(slug) {
    return state.cookLogsBySlug.get(slug) || [];
  }

  function getRecipeCookCount(slug) {
    return getRecipeCookLogs(slug).length;
  }

  function getRecipeLastCooked(slug) {
    const logs = getRecipeCookLogs(slug);
    return logs.length ? logs[0].cookedOn : '';
  }

  function getCookLogStats() {
    let madeRecipes = 0;
    for (const r of state.recipes) {
      if (getRecipeCookCount(r.slug) > 0) madeRecipes++;
    }
    return {
      totalCooks: state.cookLogs.length,
      madeRecipes
    };
  }

  function getStandaloneSignInUrl() {
    if (cloudSync && typeof cloudSync.getStandaloneSignInUrl === 'function') {
      return cloudSync.getStandaloneSignInUrl();
    }
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') url.hostname = 'localhost';
    return url.toString();
  }

  function isEmbeddedWebview() {
    if (cloudSync && typeof cloudSync.isEmbeddedContext === 'function') {
      return cloudSync.isEmbeddedContext();
    }
    try {
      return window.self !== window.top;
    } catch (_) {
      return true;
    }
  }

  /* ---------------- Text, Fraction & Step Formatting ---------------- */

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
    }, 2400);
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
    const linkTokens = [];
    let text = String(raw || '').replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_, label, url) => {
      const idx = linkTokens.length;
      linkTokens.push(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${esc(label)}</a>`);
      return `@@LINK_${idx}@@`;
    });

    text = esc(text);
    text = text.replace(
      /\s*\[TJs\]/g,
      '<span class="tj-badge" title="Trader Joe’s specialty item"><span aria-hidden="true">TJs</span><span class="visually-hidden"> (Trader Joe’s specialty item)</span></span>'
    );
    text = text.replace(/(\{[^}]+\}|\[[^\]]+\])/g, '<span class="inline-note">$1</span>');
    text = text.replace(/@@LINK_(\d+)@@/g, (_, idx) => linkTokens[Number(idx)] || '');
    return text;
  }

  function formatStepHtml(raw, sectionHeading) {
    const baseHtml = formatInlineMarkup(raw);
    const durationRe = /(~?\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(?:ish\s*)?(minutes?|mins?|min|seconds?|secs?|sec|hours?|hrs?|hr)\b/gi;
    // Only process text chunks outside HTML tags
    return baseHtml
      .split(/(<[^>]+>)/g)
      .map((part) => {
        if (part.startsWith('<')) return part;
        return part.replace(durationRe, (fullMatch, lowStr, highStr, unitStr) => {
          const low = parseFloat(lowStr.replace('~', ''));
          if (!Number.isFinite(low) || low <= 0) return fullMatch;
          const unit = unitStr.toLowerCase();
          let multiplier = 60;
          if (unit.startsWith('sec')) multiplier = 1;
          else if (unit.startsWith('h')) multiplier = 3600;
          const secs = Math.round(low * multiplier);
          if (secs < 10 || secs > 4 * 3600) return fullMatch;
          const labelPrefix = sectionHeading ? `${sectionHeading} · ` : '';
          const cleanDisplay = fullMatch.replace(/(\d)(min|sec|hr)/i, '$1 $2');
          const timerLabel = `${labelPrefix}${cleanDisplay}`;
          return `<button type="button" class="inline-timer-chip" data-start-timer-sec="${secs}" data-start-timer-label="${esc(timerLabel)}" title="Start ${esc(cleanDisplay)} timer">⏱ ${cleanDisplay}</button>`;
        });
      })
      .join('');
  }

  /* ---------------- Culinary US → Grams Converter ---------------- */

  const GRAMS_PER_CUP_RULES = [
    // Sugars & syrups
    [/\b(?:hot\s+)?honey\b|\bmaple\s+syrup\b|\bagave\b/i, 340],
    [/\bbrown\s+sugar\b/i, 213],
    [/\b(?:powdered|confectioners'?|icing)\s+sugar\b/i, 120],
    [/\bsugar\b/i, 200],

    // Fats & oils
    [/\bbutter\b/i, 227],
    [/\bchili\s+onion\b|\bchili\s+crisp\b|\bchili\s+oil\b/i, 240],
    [/\boil\b/i, 216],

    // Dairy, sauces & condiments
    [/\b(?:heavy|whipping|coconut)\s+cream\b|\bheavy\s+whipping\s+cream\b/i, 238],
    [/\bsour\s+cream\b|\byogurt\b|\btzatziki\b/i, 230],
    [/\bmayonnaise\b|\bmayo\b/i, 225],
    [/\bketchup\b/i, 270],
    [/\bgochujang\b/i, 288],
    [/\btomato\s+paste\b|\bcurry\s+paste\b|\bszechuan\s+paste\b|\bchili\s+paste\b|\bsambal\b|\bmiso\b/i, 260],
    [/\bdijon\b|\bmustard\b/i, 240],
    [/\bsoy\s+sauce\b|\bsweet\s+soy\b|\btamari\b/i, 255],
    [/\bbalsamic\b/i, 255],
    [/\bvinegar\b|\bhot\s+sauce\b|\bsriracha\b|\bworcestershire\b/i, 240],
    [/\bvodka\b/i, 225],
    [/\bwine\b/i, 235],
    [/\bvanilla\b/i, 208],
    [/\bcoconut\s+milk\b|\bstock\b|\bbroth\b|\bwater\b|\bmilk\b/i, 240],

    // Flours, starches, breadcrumbs & grains
    [/\bpanko\b|\bbreadcrumbs?\b/i, 60],
    [/\bflour\b/i, 120],
    [/\bcornstarch\b/i, 128],
    [/\barborio\b/i, 200],
    [/\brice\b/i, 185],
    [/\boats\b/i, 90],

    // Cheeses
    [/\bparmesan\b|\bparmigiano\b|\bparmegiano\b|\bpecorino\b/i, 100],
    [/\bcheddar\b|\bmozzarella\b|\bmozz\b|\bgruy[eè]re\b|\bswiss\b|\bcheese\b/i, 113],

    // Nuts, seeds, capers & dried fruit
    [/\bshredded\s+coconut\b|\bcoconut\s+flakes\b/i, 85],
    [/\bpine\s+nuts?\b/i, 135],
    [/\bpeanuts?\b|\bcashews?\b|\bhazelnuts?\b|\balmonds?\b|\bwalnuts?\b|\bpecans?\b/i, 140],
    [/\braisins?\b|\bdried\s+apricots?\b|\bcranberries\b/i, 145],
    [/\bcapers\b/i, 135],

    // Salts, leaveners & spices (check garlic powder before garlic!)
    [/\bbaking\s+soda\b/i, 221],
    [/\bbaking\s+powder\b/i, 192],
    [/\bkosher\s+salt\b/i, 144],
    [/\bsalt\b/i, 288],
    [/\bgarlic\s+powder\b|\bonion\s+powder\b/i, 144],
    [/\bred\s+pepper\s+flakes?\b|\bcrushed\s+red\s+pepper\b/i, 86],
    [/\bblack\s+pepper\b|\bground\s+pepper\b|\bpeppercorns?\b/i, 110],
    [/\bdried\s+(?:oregano|rosemary|thyme|basil)\b|\bitalian\s+seasoning\b/i, 48],
    [/\bcumin\b|\bpaprika\b|\bchili\s+powder\b|\bturmeric\b|\bcinnamon\b|\bginger\b|\bold\s+bay\b|\bseasoning\b|\bspice\b/i, 120],

    // Produce (volume-measured)
    [/\bbroccoli\b/i, 90],
    [/\bspinach\b|\barugula\b|\blettuce\b|\bkale\b/i, 30],
    [/\bparsley\b|\bcilantro\b|\bbasil\b|\btarragon\b|\bchives\b|\bdill\b|\bmint\b/i, 40],
    [/\b(?:grape|cherry)\s+tomatoes?\b/i, 150],
    [/\btomato(?:es)?\b/i, 180],
    [/\bonion\b|\bshallot\b|\broasted\s+red\s+peppers?\b|\bbell\s+peppers?\b/i, 160],
    [/\bcorn\b/i, 165],
    [/\bgarlic\b/i, 136]
  ];

  function stripParentheticals(text) {
    return String(text || '').replace(/\([^)]*\)|\{[^}]*\}/g, ' ');
  }

  function matchDensityRule(text) {
    for (const [re, gPerCup] of GRAMS_PER_CUP_RULES) {
      if (re.test(text)) return gPerCup;
    }
    return null;
  }

  function getGramsPerCup(context) {
    const primary = stripParentheticals(context);
    const primaryHit = matchDensityRule(primary);
    if (primaryHit !== null) return primaryHit;
    const fullHit = matchDensityRule(String(context || ''));
    return fullHit !== null ? fullHit : 240;
  }

  function hasSpecificDensityMatch(context) {
    return matchDensityRule(String(context || '')) !== null;
  }

  function formatGramsValue(grams) {
    if (!Number.isFinite(grams) || grams <= 0) return '';
    let rounded;
    if (grams < 1) {
      rounded = Math.max(0.1, Math.round(grams * 10) / 10);
    } else if (grams < 10) {
      rounded = Math.round(grams * 2) / 2;
    } else {
      rounded = Math.round(grams);
    }
    return String(rounded).replace(/\.0$/, '');
  }

  function formatGrams(grams) {
    const v = formatGramsValue(grams);
    return v ? `${v} g` : '';
  }

  function unitToGrams(value, unitRaw, context) {
    if (!Number.isFinite(value) || value <= 0) return null;
    const u = String(unitRaw || '').trim().toLowerCase().replace(/\.$/, '');
    if (!u) return null;
    if (u === 'lb' || u === 'lbs' || u === 'pound' || u === 'pounds') return value * 453.592;
    if (u === 'oz') return value * 28.3495;
    if ((u === 'stick' || u === 'sticks') && /\bbutter\b/i.test(String(context || ''))) return value * 113.4;
    if (u === 'cup' || u === 'cups') return value * getGramsPerCup(context);
    if (u === 'pint' || u === 'pints') return value * 2 * getGramsPerCup(context);
    if (u === 'tbsp' || u === 'tbp' || u === 'tablespoon' || u === 'tablespoons') {
      return value * (getGramsPerCup(context) / 16);
    }
    if (u === 'tsp' || u === 'teaspoon' || u === 'teaspoons') {
      return value * (getGramsPerCup(context) / 48);
    }
    return null;
  }

  const INLINE_UNIT_PATTERN = '(?:lbs?|pounds?|oz\\.?|cups?|pints?|tbsp\\.?|tbp|tablespoons?|teaspoons?|tsp\\.?)';
  const NUM_TOKEN_PATTERN = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?)';

  function convertInlineUnitsInText(text, fallbackContext, { scale = 1, scaleInline = true } = {}) {
    if (!text) return '';
    // Protect markdown links so URLs are never altered
    const links = [];
    let safe = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (m) => {
      const idx = links.length;
      links.push(m);
      return `@@MDLINK_${idx}@@`;
    });

    const extractLocalAfter = (wholeStr, endPos) => {
      const slice = wholeStr.slice(endPos, endPos + 50);
      return slice.split(/\)|\bfor\b|\bto\s+serve\b/i)[0] || '';
    };

    // 1. Inline range with unit, e.g. "1 1/2 to 2 teaspoons per ramekin"
    const rangeRe = new RegExp(
      `(${NUM_TOKEN_PATTERN})\\s*(?:-|–|to)\\s*(${NUM_TOKEN_PATTERN})\\s*(${INLINE_UNIT_PATTERN})(?![a-zA-Z])`,
      'gi'
    );
    safe = safe.replace(rangeRe, (full, aStr, bStr, unitStr, offset, wholeStr) => {
      const a = parseNumberToken(aStr);
      const b = parseNumberToken(bStr);
      if (a === null || b === null) return full;
      const after = extractLocalAfter(wholeStr, offset + full.length);
      const isPerServing = /^\s*per\b/i.test(after);
      const factor = scaleInline && !isPerServing ? scale : 1;
      const ctx = hasSpecificDensityMatch(after) ? after : fallbackContext;
      const ga = unitToGrams(a * factor, unitStr, ctx);
      const gb = unitToGrams(b * factor, unitStr, ctx);
      if (ga === null || gb === null) return full;
      return `${formatGramsValue(ga)}–${formatGrams(gb)}`;
    });

    // 2. Single inline measurement with unit, e.g. "(4 oz.)", "(5.5oz)", "(4 tbsp + 2 tbsp)", "plus 1 tablespoon", "or 3 teaspoons baking powder"
    const singleRe = new RegExp(
      `(${NUM_TOKEN_PATTERN})\\s*(${INLINE_UNIT_PATTERN})(?![a-zA-Z])`,
      'gi'
    );
    safe = safe.replace(singleRe, (full, numStr, unitStr, offset, wholeStr) => {
      const val = parseNumberToken(numStr);
      if (val === null) return full;
      const before = wholeStr.slice(Math.max(0, offset - 25), offset);
      const rawAfter = wholeStr.slice(offset + full.length, offset + full.length + 50);
      const after = extractLocalAfter(wholeStr, offset + full.length);
      const isEachWeight = /\beach\b/i.test(rawAfter);
      const isPerServing = /^\s*per\b/i.test(after);
      const isSubstituteOrEquiv = /\b(?:divided|plus|or|sub|about)\b|\+/i.test(before);
      const factor = (scaleInline || isSubstituteOrEquiv) && !isEachWeight && !isPerServing ? scale : 1;
      const ctx = hasSpecificDensityMatch(after) ? after : fallbackContext;
      const grams = unitToGrams(val * factor, unitStr, ctx);
      if (grams === null) return full;
      return formatGrams(grams);
    });

    return safe.replace(/@@MDLINK_(\d+)@@/g, (_, idx) => links[Number(idx)] || '');
  }

  function cleanRedundantUsParens(rest) {
    // Strip parentheticals that merely restate the leading weight/volume in another US unit, e.g. "(1/2 lb)", "(2 oz)", "(8tbsp)", "(3-4 cups)", "(whole stick)"
    return rest.replace(
      /\s*\(\s*(?:whole\s+stick|(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?))?\s*(?:lbs?|oz\.?|tbsp\.?|tsp\.?|cups?|sticks?))\s*\)/gi,
      ''
    );
  }

  function formatIngredientParts(raw, scale, unitMode = state.unitMode) {
    const str = String(raw || '').trim();
    const useGrams = unitMode === 'grams';

    // Leading range WITH optional unit: e.g. "1.5-2 tbsp Crunchy Chili Onion" or "3 or 4 overripe bananas"
    const leadingRangeRe = new RegExp(
      `^(${NUM_TOKEN_PATTERN})\\s*(or|-|–|to)\\s*(${NUM_TOKEN_PATTERN})(?:\\s*(${INLINE_UNIT_PATTERN})(?![a-zA-Z]))?(.*)$`,
      'i'
    );
    const leadingRange = str.match(leadingRangeRe);
    if (leadingRange) {
      const a = parseNumberToken(leadingRange[1]);
      const sep = leadingRange[2];
      const b = parseNumberToken(leadingRange[3]);
      const unitRaw = (leadingRange[4] || '').trim();
      const restRaw = leadingRange[5] || '';
      if (a !== null && b !== null) {
        if (useGrams && unitRaw) {
          const ga = unitToGrams(a * scale, unitRaw, restRaw);
          const gb = unitToGrams(b * scale, unitRaw, restRaw);
          if (ga !== null && gb !== null) {
            const origLead = scale === 1
              ? `${leadingRange[1]}–${leadingRange[3]} ${unitRaw}`
              : `${formatNumber(a * scale)}–${formatNumber(b * scale)} ${unitRaw}`;
            const cleanRest = convertInlineUnitsInText(cleanRedundantUsParens(restRaw), restRaw, { scale, scaleInline: true });
            return {
              qty: `${formatGramsValue(ga)}–${formatGrams(gb)}`,
              rest: cleanRest,
              origTip: origLead
            };
          }
        }
        const leadNum = scale === 1
          ? `${leadingRange[1]} ${sep} ${leadingRange[3]}`
          : `${formatNumber(a * scale)} ${sep} ${formatNumber(b * scale)}`;
        const qtyUnit = unitRaw ? `${leadNum} ${unitRaw}` : leadNum;
        const restOut = useGrams
          ? convertInlineUnitsInText(restRaw, restRaw, { scale, scaleInline: false })
          : restRaw;
        return { qty: qtyUnit, rest: restOut, origTip: '' };
      }
    }

    // Leading single quantity + optional unit (supports no-space units like "8oz", "1lb", "3/4cup", plus "pound", "tbp", "pint")
    const leadingSingleRe = new RegExp(
      `^(${NUM_TOKEN_PATTERN})(\\s*(?:lb|lbs|pounds?|oz\\.?|cups?|pints?|tbsp\\.?|tbp|tsp\\.?|tablespoons?|teaspoons?|cloves?|cans?|ears?|jars?|sprigs?|slices?|packets?|fillets?|heads?|sticks?|thumb|pinch(?:es)?|links?|pouches?|packages?|tubes?)\\b\\.?)?(.*)$`,
      'i'
    );
    const m = str.match(leadingSingleRe);
    if (!m) {
      const restOut = useGrams ? convertInlineUnitsInText(str, str, { scale, scaleInline: true }) : str;
      return { qty: '', rest: restOut, origTip: '' };
    }

    const baseVal = parseNumberToken(m[1]);
    if (baseVal === null) {
      return { qty: '', rest: str, origTip: '' };
    }

    const unitClean = (m[2] || '').trim();
    const restPart = m[3] || '';
    const scaledVal = baseVal * scale;
    const usQtyDisplay = scale === 1 ? formatNumber(baseVal) : formatNumber(scaledVal);
    const usQtyUnit = unitClean ? `${usQtyDisplay} ${unitClean}` : usQtyDisplay;

    if (useGrams && unitClean) {
      const grams = unitToGrams(scaledVal, unitClean, restPart);
      if (grams !== null) {
        const cleanedRest = cleanRedundantUsParens(restPart);
        const convertedRest = convertInlineUnitsInText(cleanedRest, restPart, { scale, scaleInline: true });
        return {
          qty: formatGrams(grams),
          rest: convertedRest,
          origTip: usQtyUnit
        };
      }
    }

    // Count-based leading item (e.g. "1 (4 oz.) bar...", "1 can (5.5oz)...", "2 salmon fillets (about 6 oz each)", "12 cloves garlic (about 1/3 cup)")
    const convertedRest = useGrams
      ? convertInlineUnitsInText(restPart, restPart, { scale, scaleInline: false })
      : restPart;
    return { qty: usQtyUnit, rest: convertedRest, origTip: '' };
  }

  function formatIngredientPlain(raw, scale, unitMode = state.unitMode) {
    const plainRaw = String(raw || '').trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    const { qty, rest } = formatIngredientParts(plainRaw, scale, unitMode);
    return qty ? `${qty}${rest}` : rest;
  }

  function formatIngredientHtml(raw, scale, unitMode = state.unitMode) {
    const { qty, rest, origTip } = formatIngredientParts(raw, scale, unitMode);
    if (!qty) return formatInlineMarkup(rest);
    const titleAttr = origTip ? ` title="Original: ${esc(origTip)}"` : '';
    return `<span class="qty-strong"${titleAttr}>${esc(qty)}</span>${formatInlineMarkup(rest)}`;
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

  function categoryKey(name) {
    const low = String(name || '').toLowerCase();
    if (low.includes('pasta')) return 'pasta';
    if (low.includes('main')) return 'mains';
    if (low.includes('curr')) return 'curry';
    if (low.includes('side')) return 'sides';
    if (low.includes('bak') || low.includes('sweet')) return 'sweets';
    return 'pasta';
  }

  /* ---------------- Cooking Timers Engine ---------------- */

  function formatCountdown(secs) {
    const s = Math.max(0, Math.ceil(secs));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const mm = String(mins).padStart(2, '0');
    const ss = String(rem).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const t = ctx.currentTime + i * 0.16;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.exponentialRampToValueAtTime(0.18, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.45);
      });
    } catch (_) {}
    try {
      if (navigator.vibrate) navigator.vibrate([180, 100, 180]);
    } catch (_) {}
  }

  function startTimer(seconds, label) {
    if (state.timers.length >= 3) {
      state.timers.shift();
    }
    const id = nextTimerId++;
    state.timers.push({
      id,
      label: label || 'Kitchen Timer',
      totalSeconds: seconds,
      remainingSeconds: seconds,
      endAt: Date.now() + seconds * 1000,
      running: true,
      done: false
    });
    ensureTimerLoop();
    renderTimers();
    showToast(`Timer started · ${formatCountdown(seconds)}`);
  }

  function ensureTimerLoop() {
    if (timerInterval) return;
    timerInterval = setInterval(() => {
      if (!state.timers.length) {
        clearInterval(timerInterval);
        timerInterval = null;
        return;
      }
      const now = Date.now();
      let changed = false;
      for (const t of state.timers) {
        if (!t.running || t.done) continue;
        const left = Math.max(0, Math.ceil((t.endAt - now) / 1000));
        if (left !== t.remainingSeconds) {
          t.remainingSeconds = left;
          changed = true;
        }
        if (left <= 0) {
          t.remainingSeconds = 0;
          t.running = false;
          t.done = true;
          changed = true;
          playChime();
          showToast(`Timer done: ${t.label}`);
        }
      }
      if (changed) renderTimers();
    }, 350);
  }

  function toggleTimerRunning(id) {
    const t = state.timers.find((x) => x.id === id);
    if (!t) return;
    if (t.done) {
      t.remainingSeconds = t.totalSeconds;
      t.done = false;
      t.running = true;
      t.endAt = Date.now() + t.remainingSeconds * 1000;
    } else if (t.running) {
      t.remainingSeconds = Math.max(0, Math.ceil((t.endAt - Date.now()) / 1000));
      t.running = false;
    } else {
      t.running = true;
      t.endAt = Date.now() + t.remainingSeconds * 1000;
    }
    ensureTimerLoop();
    renderTimers();
  }

  function addMinuteToTimer(id) {
    const t = state.timers.find((x) => x.id === id);
    if (!t) return;
    t.done = false;
    t.remainingSeconds += 60;
    t.totalSeconds = Math.max(t.totalSeconds, t.remainingSeconds);
    if (t.running) {
      t.endAt = Date.now() + t.remainingSeconds * 1000;
    }
    ensureTimerLoop();
    renderTimers();
  }

  function resetTimer(id) {
    const t = state.timers.find((x) => x.id === id);
    if (!t) return;
    t.done = false;
    t.running = false;
    t.remainingSeconds = t.totalSeconds;
    renderTimers();
  }

  function dismissTimer(id) {
    state.timers = state.timers.filter((x) => x.id !== id);
    if (!state.timers.length && timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    renderTimers();
  }

  function renderTimers() {
    const dock = document.getElementById('timer-dock');
    if (!dock) return;
    if (!state.timers.length) {
      dock.hidden = true;
      dock.innerHTML = '';
      document.body.classList.remove('has-timers');
      return;
    }
    document.body.classList.add('has-timers');
    dock.hidden = false;
    dock.innerHTML = state.timers
      .map((t) => `
        <div class="timer-card ${t.done ? 'is-done' : ''}" data-timer-id="${t.id}">
          <div class="timer-info">
            <div class="timer-label">${esc(t.label)}</div>
            <div class="timer-readout">${t.done ? 'Done!' : formatCountdown(t.remainingSeconds)}</div>
          </div>
          <div class="timer-controls">
            <button type="button" class="timer-btn is-primary" data-timer-toggle="${t.id}" aria-label="${t.running ? 'Pause timer' : 'Start timer'}">
              ${t.done ? '↺' : t.running ? '⏸' : '▶'}
            </button>
            <button type="button" class="timer-btn" data-timer-add="${t.id}" aria-label="Add 1 minute">+1m</button>
            ${!t.done ? `<button type="button" class="timer-btn" data-timer-reset="${t.id}" aria-label="Reset timer">↺</button>` : ''}
            <button type="button" class="timer-btn" data-timer-dismiss="${t.id}" aria-label="Dismiss timer">✕</button>
          </div>
        </div>
      `)
      .join('');

    dock.querySelectorAll('[data-timer-toggle]').forEach((b) => {
      b.addEventListener('click', () => toggleTimerRunning(Number(b.dataset.timerToggle)));
    });
    dock.querySelectorAll('[data-timer-add]').forEach((b) => {
      b.addEventListener('click', () => addMinuteToTimer(Number(b.dataset.timerAdd)));
    });
    dock.querySelectorAll('[data-timer-reset]').forEach((b) => {
      b.addEventListener('click', () => resetTimer(Number(b.dataset.timerReset)));
    });
    dock.querySelectorAll('[data-timer-dismiss]').forEach((b) => {
      b.addEventListener('click', () => dismissTimer(Number(b.dataset.timerDismiss)));
    });
  }

  /* ---------------- Grocery List Helpers ---------------- */

  function getGroceryEntry(slug) {
    return state.grocery.items.find((x) => x.slug === slug) || null;
  }

  function addOrUpdateGrocery(slug, scale) {
    const existing = getGroceryEntry(slug);
    if (existing) {
      existing.scale = scale;
      showToast(`Updated Grocery List (${scale}×)`);
    } else {
      state.grocery.items.push({ slug, scale });
      showToast('Added to Grocery List');
    }
    saveGrocery();
    render();
  }

  function removeFromGrocery(slug) {
    state.grocery.items = state.grocery.items.filter((x) => x.slug !== slug);
    Object.keys(state.grocery.checked).forEach((k) => {
      if (k.startsWith(`${slug}:`)) delete state.grocery.checked[k];
    });
    saveGrocery();
    showToast('Removed from Grocery List');
    render();
  }

  function toggleGroceryItemCheck(slug, idx) {
    const key = `${slug}:${idx}`;
    state.grocery.checked[key] = !state.grocery.checked[key];
    saveGrocery();
    render();
  }

  function clearCheckedGrocery() {
    state.grocery.checked = {};
    saveGrocery();
    render();
  }

  function clearAllGrocery() {
    state.grocery = { items: [], checked: {} };
    saveGrocery();
    showToast('Grocery list cleared');
    render();
  }

  async function copyGroceryListText() {
    const lines = [];
    for (const entry of state.grocery.items) {
      const recipe = state.recipes.find((r) => r.slug === entry.slug);
      if (!recipe) continue;
      const scaleTag = entry.scale !== 1 ? ` (${entry.scale}×)` : '';
      lines.push(`${recipe.title}${scaleTag}`);
      (recipe.ingredients || []).forEach((ing, idx) => {
        const done = !!state.grocery.checked[`${entry.slug}:${idx}`];
        lines.push(`${done ? '[x]' : '[ ]'} ${formatIngredientPlain(ing, entry.scale)}`);
      });
      lines.push('');
    }
    const text = lines.join('\n').trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Grocery list copied');
    } catch (_) {
      showToast('Could not access clipboard');
    }
  }

  /* ---------------- Filtering & Routing ---------------- */

  function matchesFilter(recipe, filterId) {
    if (filterId === 'All') return true;
    if (filterId === 'Saved') return state.favorites.has(recipe.slug);
    if (filterId === 'Made') return getRecipeCookCount(recipe.slug) > 0;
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
      const cookNotes = getRecipeCookLogs(r.slug).map((l) => l.note || '');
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
        ...(r.notes || []),
        ...cookNotes
      ]
        .join(' ')
        .toLowerCase();
      return q.split(/\s+/).every((word) => hay.includes(word));
    });
  }

  function applyRouteFromHash() {
    const prevSlug = state.activeSlug;
    const h = window.location.hash || '';
    if (h === '#/grocery') {
      state.view = 'grocery';
      state.activeSlug = null;
      state.showAltImage = false;
      return;
    }
    if (h === '#/history') {
      state.view = 'history';
      state.activeSlug = null;
      state.showAltImage = false;
      return;
    }
    const m = h.match(/^#\/recipe\/([^/?#]+)/);
    if (m) {
      const nextSlug = decodeURIComponent(m[1]);
      state.view = 'recipe';
      state.activeSlug = nextSlug;
      if (nextSlug !== prevSlug) state.showAltImage = false;
      return;
    }
    state.view = 'index';
    state.activeSlug = null;
    state.showAltImage = false;
  }

  function navigateToRecipe(slug, { surprise = false } = {}) {
    state.surpriseActive = surprise;
    state.mobileTab = 'ingredients';
    state.scale = 1;
    state.showAltImage = false;
    const targetHash = `#/recipe/${encodeURIComponent(slug)}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    } else {
      state.view = 'recipe';
      state.activeSlug = slug;
      render();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function navigateToGrocery() {
    state.surpriseActive = false;
    state.showAltImage = false;
    releaseWakeLock();
    if (window.location.hash !== '#/grocery') {
      window.location.hash = '#/grocery';
    } else {
      state.view = 'grocery';
      state.activeSlug = null;
      render();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function navigateToHistory() {
    state.surpriseActive = false;
    state.showAltImage = false;
    releaseWakeLock();
    if (window.location.hash !== '#/history') {
      window.location.hash = '#/history';
    } else {
      state.view = 'history';
      state.activeSlug = null;
      render();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function navigateHome() {
    state.surpriseActive = false;
    state.showAltImage = false;
    releaseWakeLock();
    if (window.location.hash) {
      history.pushState(null, '', window.location.pathname + window.location.search);
    }
    state.view = 'index';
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
    if (meta) meta.setAttribute('content', next === 'dark' ? '#C73F24' : '#E3502F');
    try {
      localStorage.setItem(STORAGE_KEYS.theme, next);
    } catch (_) {}
    render();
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
    logoMark: '<svg class="brand-logo-svg" viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M25 22c-2-3 2-5 0-8M32 20c-2-3.5 2-6 0-9.5M39 22c-2-3 2-5 0-8" stroke="#FEFCF4" stroke-width="2.6" stroke-linecap="round"/><g stroke="#D13E28" stroke-width="1.4" stroke-linejoin="round"><path d="M12 36l9-5.5 11 5.5-9 3.2z" fill="#F8B025"/><ellipse cx="16.8" cy="34.5" rx="3.4" ry="1.5" transform="rotate(-24 16.8 34.5)" fill="#DA8316"/><path d="M22 28l11 6.5-5 4.8-9-5.5z" fill="#F8B025"/><ellipse cx="23.5" cy="31.3" rx="1.6" ry="3.5" transform="rotate(-14 23.5 31.3)" fill="#DA8316"/><path d="M28 26.5l13 5.8-4.5 5.2-11-6z" fill="#F8B025"/><ellipse cx="30.5" cy="28.3" rx="3.5" ry="1.5" transform="rotate(14 30.5 28.3)" fill="#DA8316"/><path d="M36 37.5l11-6.2 5 3.6-10 4.6z" fill="#F8B025"/><ellipse cx="47.4" cy="34.5" rx="3.2" ry="1.4" transform="rotate(-12 47.4 34.5)" fill="#DA8316"/><path d="M25 38l11-6 7 3.8-8 3.7z" fill="#F8B025"/><ellipse cx="36.2" cy="34.7" rx="3.3" ry="1.4" transform="rotate(-8 36.2 34.7)" fill="#DA8316"/></g><path d="M39 32c-.8-5.5 3.8-10.2 9.5-10.5.4 5.7-3.4 10.6-9.5 10.5z" fill="#299A62"/><rect x="10" y="38.5" width="44" height="3.2" rx="1.6" fill="#FEFCF4"/><path d="M11 43.8h42c-1.5 10-10.2 16.2-21 16.2S12.5 53.8 11 43.8z" fill="#FEFCF4"/></svg>',
    search: '<svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>',
    sparkle: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>',
    bag: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>',
    starOutline: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    starFilled: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    moon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
    back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    share: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>',
    chevron: '<svg class="index-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    checkCircle: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    edit: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>'
  };

  /* ---------------- Rendering ---------------- */

  function renderAccountBarHtml() {
    const stats = getCookLogStats();
    const standaloneUrl = getStandaloneSignInUrl();
    const showFallbackLink = state.authFallbackNeeded || isEmbeddedWebview();

    if (state.authUser) {
      const label = stats.totalCooks > 0
        ? `${stats.totalCooks} ${stats.totalCooks === 1 ? 'cook' : 'cooks'} across ${stats.madeRecipes} ${stats.madeRecipes === 1 ? 'dish' : 'dishes'}`
        : 'Synced · Saved, Grocery & Cook Log';
      const syncStateClass = state.syncPending
        ? 'is-pending'
        : state.syncFromCache && !navigator.onLine
          ? 'is-offline'
          : 'is-synced';
      const syncStateText = state.syncPending
        ? 'Syncing…'
        : state.syncFromCache && !navigator.onLine
          ? 'Offline cache'
          : stats.totalCooks > 0
            ? 'Synced'
            : '';
      return `
        <div class="account-bar is-signed-in" aria-live="polite">
          <div class="account-bar-info">
            <span class="sync-dot ${syncStateClass}" aria-hidden="true"></span>
            <span class="account-bar-text"><strong>${esc(label)}</strong>${syncStateText ? ` · ${esc(syncStateText)}` : ''}</span>
          </div>
          <div class="account-bar-actions">
            <a href="#/history" class="account-bar-btn" data-open-history>History</a>
            <button type="button" class="account-bar-btn" data-google-signout ${state.authBusy ? 'disabled' : ''}>Sign out</button>
          </div>
        </div>`;
    }

    if (!state.cloudAvailable) {
      const offlineText = stats.totalCooks > 0
        ? `Offline · ${stats.totalCooks} cached ${stats.totalCooks === 1 ? 'cook' : 'cooks'}`
        : 'Offline · Sign in when connected to sync';
      return `
        <div class="account-bar is-offline">
          <div class="account-bar-info">
            <span class="sync-dot is-offline" aria-hidden="true"></span>
            <span class="account-bar-text">${esc(offlineText)}</span>
          </div>
          ${stats.totalCooks > 0 ? '<div class="account-bar-actions"><a href="#/history" class="account-bar-btn" data-open-history>History</a></div>' : ''}
        </div>`;
    }

    return `
      <div class="account-bar">
        <div class="account-bar-info">
          <span class="account-bar-text"><strong>Sync across devices</strong> · Cook Log, Saved &amp; Grocery List</span>
        </div>
        <div class="account-bar-actions">
          ${showFallbackLink
            ? `<a href="${esc(standaloneUrl)}" target="_blank" rel="noopener noreferrer" class="account-bar-btn is-primary">Open in Browser to Sign In ↗</a>`
            : `<button type="button" class="account-bar-btn is-primary" data-google-signin ${state.authBusy || !state.authReady ? 'disabled' : ''}>${state.authBusy ? 'Signing in…' : 'Sign in'}</button>`
          }
        </div>
      </div>`;
  }

  function renderRecipeRowHtml(r, { showCatDot = false, showCookMeta = false, showZeroBadge = false } = {}) {
    const saved = state.favorites.has(r.slug);
    const cookCount = getRecipeCookCount(r.slug);
    const lastCooked = getRecipeLastCooked(r.slug);
    const preview = (r.keyIngredients || []).join(' · ');
    const subHtml = showCookMeta && cookCount > 0 && lastCooked
      ? `<span class="row-last-cooked">Last made ${esc(formatCookDate(lastCooked, { short: true }))}</span>${preview ? ` · ${esc(preview)}` : ''}`
      : esc(preview);

    const cookBadgeHtml = cookCount > 0
      ? `<span class="cook-count-pill" title="Made ${cookCount} ${cookCount === 1 ? 'time' : 'times'}${lastCooked ? ` · Last on ${formatCookDate(lastCooked)}` : ''}" aria-label="Made ${cookCount} ${cookCount === 1 ? 'time' : 'times'}">✓ ${cookCount}×</span>`
      : showZeroBadge
        ? '<span class="cook-count-pill is-zero" aria-label="Not made yet">0×</span>'
        : '';

    return `
      <li class="recipe-row">
        <a href="#/recipe/${encodeURIComponent(r.slug)}" class="recipe-row-link" data-open-recipe="${esc(r.slug)}" title="${esc(r.title)}">
          <div class="recipe-row-top">
            ${showCatDot ? `<span class="row-cat-dot" data-cat="${categoryKey(r.category)}" aria-hidden="true"></span>` : ''}
            <span class="recipe-row-title">${esc(r.title)}</span>
          </div>
          <p class="recipe-row-ingredients">${subHtml}</p>
        </a>
        <div class="recipe-row-aside">
          ${cookBadgeHtml}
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
  }

  function renderHistoryBannerHtml() {
    const stats = getCookLogStats();
    if (!stats.totalCooks) return '';
    return `
      <div class="history-banner">
        <span>${stats.totalCooks} ${stats.totalCooks === 1 ? 'cook' : 'cooks'} logged across ${stats.madeRecipes} ${stats.madeRecipes === 1 ? 'dish' : 'dishes'}</span>
        <a href="#/history" class="history-banner-link" data-open-history>Cook History →</a>
      </div>`;
  }

  function renderIndexListMarkup(filtered) {
    if (!filtered.length) {
      let emptyMsg = 'Try searching a simpler ingredient like “garlic”, “shrimp”, or “rice”.';
      if (state.filter === 'Saved' && !state.favorites.size) {
        emptyMsg = 'Tap the star next to any recipe to bookmark your go-tos here.';
      } else if (state.filter === 'Made') {
        emptyMsg = state.authUser
          ? 'Open any recipe and tap + Log Cook at the bottom to start logging dishes you’ve cooked.'
          : 'Sign in with Google below or open any recipe and tap + Log Cook to track dishes you’ve cooked.';
      }
      return `
        <div class="empty-state">
          <h2>No matching recipes</h2>
          <p>${esc(emptyMsg)}</p>
          <button type="button" id="empty-reset-btn" class="btn-secondary">Show all ${state.recipes.length} recipes</button>
        </div>`;
    }

    const showLastMade = state.filter === 'Made';

    if (state.sortMode === 'most-made') {
      const sorted = [...filtered].sort((a, b) => {
        const ca = getRecipeCookCount(a.slug);
        const cb = getRecipeCookCount(b.slug);
        if (cb !== ca) return cb - ca;
        if (ca > 0) {
          const dateCmp = compareIsoDatesDesc(getRecipeLastCooked(a.slug), getRecipeLastCooked(b.slug));
          if (dateCmp !== 0) return dateCmp;
        }
        return a.title.localeCompare(b.title);
      });
      const anyMade = sorted.some((r) => getRecipeCookCount(r.slug) > 0);
      const topNotice = anyMade
        ? renderHistoryBannerHtml()
        : `<div class="cook-sort-hint">${
            state.authUser
              ? 'No cooks logged yet — open any recipe and tap <strong>+ Log Cook</strong> at the bottom to rank your go-to dishes here.'
              : 'Sign in with Google below to load your synced counts, or open any recipe and tap <strong>+ Log Cook</strong>.'
          }</div>`;
      return `
        <div class="quickest-list">
          ${topNotice}
          <ul class="recipe-list">
            ${sorted.map((r) => renderRecipeRowHtml(r, { showCatDot: true, showCookMeta: true, showZeroBadge: true })).join('')}
          </ul>
        </div>`;
    }

    if (state.sortMode === 'quickest') {
      const sorted = [...filtered].sort((a, b) => {
        const ta = typeof a.timeMinutes === 'number' ? a.timeMinutes : 9999;
        const tb = typeof b.timeMinutes === 'number' ? b.timeMinutes : 9999;
        if (ta !== tb) return ta - tb;
        return a.title.localeCompare(b.title);
      });
      return `
        <div class="quickest-list">
          ${showLastMade ? renderHistoryBannerHtml() : ''}
          <ul class="recipe-list">
            ${sorted.map((r) => renderRecipeRowHtml(r, { showCatDot: true, showCookMeta: showLastMade })).join('')}
          </ul>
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

    const forceExpanded = state.query.trim() !== '' || showLastMade;

    return `
      <div class="index-sections">
        ${showLastMade ? renderHistoryBannerHtml() : ''}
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
              ${g.items.map((r) => renderRecipeRowHtml(r, { showCookMeta: showLastMade })).join('')}
            </ul>
          </section>`;
        }).join('')}
      </div>`;
  }

  function renderToolbarMarkup(filtered) {
    const isFiltering = state.query.trim() !== '' || state.filter !== 'All';
    const countLabel = isFiltering
      ? `${filtered.length} of ${state.recipes.length}`
      : `${state.recipes.length} recipes`;
    return `
      <div class="index-toolbar">
        <div class="index-toolbar-left">
          <span>${esc(countLabel)}</span>
          ${isFiltering ? '<button type="button" id="reset-filters-btn" class="results-reset">Reset</button>' : ''}
        </div>
        <div class="sort-toggle" role="group" aria-label="Sort recipes">
          <button type="button" class="sort-btn ${state.sortMode === 'grouped' ? 'is-active' : ''}" data-sort="grouped" aria-pressed="${state.sortMode === 'grouped'}">Grouped</button>
          <button type="button" class="sort-btn ${state.sortMode === 'quickest' ? 'is-active' : ''}" data-sort="quickest" aria-pressed="${state.sortMode === 'quickest'}">Quickest</button>
          <button type="button" class="sort-btn ${state.sortMode === 'most-made' ? 'is-active' : ''}" data-sort="most-made" aria-pressed="${state.sortMode === 'most-made'}">Most Made</button>
        </div>
      </div>`;
  }

  function renderIndexView() {
    const filtered = getFilteredRecipes();
    const isDark = document.documentElement.dataset.theme === 'dark';
    const groceryCount = state.grocery.items.length;
    const stats = getCookLogStats();

    document.title = 'Recipe Index — Kitchen Reference';

    const pillsHtml = FILTER_PILLS.map((p) => {
      const active = state.filter === p.id;
      const favCount = p.id === 'Saved' && state.favorites.size ? ` (${state.favorites.size})` : '';
      const madeCount = p.id === 'Made' && stats.madeRecipes ? ` (${stats.madeRecipes})` : '';
      const cls = ['filter-pill', active ? 'is-active' : '', p.isFav ? 'is-fav' : '', p.isMade ? 'is-made' : '', p.isTj ? 'is-tj' : ''].filter(Boolean).join(' ');
      const prefix = p.isFav ? '★ ' : p.isMade ? '✓ ' : '';
      return `<button type="button" class="${cls}" data-filter="${esc(p.id)}" aria-pressed="${active}">
        ${prefix}${esc(p.label)}${favCount}${madeCount}
      </button>`;
    }).join('');

    return `
      <header class="top-header-band">
        <div class="top-header">
          <div class="brand-group">
            <h1 class="sr-only">Recipe Index</h1>
            <button type="button" id="brand-home-btn" class="brand-logo-btn" aria-label="Recipe Index — Show all recipes" title="Recipe Index">
              ${ICONS.logoMark}
            </button>
          </div>
          <div class="header-actions">
            <a href="#/grocery" id="grocery-btn" class="grocery-header-btn ${groceryCount ? 'has-items' : ''}" aria-label="Grocery List (${groceryCount} recipes)">
              ${ICONS.bag}
              <span>List</span>
              ${groceryCount ? `<span class="grocery-count-dot">${groceryCount}</span>` : ''}
            </a>
            <button type="button" id="surprise-btn" class="surprise-btn" title="Pick a random recipe">
              ${ICONS.sparkle}
              <span>Surprise<span class="surprise-label-extra"> Me</span></span>
            </button>
            <button type="button" id="theme-btn" class="icon-btn" aria-label="${isDark ? 'Switch to light theme' : 'Switch to dark theme'}" title="Toggle theme">
              ${isDark ? ICONS.sun : ICONS.moon}
            </button>
          </div>
        </div>
      </header>

      <main class="index-wrap">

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
              placeholder="Search dish, ingredient, wine, or cook notes…"
              value="${esc(state.query)}"
              aria-label="Search recipes, ingredients, wine pairings, and cook notes"
            />
            <button type="button" id="search-clear" class="search-clear" aria-label="Clear search" ${state.query ? '' : 'hidden'}>✕</button>
          </div>
          <nav class="filter-strip" aria-label="Filter recipes">
            ${pillsHtml}
          </nav>
          <div id="results-meta-slot">${renderToolbarMarkup(filtered)}</div>
        </div>

        <div id="index-results">${renderIndexListMarkup(filtered)}</div>

        ${renderAccountBarHtml()}

        <footer class="site-footer">
          <span>${state.recipes.length} recipes · Offline ready</span>
        </footer>
      </main>`;
  }

  function renderCookLogSectionHtml(recipe, cookLogs) {
    const cookCount = cookLogs.length;
    const standaloneUrl = getStandaloneSignInUrl();
    const showFallbackLink = state.authFallbackNeeded || isEmbeddedWebview();

    let bodyHtml = '';
    if (!state.authUser && !cookCount) {
      bodyHtml = `
        <div class="cook-log-empty">
          <p>Sign in with Google to record each time you make this dish and keep per-cook notes synced across your phone and computer.</p>
          <div class="cook-log-empty-actions">
            ${showFallbackLink
              ? `<a href="${esc(standaloneUrl)}" target="_blank" rel="noopener noreferrer" class="btn-secondary">Open in Browser to Sign In ↗</a>`
              : `<button type="button" class="btn-secondary" data-google-signin ${state.authBusy || !state.authReady ? 'disabled' : ''}>${state.authBusy ? 'Signing in…' : 'Sign in with Google'}</button>`
            }
          </div>
        </div>`;
    } else if (!cookCount) {
      bodyHtml = `
        <div class="cook-log-empty">
          <p>You haven’t logged making this recipe yet. Tap <strong>+ Log Cook</strong> to save the date and any tweaks or notes.</p>
        </div>`;
    } else {
      bodyHtml = `
        <ol class="cook-log-list">
          ${cookLogs.map((entry, idx) => {
            const instanceNum = cookLogs.length - idx;
            const scaleBadge = entry.scale && entry.scale !== 1
              ? `<span class="cook-entry-scale">${esc(String(entry.scale))}× batch</span>`
              : '';
            const pendingBadge = entry.pendingSync
              ? '<span class="cook-entry-pending">Syncing…</span>'
              : '';
            const canMutate = Boolean(state.authUser);
            return `
              <li class="cook-entry-card">
                <div class="cook-entry-head">
                  <div class="cook-entry-meta">
                    <span class="cook-entry-num">#${instanceNum}</span>
                    <time class="cook-entry-date" datetime="${esc(entry.cookedOn)}">${esc(formatCookDate(entry.cookedOn))}</time>
                    ${scaleBadge}
                    ${pendingBadge}
                  </div>
                  ${canMutate ? `
                    <div class="cook-entry-actions">
                      <button type="button" class="cook-entry-btn" data-edit-cook="${esc(entry.id)}" aria-label="Edit cook #${instanceNum}">
                        ${ICONS.edit}<span>Edit</span>
                      </button>
                      <button type="button" class="cook-entry-btn is-danger" data-delete-cook="${esc(entry.id)}" aria-label="Delete cook #${instanceNum}">
                        ${ICONS.trash}
                      </button>
                    </div>` : ''}
                </div>
                ${entry.note
                  ? `<p class="cook-entry-note">${esc(entry.note)}</p>`
                  : '<p class="cook-entry-note is-empty">No notes added for this cook.</p>'}
              </li>`;
          }).join('')}
        </ol>`;
    }

    return `
      <section id="cook-log-section" class="cook-log-section" aria-labelledby="cook-log-heading">
        <div class="pane-header cook-log-header">
          <div class="cook-log-heading-wrap">
            <h2 id="cook-log-heading" class="pane-heading">My Cook Log</h2>
            <span class="cook-log-total-badge ${cookCount > 0 ? 'has-cooks' : ''}">${cookCount === 0 ? '0×' : `Made ${cookCount}×`}</span>
          </div>
          <div class="pane-tools">
            ${state.authUser ? '<button type="button" class="reset-link" data-google-signout>Sign out</button>' : ''}
            <button type="button" class="cook-log-add-inline" data-open-cook-dialog="create">
              ${ICONS.plus}<span>Log Cook</span>
            </button>
          </div>
        </div>
        ${state.syncError ? `<div class="cook-sync-error" role="alert">${esc(state.syncError)}</div>` : ''}
        ${bodyHtml}
      </section>`;
  }

  function renderDetailView(recipe) {
    const saved = state.favorites.has(recipe.slug);
    const checksMap = state.checkedIngredients[recipe.slug] || {};
    const stepsMap = state.doneSteps[recipe.slug] || {};
    const checkedCount = Object.values(checksMap).filter(Boolean).length;
    const totalSteps = (recipe.sections || []).reduce((acc, s) => acc + s.steps.length, 0);
    const doneStepsCount = Object.values(stepsMap).filter(Boolean).length;
    const groceryEntry = getGroceryEntry(recipe.slug);
    const cookLogs = getRecipeCookLogs(recipe.slug);
    const cookCount = cookLogs.length;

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
                <p class="step-text">${formatStepHtml(stepText, sec.heading || recipe.title)}</p>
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

    const scaleDiffers = groceryEntry && groceryEntry.scale !== state.scale;
    const groceryCtaHtml = groceryEntry
      ? `
        <div class="grocery-cta-bar is-added">
          <span class="grocery-cta-btn">✓ In Grocery List (${groceryEntry.scale}×)</span>
          <span class="grocery-cta-links">
            ${scaleDiffers ? `<button type="button" id="grocery-update-btn" class="grocery-cta-link">Update to ${state.scale}×</button>` : ''}
            <a href="#/grocery" id="grocery-open-link" class="grocery-cta-link">View list</a>
            <button type="button" id="grocery-remove-btn" class="grocery-cta-remove">Remove</button>
          </span>
        </div>`
      : `
        <div class="grocery-cta-bar">
          <button type="button" id="grocery-add-btn" class="grocery-cta-btn">
            ${ICONS.bag}
            <span>+ Add to Grocery List${state.scale !== 1 ? ` (${state.scale}×)` : ''}</span>
          </button>
        </div>`;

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
        ${recipe.image ? (() => {
          const hasAlt = Boolean(recipe.altImage);
          const showingAlt = hasAlt && state.showAltImage;
          const activeImg = showingAlt ? recipe.altImage : recipe.image;
          return `
          <div id="recipe-hero" class="recipe-hero${showingAlt ? ' is-alt-image' : ''}">
            <button type="button" id="recipe-hero-zoom" class="recipe-hero-trigger" aria-label="Expand recipe photo">
              <img id="recipe-hero-img" src="./${esc(activeImg)}" alt="${esc(recipe.title)}" fetchpriority="high" draggable="false" />
              <span class="hero-zoom-hint">Tap to zoom</span>
            </button>
          </div>`;
        })() : ''}

        <div class="recipe-header">
          <div class="recipe-kicker" data-cat="${categoryKey(recipe.category)}">${esc(recipe.category)}</div>
          <h1 class="recipe-title">${esc(recipe.title)}</h1>
          <div class="recipe-meta-row">
            ${cookCount > 0 ? `<button type="button" class="meta-chip is-mono is-cook-chip" data-jump-cook-log>✓ Made ${cookCount}×</button>` : ''}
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
                <div class="unit-toggle-group" role="group" aria-label="Ingredient units">
                  <button type="button" class="unit-btn ${state.unitMode === 'us' ? 'is-active' : ''}" data-unit-mode="us" aria-pressed="${state.unitMode === 'us'}" title="Show original US measurements">US</button>
                  <button type="button" class="unit-btn ${state.unitMode === 'grams' ? 'is-active' : ''}" data-unit-mode="grams" aria-pressed="${state.unitMode === 'grams'}" title="Show weights in grams">g</button>
                </div>
                <div class="scaler-group" role="group" aria-label="Scale recipe servings">
                  ${[0.5, 1, 2].map((s) => `
                    <button type="button" class="scale-btn ${state.scale === s ? 'is-active' : ''}" data-scale="${s}" aria-pressed="${state.scale === s}">${s}×</button>
                  `).join('')}
                </div>
              </div>
            </div>
            ${groceryCtaHtml}
            <ul class="ingredients-list">
              ${ingredientsHtml}
            </ul>
          </section>

          <section class="${stepPaneClass}" aria-label="Instructions">
            <div class="pane-header">
              <h2 class="pane-heading">Instructions</h2>
              <div class="pane-tools">
                ${doneStepsCount > 0 ? '<button type="button" id="clear-steps-btn" class="reset-link">Reset steps</button>' : '<span class="serves-mono">Tap time for timer</span>'}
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

        ${renderCookLogSectionHtml(recipe, cookLogs)}

        ${sourceHtml ? `
          <footer class="detail-footer">
            <div>${sourceHtml}</div>
          </footer>` : ''}
      </article>`;
  }

  function renderGroceryView() {
    document.title = 'Grocery List — Recipe Index';

    const resolved = state.grocery.items
      .map((entry) => ({
        entry,
        recipe: state.recipes.find((r) => r.slug === entry.slug)
      }))
      .filter((x) => x.recipe);

    let totalItems = 0;
    let checkedItems = 0;
    resolved.forEach(({ entry, recipe }) => {
      (recipe.ingredients || []).forEach((_, idx) => {
        totalItems++;
        if (state.grocery.checked[`${entry.slug}:${idx}`]) checkedItems++;
      });
    });

    const bodyHtml = !resolved.length
      ? `
        <div class="empty-state">
          <h2>Your grocery list is empty</h2>
          <p>Open any recipe and tap <strong>+ Add to Grocery List</strong> to build a combined shopping list across multiple meals.</p>
          <button type="button" id="grocery-browse-btn" class="btn-secondary">Browse recipes</button>
        </div>`
      : `
        <div class="grocery-recipe-pills">
          ${resolved.map(({ entry, recipe }) => `
            <span class="grocery-recipe-chip">
              <a href="#/recipe/${encodeURIComponent(recipe.slug)}" data-open-recipe="${esc(recipe.slug)}">${esc(recipe.title)}${entry.scale !== 1 ? ` (${entry.scale}×)` : ''}</a>
              <button type="button" class="grocery-chip-remove" data-remove-grocery="${esc(recipe.slug)}" aria-label="Remove ${esc(recipe.title)}">✕</button>
            </span>
          `).join('')}
        </div>

        <div class="grocery-groups">
          ${resolved.map(({ entry, recipe }) => `
            <section class="grocery-group" aria-label="${esc(recipe.title)}">
              <div class="grocery-group-head">
                <a href="#/recipe/${encodeURIComponent(recipe.slug)}" class="grocery-group-title" data-open-recipe="${esc(recipe.slug)}">${esc(recipe.title)}</a>
                <span class="grocery-group-scale">${entry.scale !== 1 ? `${entry.scale}× · ` : ''}${recipe.ingredients.length} items</span>
              </div>
              <ul class="ingredients-list">
                ${(recipe.ingredients || []).map((line, idx) => {
                  const isChecked = !!state.grocery.checked[`${entry.slug}:${idx}`];
                  return `
                    <li class="ingredient-item ${isChecked ? 'is-checked' : ''}" data-gcheck-slug="${esc(entry.slug)}" data-gcheck-idx="${idx}" role="checkbox" aria-checked="${isChecked}" tabindex="0">
                      <span class="check-box" aria-hidden="true">${isChecked ? '✓' : ''}</span>
                      <span class="ingredient-text">${formatIngredientHtml(line, entry.scale)}</span>
                    </li>`;
                }).join('')}
              </ul>
            </section>
          `).join('')}
        </div>`;

    return `
      <header class="detail-topbar">
        <div class="detail-topbar-inner">
          <a href="./" id="back-to-index" class="back-btn">${ICONS.back}<span>Index</span></a>
          <div class="detail-actions">
            ${resolved.length ? `
              <button type="button" id="grocery-copy-btn" class="awake-btn">Copy list</button>
              ${checkedItems > 0 ? '<button type="button" id="grocery-uncheck-btn" class="awake-btn">Uncheck</button>' : ''}
              <button type="button" id="grocery-clear-all-btn" class="awake-btn">Clear all</button>
            ` : ''}
          </div>
        </div>
      </header>

      <main class="grocery-wrap">
        <div class="grocery-header">
          <div>
            <h1 class="brand-title">Grocery List</h1>
            <p class="grocery-sub">${resolved.length ? `${resolved.length} ${resolved.length === 1 ? 'recipe' : 'recipes'} · ${checkedItems} of ${totalItems} checked` : 'Multi-recipe shopping checklist'}</p>
          </div>
          ${resolved.length ? `
            <div class="unit-toggle-group" role="group" aria-label="Ingredient units">
              <button type="button" class="unit-btn ${state.unitMode === 'us' ? 'is-active' : ''}" data-unit-mode="us" aria-pressed="${state.unitMode === 'us'}" title="Show original US measurements">US</button>
              <button type="button" class="unit-btn ${state.unitMode === 'grams' ? 'is-active' : ''}" data-unit-mode="grams" aria-pressed="${state.unitMode === 'grams'}" title="Show weights in grams">g</button>
            </div>` : ''}
        </div>
        ${bodyHtml}
      </main>`;
  }

  function renderHistoryView() {
    document.title = 'Cook History — Recipe Index';
    const stats = getCookLogStats();
    const standaloneUrl = getStandaloneSignInUrl();
    const showFallbackLink = state.authFallbackNeeded || isEmbeddedWebview();

    const sortedLogs = [...state.cookLogs].sort((a, b) => {
      const dateCmp = compareIsoDatesDesc(a.cookedOn, b.cookedOn);
      if (dateCmp !== 0) return dateCmp;
      return (b.createdAtMs || 0) - (a.createdAtMs || 0);
    });

    const months = [];
    const byMonth = new Map();
    for (const entry of sortedLogs) {
      const monthKey = String(entry.cookedOn || '').slice(0, 7) || 'other';
      if (!byMonth.has(monthKey)) {
        const arr = [];
        byMonth.set(monthKey, arr);
        months.push({
          key: monthKey,
          label: formatMonthHeading(entry.cookedOn),
          items: arr
        });
      }
      byMonth.get(monthKey).push(entry);
    }

    let bodyHtml = '';
    if (!state.authUser && !sortedLogs.length) {
      bodyHtml = `
        <div class="empty-state">
          <h2>Sign in to view your Cook History</h2>
          <p>Sign in with Google to see a timeline of every recipe you’ve made along with your notes, synced across devices.</p>
          ${showFallbackLink
            ? `<a href="${esc(standaloneUrl)}" target="_blank" rel="noopener noreferrer" class="btn-secondary">Open in Browser to Sign In ↗</a>`
            : `<button type="button" class="btn-secondary" data-google-signin ${state.authBusy || !state.authReady ? 'disabled' : ''}>${state.authBusy ? 'Signing in…' : 'Sign in with Google'}</button>`
          }
        </div>`;
    } else if (!sortedLogs.length) {
      bodyHtml = `
        <div class="empty-state">
          <h2>No cooks logged yet</h2>
          <p>Open any recipe and tap <strong>+ Log Cook</strong> at the bottom to start your kitchen journal.</p>
          <button type="button" id="history-browse-btn" class="btn-secondary">Browse recipes</button>
        </div>`;
    } else {
      const canMutate = Boolean(state.authUser);
      bodyHtml = `
        <div class="history-months">
          ${months.map((m) => `
            <section class="history-month-group" aria-label="${esc(m.label)}">
              <div class="history-month-head">
                <h2 class="history-month-title">${esc(m.label)}</h2>
                <span class="history-month-count">${m.items.length} ${m.items.length === 1 ? 'cook' : 'cooks'}</span>
              </div>
              <ol class="history-entry-list">
                ${m.items.map((entry) => {
                  const recipe = state.recipes.find((r) => r.slug === entry.recipeSlug);
                  const title = recipe ? recipe.title : (entry.recipeTitle || entry.recipeSlug);
                  const dishCount = getRecipeCookCount(entry.recipeSlug);
                  const catDot = recipe
                    ? `<span class="row-cat-dot" data-cat="${categoryKey(recipe.category)}" aria-hidden="true"></span>`
                    : '';
                  const scaleBadge = entry.scale && entry.scale !== 1
                    ? `<span class="cook-entry-scale">${esc(String(entry.scale))}× batch</span>`
                    : '';
                  const pendingBadge = entry.pendingSync
                    ? '<span class="cook-entry-pending">Syncing…</span>'
                    : '';
                  return `
                    <li class="history-entry-card">
                      <div class="history-entry-top">
                        <div class="history-entry-title-wrap">
                          ${catDot}
                          ${recipe
                            ? `<a href="#/recipe/${encodeURIComponent(recipe.slug)}" class="history-entry-title" data-open-recipe="${esc(recipe.slug)}">${esc(title)}</a>`
                            : `<span class="history-entry-title">${esc(title)}</span>`
                          }
                        </div>
                        ${canMutate ? `
                          <div class="cook-entry-actions">
                            <button type="button" class="cook-entry-btn" data-edit-history-cook="${esc(entry.id)}" aria-label="Edit cook for ${esc(title)}">
                              ${ICONS.edit}<span>Edit</span>
                            </button>
                            <button type="button" class="cook-entry-btn is-danger" data-delete-history-cook="${esc(entry.id)}" aria-label="Delete cook for ${esc(title)}">
                              ${ICONS.trash}
                            </button>
                          </div>` : ''}
                      </div>
                      <div class="history-entry-sub">
                        <time class="history-entry-date" datetime="${esc(entry.cookedOn)}">${esc(formatCookDate(entry.cookedOn))}</time>
                        ${dishCount > 0 ? `<span class="cook-count-pill">✓ ${dishCount}×</span>` : ''}
                        ${scaleBadge}
                        ${pendingBadge}
                      </div>
                      ${entry.note
                        ? `<p class="cook-entry-note">${esc(entry.note)}</p>`
                        : '<p class="cook-entry-note is-empty">No notes added for this cook.</p>'}
                    </li>`;
                }).join('')}
              </ol>
            </section>
          `).join('')}
        </div>`;
    }

    return `
      <header class="detail-topbar">
        <div class="detail-topbar-inner">
          <a href="./" id="back-to-index" class="back-btn">${ICONS.back}<span>Index</span></a>
          <div class="detail-actions">
            ${state.authUser ? '<button type="button" class="awake-btn" data-google-signout>Sign out</button>' : ''}
          </div>
        </div>
      </header>

      <main class="history-wrap">
        <div class="history-header">
          <h1 class="brand-title">Cook History</h1>
          <p class="grocery-sub">${stats.totalCooks ? `${stats.totalCooks} ${stats.totalCooks === 1 ? 'cook' : 'cooks'} logged · ${stats.madeRecipes} of ${state.recipes.length} recipes tried` : 'Chronological kitchen journal'}</p>
        </div>
        ${state.syncError ? `<div class="cook-sync-error" role="alert">${esc(state.syncError)}</div>` : ''}
        ${bodyHtml}
      </main>`;
  }

  function render() {
    const app = document.getElementById('app');
    if (!app) return;

    const activeEl = document.activeElement;
    const preserveSearch = activeEl && activeEl.id === 'search-input';
    const selStart = preserveSearch ? activeEl.selectionStart : null;
    const selEnd = preserveSearch ? activeEl.selectionEnd : null;

    if (state.view === 'grocery') {
      app.innerHTML = renderGroceryView();
      bindGroceryEvents();
      return;
    }

    if (state.view === 'history') {
      app.innerHTML = renderHistoryView();
      bindHistoryEvents();
      return;
    }

    if (state.view === 'recipe' && state.activeSlug) {
      const recipe = state.recipes.find((r) => r.slug === state.activeSlug);
      if (recipe) {
        app.innerHTML = renderDetailView(recipe);
        bindDetailEvents(recipe);
        return;
      }
      state.view = 'index';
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

  function bindHistoryLinks(scope = document) {
    scope.querySelectorAll('[data-open-history]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigateToHistory();
      });
    });
  }

  function bindIndexListEvents() {
    ['reset-filters-btn', 'empty-reset-btn'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => {
          state.query = '';
          state.filter = 'All';
          render();
        });
      }
    });

    document.querySelectorAll('#results-meta-slot [data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.sort;
        if (next === state.sortMode) return;
        state.sortMode = next;
        saveSort();
        updateIndexResultsInPlace();
      });
    });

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

    const resultsEl = document.getElementById('index-results');
    if (resultsEl) bindHistoryLinks(resultsEl);
  }

  function updateIndexResultsInPlace() {
    const filtered = getFilteredRecipes();
    const metaSlot = document.getElementById('results-meta-slot');
    const resultsEl = document.getElementById('index-results');
    const clearBtn = document.getElementById('search-clear');
    if (clearBtn) clearBtn.hidden = !state.query;
    if (metaSlot) metaSlot.innerHTML = renderToolbarMarkup(filtered);
    if (resultsEl) resultsEl.innerHTML = renderIndexListMarkup(filtered);
    bindIndexListEvents();
  }

  function bindAuthButtons() {
    document.querySelectorAll('[data-google-signin]').forEach((btn) => {
      btn.addEventListener('click', handleGoogleSignIn);
    });
    document.querySelectorAll('[data-google-signout]').forEach((btn) => {
      btn.addEventListener('click', handleGoogleSignOut);
    });
  }

  function bindIndexEvents() {
    const groceryBtn = document.getElementById('grocery-btn');
    if (groceryBtn) {
      groceryBtn.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigateToGrocery();
      });
    }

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
        const nextFilter = btn.dataset.filter;
        state.filter = state.filter === nextFilter && nextFilter !== 'All' ? 'All' : nextFilter;
        render();
      });
    });

    const brandHomeBtn = document.getElementById('brand-home-btn');
    if (brandHomeBtn) {
      brandHomeBtn.addEventListener('click', () => {
        const hadFilters = Boolean(state.query || state.filter !== 'All');
        state.query = '';
        state.filter = 'All';
        if (hadFilters) render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    const surpriseBtn = document.getElementById('surprise-btn');
    if (surpriseBtn) surpriseBtn.addEventListener('click', pickSurpriseRecipe);

    const themeBtn = document.getElementById('theme-btn');
    if (themeBtn) themeBtn.addEventListener('click', toggleTheme);

    bindAuthButtons();
    bindHistoryLinks(document.querySelector('.account-bar') || document);
    bindIndexListEvents();
  }

  function bindHistoryEvents() {
    const backBtn = document.getElementById('back-to-index');
    if (backBtn) {
      backBtn.addEventListener('click', (e) => {
        e.preventDefault();
        navigateHome();
      });
    }

    const browseBtn = document.getElementById('history-browse-btn');
    if (browseBtn) browseBtn.addEventListener('click', navigateHome);

    document.querySelectorAll('[data-open-recipe]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigateToRecipe(link.dataset.openRecipe);
      });
    });

    document.querySelectorAll('[data-edit-history-cook]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const log = state.cookLogs.find((l) => l.id === btn.dataset.editHistoryCook);
        if (!log) return;
        const recipe = state.recipes.find((r) => r.slug === log.recipeSlug) || {
          slug: log.recipeSlug,
          title: log.recipeTitle || log.recipeSlug
        };
        openCookLogDialog({ mode: 'edit', recipe, log });
      });
    });

    document.querySelectorAll('[data-delete-history-cook]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const log = state.cookLogs.find((l) => l.id === btn.dataset.deleteHistoryCook);
        if (log) openDeleteCookDialog(log);
      });
    });

    bindAuthButtons();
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
    const heroZoom = document.getElementById('recipe-hero-zoom');
    const heroImg = document.getElementById('recipe-hero-img');
    if (heroZoom && hero && heroImg && recipe.image) {
      let holdTimer = null;
      let startX = 0;
      let startY = 0;
      let suppressNextClick = false;
      const HOLD_DURATION_MS = 3000;

      const cancelHold = () => {
        if (holdTimer) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
      };

      const toggleHeroAlt = () => {
        if (!recipe.altImage) return;
        state.showAltImage = !state.showAltImage;
        const showingAlt = state.showAltImage;
        const nextSrc = `./${showingAlt ? recipe.altImage : recipe.image}`;
        hero.classList.add('is-swapping');
        const finishSwap = () => {
          hero.classList.remove('is-swapping');
        };
        heroImg.addEventListener('load', finishSwap, { once: true });
        heroImg.addEventListener('error', finishSwap, { once: true });
        heroImg.src = nextSrc;
        if (heroImg.complete) finishSwap();
        hero.classList.toggle('is-alt-image', showingAlt);
        try {
          if (navigator.vibrate) navigator.vibrate(25);
        } catch (_) {}
      };

      if (recipe.altImage) {
        heroZoom.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          suppressNextClick = false;
          cancelHold();
          startX = e.clientX;
          startY = e.clientY;
          holdTimer = setTimeout(() => {
            holdTimer = null;
            suppressNextClick = true;
            toggleHeroAlt();
          }, HOLD_DURATION_MS);
        });

        heroZoom.addEventListener('pointermove', (e) => {
          if (!holdTimer) return;
          if (Math.hypot(e.clientX - startX, e.clientY - startY) > 12) {
            cancelHold();
          }
        });

        heroZoom.addEventListener('pointerup', cancelHold);
        heroZoom.addEventListener('pointercancel', cancelHold);
        heroZoom.addEventListener('pointerleave', cancelHold);
        heroZoom.addEventListener('contextmenu', (e) => e.preventDefault());
        heroZoom.addEventListener('keydown', (e) => {
          if (e.shiftKey && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            toggleHeroAlt();
          }
        });
      }

      heroZoom.addEventListener('click', () => {
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        const activeImg = state.showAltImage && recipe.altImage ? recipe.altImage : recipe.image;
        openLightbox(`./${activeImg}`, recipe.title);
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

    bindUnitToggleButtons();

    const addBtn = document.getElementById('grocery-add-btn');
    if (addBtn) addBtn.addEventListener('click', () => addOrUpdateGrocery(recipe.slug, state.scale));

    const updateBtn = document.getElementById('grocery-update-btn');
    if (updateBtn) updateBtn.addEventListener('click', () => addOrUpdateGrocery(recipe.slug, state.scale));

    const removeBtn = document.getElementById('grocery-remove-btn');
    if (removeBtn) removeBtn.addEventListener('click', () => removeFromGrocery(recipe.slug));

    const openListLink = document.getElementById('grocery-open-link');
    if (openListLink) {
      openListLink.addEventListener('click', (e) => {
        e.preventDefault();
        navigateToGrocery();
      });
    }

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

    // Inline step timers — stopPropagation so clicking timer doesn't dim the step
    document.querySelectorAll('[data-start-timer-sec]').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        const secs = Number(chip.dataset.startTimerSec);
        const label = chip.dataset.startTimerLabel;
        if (Number.isFinite(secs) && secs > 0) startTimer(secs, label);
      });
    });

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

    // Cook log actions
    document.querySelectorAll('[data-jump-cook-log]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById('cook-log-section');
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    document.querySelectorAll('[data-open-cook-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openCookLogDialog({ mode: 'create', recipe });
      });
    });

    document.querySelectorAll('[data-edit-cook]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const log = getRecipeCookLogs(recipe.slug).find((l) => l.id === btn.dataset.editCook);
        if (log) openCookLogDialog({ mode: 'edit', recipe, log });
      });
    });

    document.querySelectorAll('[data-delete-cook]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const log = getRecipeCookLogs(recipe.slug).find((l) => l.id === btn.dataset.deleteCook);
        if (log) openDeleteCookDialog(log);
      });
    });

    bindAuthButtons();
  }

  function bindUnitToggleButtons() {
    document.querySelectorAll('[data-unit-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.unitMode;
        if ((next !== 'us' && next !== 'grams') || next === state.unitMode) return;
        state.unitMode = next;
        saveUnitMode();
        render();
      });
    });
  }

  function bindGroceryEvents() {
    const backBtn = document.getElementById('back-to-index');
    if (backBtn) {
      backBtn.addEventListener('click', (e) => {
        e.preventDefault();
        navigateHome();
      });
    }

    const browseBtn = document.getElementById('grocery-browse-btn');
    if (browseBtn) browseBtn.addEventListener('click', navigateHome);

    const copyBtn = document.getElementById('grocery-copy-btn');
    if (copyBtn) copyBtn.addEventListener('click', copyGroceryListText);

    const uncheckBtn = document.getElementById('grocery-uncheck-btn');
    if (uncheckBtn) uncheckBtn.addEventListener('click', clearCheckedGrocery);

    const clearAllBtn = document.getElementById('grocery-clear-all-btn');
    if (clearAllBtn) clearAllBtn.addEventListener('click', clearAllGrocery);

    bindUnitToggleButtons();

    document.querySelectorAll('[data-remove-grocery]').forEach((btn) => {
      btn.addEventListener('click', () => removeFromGrocery(btn.dataset.removeGrocery));
    });

    document.querySelectorAll('[data-open-recipe]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigateToRecipe(link.dataset.openRecipe);
      });
    });

    document.querySelectorAll('[data-gcheck-slug]').forEach((item) => {
      const toggle = () => toggleGroceryItemCheck(item.dataset.gcheckSlug, item.dataset.gcheckIdx);
      item.addEventListener('click', toggle);
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
    });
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

  /* ---------------- Cloud Auth & Cook Log Dialogs ---------------- */

  async function handleGoogleSignIn() {
    if (state.authBusy) return;
    if (!cloudSync) {
      showToast('Connect to the internet to sign in');
      return;
    }
    state.authBusy = true;
    state.syncError = '';
    render();
    try {
      const user = await cloudSync.signInWithGoogle();
      if (user) {
        state.authFallbackNeeded = false;
        showToast('Signed in · Cook Log synced');
      }
    } catch (err) {
      if (cloudSync.isPopupFallbackError(err)) {
        state.authFallbackNeeded = true;
        showToast('Sign-in popup blocked — open in browser');
      } else {
        showToast('Could not complete Google Sign-In');
      }
    } finally {
      state.authBusy = false;
      render();
    }
  }

  async function handleGoogleSignOut() {
    if (state.authBusy || !cloudSync) return;
    state.authBusy = true;
    render();
    try {
      await cloudSync.signOutUser();
      clearCookLogsCache();
      setSyncedUid('');
      userStateHydrated = false;
      pendingLocalUserStateChange = false;
      state.cookLogs = [];
      rebuildCookLogIndex();
      state.favorites = new Set();
      state.grocery = { items: [], checked: {} };
      saveFavorites({ skipCloud: true });
      saveGrocery({ skipCloud: true });
      state.syncError = '';
      showToast('Signed out');
    } catch (_) {
      showToast('Could not sign out');
    } finally {
      state.authBusy = false;
      render();
    }
  }

  function setCookDialogScale(val) {
    const num = Number(val);
    state.cookDialog.scale = Number.isFinite(num) && num >= 0.25 && num <= 10 ? num : 1;
    document.querySelectorAll('#cook-log-dialog [data-cook-scale]').forEach((btn) => {
      const active = Number(btn.dataset.cookScale) === state.cookDialog.scale;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function setCookDialogError(message, { showOpenInBrowser = false } = {}) {
    const errEl = document.getElementById('cook-dialog-error');
    if (!errEl) return;
    if (!message) {
      errEl.hidden = true;
      errEl.innerHTML = '';
      return;
    }
    const linkHtml = showOpenInBrowser
      ? ` <a href="${esc(getStandaloneSignInUrl())}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In ↗</a>`
      : '';
    errEl.innerHTML = `${esc(message)}${linkHtml}`;
    errEl.hidden = false;
  }

  function updateCookNoteCounter() {
    const textarea = document.getElementById('cook-note-input');
    const counter = document.getElementById('cook-note-count');
    if (!textarea || !counter) return;
    counter.textContent = `${textarea.value.length} / 2000`;
  }

  function openCookLogDialog({ mode, recipe, log = null }) {
    const dialog = document.getElementById('cook-log-dialog');
    const titleEl = document.getElementById('cook-dialog-title');
    const subEl = document.getElementById('cook-dialog-recipe');
    const dateInput = document.getElementById('cook-date-input');
    const noteInput = document.getElementById('cook-note-input');
    const hintEl = document.getElementById('cook-dialog-signin-hint');
    const submitBtn = document.getElementById('cook-dialog-submit');
    if (!dialog || !recipe) return;

    state.cookDialog = {
      mode,
      recipe,
      logId: log ? log.id : null,
      scale: log ? log.scale : state.scale || 1,
      saving: false
    };

    if (titleEl) titleEl.textContent = mode === 'edit' ? 'Edit Cook Entry' : 'Log a Cook';
    if (subEl) subEl.textContent = recipe.title;
    if (dateInput) dateInput.value = log && log.cookedOn ? log.cookedOn : todayIsoDate();
    if (noteInput) noteInput.value = log && typeof log.note === 'string' ? log.note : '';
    setCookDialogScale(state.cookDialog.scale);
    updateCookNoteCounter();

    if (hintEl) hintEl.hidden = Boolean(state.authUser);
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = mode === 'edit'
        ? 'Save Changes'
        : state.authUser
          ? 'Save Cook'
          : 'Sign In & Save';
    }
    setCookDialogError('');

    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function openDeleteCookDialog(log) {
    const dialog = document.getElementById('cook-delete-dialog');
    const descEl = document.getElementById('cook-delete-desc');
    if (!dialog || !log) return;
    state.pendingDeleteLog = log;
    if (descEl) {
      descEl.textContent = `Remove your cook entry from ${formatCookDate(log.cookedOn)}? Any notes on this entry will be deleted.`;
    }
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function setupDialogLightDismissFallback(dialog) {
    if (!dialog || ('closedBy' in HTMLDialogElement.prototype)) return;
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    });
  }

  function initCookDialogs() {
    const logDialog = document.getElementById('cook-log-dialog');
    const logForm = document.getElementById('cook-log-form');
    const closeBtn = document.getElementById('cook-dialog-close');
    const cancelBtn = document.getElementById('cook-dialog-cancel');
    const noteInput = document.getElementById('cook-note-input');
    const dateInput = document.getElementById('cook-date-input');
    const submitBtn = document.getElementById('cook-dialog-submit');

    setupDialogLightDismissFallback(logDialog);

    if (closeBtn && logDialog) {
      closeBtn.addEventListener('click', () => logDialog.close());
    }
    if (cancelBtn && logDialog) {
      cancelBtn.addEventListener('click', () => logDialog.close());
    }
    if (noteInput) {
      noteInput.addEventListener('input', updateCookNoteCounter);
    }

    document.querySelectorAll('#cook-log-dialog [data-cook-scale]').forEach((btn) => {
      btn.addEventListener('click', () => setCookDialogScale(btn.dataset.cookScale));
    });

    if (logDialog) {
      logDialog.addEventListener('close', () => {
        logDialog.returnValue = '';
        state.cookDialog.saving = false;
      });
    }

    if (logForm && logDialog) {
      logForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (state.cookDialog.saving) return;

        const { mode, recipe, logId, scale } = state.cookDialog;
        if (!recipe) return;

        const cookedOn = dateInput ? dateInput.value.trim() : todayIsoDate();
        const note = noteInput ? noteInput.value.trim() : '';

        if (!/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(cookedOn)) {
          setCookDialogError('Please select a valid date.');
          if (dateInput) dateInput.focus();
          return;
        }
        if (note.length > 2000) {
          setCookDialogError('Notes must be 2,000 characters or fewer.');
          if (noteInput) noteInput.focus();
          return;
        }
        if (!cloudSync) {
          setCookDialogError('Cloud sync is currently unavailable offline. Reconnect to save your cook log.');
          return;
        }

        state.cookDialog.saving = true;
        setCookDialogError('');
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = state.authUser ? 'Saving…' : 'Signing in…';
        }

        try {
          if (mode === 'edit' && logId) {
            const res = await cloudSync.updateCookLog(logId, {
              recipeTitle: recipe.title,
              cookedOn,
              note,
              scale
            });
            logDialog.close('saved');
            showToast(res && res.queuedOffline ? 'Saved offline · will sync when online' : 'Cook entry updated');
          } else {
            const prevCount = getRecipeCookCount(recipe.slug);
            const res = await cloudSync.createCookLog({
              recipeSlug: recipe.slug,
              recipeTitle: recipe.title,
              cookedOn,
              note,
              scale
            });
            if (!res) {
              // Redirected from 127.0.0.1 to localhost
              return;
            }
            logDialog.close('saved');
            const nextCount = Math.max(prevCount + 1, getRecipeCookCount(recipe.slug));
            showToast(
              res.queuedOffline
                ? `Logged offline (${nextCount}×) · will sync when online`
                : `Logged! Made ${nextCount} ${nextCount === 1 ? 'time' : 'times'}`
            );
          }
        } catch (err) {
          const popupBlocked = cloudSync && cloudSync.isPopupFallbackError(err);
          if (popupBlocked) {
            state.authFallbackNeeded = true;
            setCookDialogError(
              'Sign-in popup could not open here.',
              { showOpenInBrowser: true }
            );
          } else {
            setCookDialogError(err && err.message ? err.message : 'Could not save cook entry.');
          }
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = mode === 'edit'
              ? 'Save Changes'
              : state.authUser
                ? 'Save Cook'
                : 'Sign In & Save';
          }
          state.cookDialog.saving = false;
        }
      });
    }

    const deleteDialog = document.getElementById('cook-delete-dialog');
    setupDialogLightDismissFallback(deleteDialog);
    if (deleteDialog) {
      deleteDialog.addEventListener('close', async () => {
        const result = deleteDialog.returnValue;
        deleteDialog.returnValue = '';
        const target = state.pendingDeleteLog;
        state.pendingDeleteLog = null;
        if (result !== 'delete' || !target || !cloudSync) return;
        try {
          const res = await cloudSync.deleteCookLog(target.id);
          showToast(res && res.queuedOffline ? 'Deleted offline · will sync when online' : 'Cook entry deleted');
        } catch (_) {
          showToast('Could not delete cook entry');
        }
      });
    }
  }

  function applyMergedUserState(cloudData, { mergeLocal = false } = {}) {
    const nextFavs = new Set(cloudData ? cloudData.favorites : []);
    const nextItems = [];
    const seenSlugs = new Set();
    const nextChecked = {};

    if (cloudData && cloudData.grocery) {
      for (const item of cloudData.grocery.items || []) {
        if (!item || !item.slug || seenSlugs.has(item.slug)) continue;
        seenSlugs.add(item.slug);
        nextItems.push({ slug: item.slug, scale: item.scale });
      }
      Object.assign(nextChecked, cloudData.grocery.checked || {});
    }

    let addedLocal = false;
    if (mergeLocal) {
      for (const slug of state.favorites) {
        if (!nextFavs.has(slug)) {
          nextFavs.add(slug);
          addedLocal = true;
        }
      }
      for (const item of state.grocery.items || []) {
        if (!item || !item.slug || seenSlugs.has(item.slug)) continue;
        seenSlugs.add(item.slug);
        nextItems.push({ slug: item.slug, scale: item.scale });
        addedLocal = true;
      }
      for (const [k, v] of Object.entries(state.grocery.checked || {})) {
        if (v && !nextChecked[k] && seenSlugs.has(k.split(':')[0])) {
          nextChecked[k] = true;
          addedLocal = true;
        }
      }
    }

    applyingCloudUserState = true;
    try {
      state.favorites = nextFavs;
      state.grocery = { items: nextItems, checked: nextChecked };
      saveFavorites({ skipCloud: true });
      saveGrocery({ skipCloud: true });
    } finally {
      applyingCloudUserState = false;
    }

    return addedLocal;
  }

  async function initCloudSyncAsync() {
    try {
      const mod = await import('./cloud-sync.js');
      cloudSync = mod;
      await mod.initCloudSync({
        onAuthChange: (user) => {
          const prevUid = state.authUser ? state.authUser.uid : '';
          const nextUid = user ? user.uid : '';
          if (prevUid !== nextUid) {
            userStateHydrated = false;
            pendingLocalUserStateChange = false;
          }
          state.authReady = true;
          state.authUser = user
            ? {
                uid: user.uid,
                displayName: user.displayName || '',
                email: user.email || ''
              }
            : null;
          state.syncError = '';
          if (!user) {
            state.cookLogs = [];
            state.syncFromCache = false;
            state.syncPending = false;
            rebuildCookLogIndex();
            clearCookLogsCache();
          }
          render();
        },
        onLogsChange: (logs, meta) => {
          state.cookLogs = Array.isArray(logs) ? logs : [];
          state.syncFromCache = Boolean(meta && meta.fromCache);
          state.syncPending = Boolean(meta && meta.hasPendingWrites);
          state.syncError = '';
          rebuildCookLogIndex();
          if (state.authUser) {
            saveCookLogsCache(state.authUser.uid, state.cookLogs);
          }
          render();
        },
        onUserStateChange: (cloudData, meta) => {
          if (!state.authUser) return;
          const uid = state.authUser.uid;
          const prevSyncedUid = getSyncedUid();

          // Ignore transient offline cache-miss before server confirms whether userState exists
          if (meta && meta.fromCache && !meta.exists) return;

          userStateHydrated = true;

          if (!meta || !meta.exists) {
            const hadPending = pendingLocalUserStateChange;
            pendingLocalUserStateChange = false;
            setSyncedUid(uid);
            if (hadPending || state.favorites.size > 0 || state.grocery.items.length > 0) {
              syncUserStateToCloud();
            }
            return;
          }

          const shouldMergeLocal = prevSyncedUid !== uid || pendingLocalUserStateChange;
          pendingLocalUserStateChange = false;
          const addedLocal = applyMergedUserState(cloudData, { mergeLocal: shouldMergeLocal });
          setSyncedUid(uid);
          if (shouldMergeLocal && addedLocal) {
            syncUserStateToCloud();
          }
          render();
        },
        onSyncError: (_wrapped, rawErr) => {
          const msg = rawErr && rawErr.message ? rawErr.message : 'Unable to sync cook log right now.';
          state.syncError = msg.includes('Missing or insufficient permissions')
            ? 'Sync paused: Firestore permission check failed. Please sign in again.'
            : 'Unable to sync cook log right now.';
          render();
        }
      });
    } catch (_) {
      state.cloudAvailable = false;
      state.authReady = true;
      render();
    }
  }

  /* ---------------- Global Listeners & Boot ---------------- */

  window.addEventListener('online', () => {
    if (!cloudSync) {
      state.cloudAvailable = true;
      initCloudSyncAsync();
    } else {
      render();
    }
  });

  window.addEventListener('offline', () => {
    render();
  });

  window.addEventListener('hashchange', () => {
    const prevView = state.view;
    applyRouteFromHash();
    if (state.view !== 'recipe' && prevView === 'recipe') {
      state.surpriseActive = false;
      releaseWakeLock();
    }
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
    initCookDialogs();
    if (document.documentElement.dataset.theme === 'dark') {
      const meta = document.getElementById('meta-theme-color');
      if (meta) meta.setAttribute('content', '#C73F24');
    }

    try {
      const resp = await fetch('./data/recipes.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.recipes = data.recipes || [];
      state.categories = data.categories || [];
      applyRouteFromHash();
      render();
    } catch (err) {
      const app = document.getElementById('app');
      if (app) {
        app.innerHTML = `<div class="loading-state">Could not load recipes (${esc(err.message)}).</div>`;
      }
    }

    // Boot cloud sync asynchronously so core recipes render immediately offline or online
    initCloudSyncAsync();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
