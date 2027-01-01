/* Lion — vanilla JS single-page app. No frameworks, no build step. */
(function () {
  'use strict';

  // ------------------------------------------------------------------ constants

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const PALETTE = ['#22c55e', '#f97316', '#3b82f6', '#ec4899', '#eab308', '#14b8a6', '#8b5cf6', '#78716c', '#059669', '#84cc16', '#06b6d4', '#0ea5e9', '#e0523f', '#64748b'];
  const TX_PAGE = 25;
  const ROUTES = ['dashboard', 'transactions', 'categories', 'import'];
  const SOURCE_BADGE = { bank: 'Bank', pluxee: 'Pluxee' };
  const SOURCE_SEG = { bank: 'Bank', pluxee: 'Meal tickets' };
  const ALLOWED_UPLOAD = /\.(xlsx|xlsm|pdf)$/i;
  const MAX_FILES = 20;
  const THEME_KEY = 'lion-theme';

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ------------------------------------------------------------------ state

  const state = {
    meta: null,
    categories: [],
    year: null, // number | 'all' | null (no data)
    month: null, // 1..12 | null = all months
    source: null, // 'bank' | 'pluxee' | null = all sources
    route: 'dashboard',
    tx: { search: '', type: 'all', category: 'all', merchant: '', includeExcluded: false, sort: 'date_desc' },
    txData: null, // { items, total, limit, offset }
    categoriesData: null,
    importsData: null,
    stagedFiles: [], // File objects waiting to be uploaded
    lastImport: null, // response of the most recent upload
  };

  let routeSeq = 0;
  let txSeq = 0;
  let importing = false;
  let searchTimer = null;
  let categoryColor = '#64748b';

  // ------------------------------------------------------------------ helpers

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  function icon(name, cls) {
    return `<svg class="icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#${name}"></use></svg>`;
  }

  function fmtNumber(cents) {
    return nf2.format(Math.abs(Number(cents) || 0) / 100);
  }

  /** "1,234.50 RON" (absolute value; sign is rendered separately where needed). */
  function fmtMoney(cents) {
    return `${fmtNumber(cents)} RON`;
  }

  /** "-1,234.50 RON" or "+1,234.50 RON". */
  function fmtSignedMoney(cents) {
    const n = Number(cents) || 0;
    return `${n > 0 ? '+' : n < 0 ? '-' : ''}${fmtMoney(n)}`;
  }

  function trim1(n) {
    return (Math.round(n * 10) / 10).toString().replace(/\.0$/, '');
  }

  function fmtCompact(cents) {
    const v = Math.abs(Number(cents) || 0) / 100;
    if (v >= 1e6) return `${trim1(v / 1e6)}M`;
    if (v >= 1000) return `${trim1(v / 1000)}k`;
    if (v >= 100) return String(Math.round(v));
    return trim1(v);
  }

  function fmtPct(pct) {
    return `${(Number(pct) || 0).toFixed(1)}%`;
  }

  function parseIso(iso) {
    const [y, m, d] = String(iso || '').slice(0, 10).split('-').map(Number);
    return new Date(y || 1970, (m || 1) - 1, d || 1);
  }

  function fmtDateShort(iso) {
    if (!iso) return '';
    const d = parseIso(iso);
    return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
  }

  function fmtRange(from, to) {
    if (!from && !to) return '';
    if (!from || !to || from === to) return fmtDateShort(from || to);
    return `${fmtDateShort(from)} – ${fmtDateShort(to)}`;
  }

  /** SQLite datetime('now') is UTC: "YYYY-MM-DD HH:MM:SS" → local "31 Dec 2026, 15:59". */
  function fmtDateTime(value) {
    if (!value) return '';
    const d = new Date(String(value).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return String(value);
    const hhmm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}, ${hhmm}`;
  }

  function fmtBytes(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : (many || one + 's')}`;
  }

  function rgba(hex, alpha) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return `rgba(100, 116, 139, ${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function periodLabel(period) {
    if (!period || period.allTime || period.year === 'all' || !period.year) return 'All time';
    return period.month ? `${MONTHS[period.month - 1]} ${period.year}` : `All of ${period.year}`;
  }

  function sourceShort(source) {
    return SOURCE_BADGE[source] || source || '';
  }

  // ------------------------------------------------------------------ theme

  function storedTheme() {
    try {
      const value = localStorage.getItem(THEME_KEY);
      if (value === 'light' || value === 'dark') return value;
      const legacy = localStorage.getItem('ledger-theme');
      return legacy === 'light' || legacy === 'dark' ? legacy : null;
    } catch (err) {
      return null;
    }
  }

  function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const btn = $('#theme-toggle');
    if (!btn) return;
    btn.setAttribute('aria-checked', String(dark));
    btn.setAttribute('title', dark ? 'Switch to day theme' : 'Switch to night theme');
    const label = $('#theme-toggle-label');
    if (label) label.textContent = dark ? 'Night' : 'Day';
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (err) {
      // Private browsing or storage disabled: the switch still works for this page.
    }
  }

  function initTheme() {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    const btn = $('#theme-toggle');
    if (btn) btn.addEventListener('click', toggleTheme);

    // Follow live OS theme changes only while the user hasn't picked one explicitly.
    const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (media) {
      const onSystemChange = (evt) => {
        if (!storedTheme()) applyTheme(evt.matches ? 'dark' : 'light');
      };
      if (media.addEventListener) media.addEventListener('change', onSystemChange);
      else if (media.addListener) media.addListener(onSystemChange);
    }
  }

  function api(path, options) {
    const opts = options || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init)
      .catch(() => {
        throw new Error('Cannot reach the local server. Is it still running?');
      })
      .then(async (res) => {
        let data = null;
        try {
          data = await res.json();
        } catch (err) {
          data = null;
        }
        if (!res.ok) {
          throw new Error((data && data.error) || `Request failed (${res.status}).`);
        }
        return data;
      });
  }

  // ------------------------------------------------------------------ toasts

  function toast(message, type) {
    const kind = type || 'success';
    const root = $('#toasts');
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.setAttribute('role', 'status');
    el.innerHTML = `${icon(kind === 'success' ? 'i-check' : kind === 'error' ? 'i-alert' : 'i-info')}<span>${esc(message)}</span>`;
    const remove = () => {
      if (!el.isConnected || el.classList.contains('leaving')) return;
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 220);
    };
    el.addEventListener('click', remove);
    root.appendChild(el);
    while (root.children.length > 4) root.firstElementChild.remove();
    setTimeout(remove, kind === 'error' ? 6500 : 4200);
  }

  // ------------------------------------------------------------------ confirm dialog

  function confirmDialog(options) {
    const opts = options || {};
    const dlg = $('#confirm-dialog');
    $('#confirm-title').textContent = opts.title || 'Are you sure?';
    $('#confirm-message').textContent = opts.message || '';
    $('#confirm-ok').textContent = opts.confirmLabel || 'Confirm';
    $('#confirm-cancel').textContent = opts.cancelLabel || 'Cancel';
    $('#confirm-ok').className = `btn ${opts.danger === false ? 'btn-primary' : 'btn-danger'}`;
    dlg.returnValue = '';
    return new Promise((resolve) => {
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        resolve(dlg.returnValue === 'ok');
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
    });
  }

  // ------------------------------------------------------------------ meta + routing

  async function refreshMeta() {
    const meta = await api('/api/meta');
    state.meta = meta;
    state.categories = meta.categories;
    const years = meta.years.map((y) => y.year);
    if (state.year === 'all' && years.length > 0) {
      // Keep the all-time selection while the ledger still has data.
    } else if (state.year == null || !years.includes(state.year)) {
      state.year = years.length ? years[0] : null;
    }
    if (state.source) {
      // Keep the source filter only while that source still has transactions.
      const match = meta.sources.find((s) => s.id === state.source);
      if (!match || match.count === 0) state.source = null;
    }
    renderSidebar();
    return meta;
  }

  function renderSidebar() {
    const el = $('#sidebar-stat');
    const meta = state.meta;
    if (!el || !meta) return;
    const totals = meta.totals;
    if (!totals.all) {
      el.innerHTML = '<strong>No data yet</strong>Import a bank statement or a meal-ticket list to get started.';
      return;
    }
    const bank = (meta.sources.find((s) => s.id === 'bank') || {}).count || 0;
    const pluxee = (meta.sources.find((s) => s.id === 'pluxee') || {}).count || 0;
    const pct = Math.max(0, Math.min(100, Math.round((totals.counted / totals.all) * 100)));
    el.innerHTML =
      `<strong>${plural(totals.counted, 'transaction')} counted</strong>` +
      `<span class="bar"><i style="width:${pct}%"></i></span>` +
      `${bank} bank · ${pluxee} meal tickets` +
      (totals.excluded ? ` · ${totals.excluded} excluded` : '');
  }

  function routeFromPath(pathname) {
    const raw = String(pathname || '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    return ROUTES.includes(raw) ? raw : null;
  }

  function legacyHashRoute() {
    const m = String(location.hash || '').match(/^#\/?([a-z]+)/i);
    if (!m) return null;
    const route = m[1].toLowerCase();
    return ROUTES.includes(route) ? route : null;
  }

  function currentRoute() {
    const fromPath = routeFromPath(location.pathname);
    if (fromPath) return fromPath;
    if (location.pathname === '/' || location.pathname === '/index.html') {
      return legacyHashRoute() || 'dashboard';
    }
    return 'dashboard';
  }

  function navigate(path, opts) {
    if (opts && opts.replace) history.replaceState(null, '', path);
    else history.pushState(null, '', path);
    handleRoute();
  }

  function setActiveNav(route) {
    document.querySelectorAll('#nav .nav-link').forEach((link) => {
      const active = link.dataset.route === route;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  function handleRoute() {
    const legacy = legacyHashRoute();
    if (legacy && (location.pathname === '/' || location.pathname === '/index.html')) {
      history.replaceState(null, '', '/' + legacy);
    }
    const route = currentRoute();
    state.route = route;
    setActiveNav(route);
    hideTooltip();
    if (route === 'transactions') return renderTransactions();
    if (route === 'categories') return renderCategories();
    if (route === 'import') return renderImport();
    return renderDashboard();
  }

  function rerenderCurrent() {
    if (state.route === 'transactions') return renderTransactions();
    if (state.route === 'categories') return renderCategories();
    if (state.route === 'import') return renderImport();
    return renderDashboard();
  }

  function periodControls() {
    const meta = state.meta;
    const years = meta.years.map((y) => y.year);
    const allTimeSelected = state.year === 'all';
    const yearOptions = years.length
      ? `<option value="all"${allTimeSelected ? ' selected' : ''}>All time</option>` +
        years.map((y) => `<option value="${y}"${y === state.year ? ' selected' : ''}>${y}</option>`).join('')
      : '<option value="">No data</option>';
    const monthOptions =
      `<option value=""${state.month == null ? ' selected' : ''}>All months</option>` +
      MONTHS.map((m, i) => `<option value="${i + 1}"${state.month === i + 1 ? ' selected' : ''}>${m}</option>`).join('');
    const monthDisabled = !years.length || allTimeSelected;
    const segments =
      `<button type="button" class="seg-btn${state.source == null ? ' active' : ''}" data-source="" aria-pressed="${state.source == null}">All</button>` +
      meta.sources
        .map(
          (s) =>
            `<button type="button" class="seg-btn${state.source === s.id ? ' active' : ''}" data-source="${esc(s.id)}" aria-pressed="${state.source === s.id}" title="${esc(s.label)} · ${plural(s.count, 'transaction')}">` +
            `<span class="dot ${esc(s.id)}"></span>${esc(SOURCE_SEG[s.id] || s.label)}<span class="seg-count">${s.count}</span></button>`
        )
        .join('');
    return (
      `<div class="period" role="group" aria-label="Filters">` +
      `<select class="select" data-period="year" aria-label="Year"${years.length ? '' : ' disabled'}>${yearOptions}</select>` +
      `<select class="select" data-period="month" aria-label="Month"${monthDisabled ? ' disabled' : ''}>${monthOptions}</select>` +
      `<div class="segmented" role="group" aria-label="Source">${segments}</div>` +
      `</div>`
    );
  }

  function pageHead(title, subHtml, actionsHtml) {
    return (
      `<header class="page-head"><div class="page-title"><h1>${esc(title)}</h1>` +
      `<p class="page-sub"${subHtml.id ? ` id="${subHtml.id}"` : ''}>${subHtml.html}</p></div>` +
      (actionsHtml ? `<div class="page-actions">${actionsHtml}</div>` : '') +
      `</header>`
    );
  }

  function loadingHtml(label) {
    return `<div class="loading"><span class="spinner"></span><span>${esc(label || 'Loading…')}</span></div>`;
  }

  function errorCardHtml(message) {
    return (
      `<div class="card"><div class="empty">` +
      `<span class="empty-icon" style="background:var(--coral-soft);color:var(--coral-dark)">${icon('i-alert')}</span>` +
      `<h3>Something went wrong</h3><p>${esc(message)}</p>` +
      `<button type="button" class="btn btn-ghost" data-action="retry">${icon('i-refresh')}Try again</button>` +
      `</div></div>`
    );
  }

  // ------------------------------------------------------------------ dashboard

  function miniEmpty(iconName, title, text) {
    return (
      `<div class="empty" style="padding:34px 16px 26px">` +
      `<span class="empty-icon">${icon(iconName)}</span>` +
      `<h3>${esc(title)}</h3><p>${esc(text)}</p></div>`
    );
  }

  function emptyDashboardHtml() {
    return (
      `<div class="card"><div class="empty">` +
      `<span class="empty-icon" style="background:var(--emerald-soft);color:var(--emerald-dark)">${icon('i-wallet')}</span>` +
      `<h3>Welcome to Lion</h3>` +
      `<p>Import your Raiffeisen bank statement (.xlsx) or your Pluxee meal-ticket list (.pdf) and this dashboard will show where your money goes.</p>` +
      `<a class="btn btn-accent" href="/import">${icon('i-upload')}Import your first file</a>` +
      `</div></div>`
    );
  }

  function deltaBadge(pct, prevLabel, invert) {
    if (pct == null) return `<span class="delta flat">—</span><span>No data for ${esc(prevLabel)}</span>`;
    const up = pct > 0;
    const cls = pct === 0 ? 'flat' : invert ? (up ? 'bad' : 'good') : up ? 'good' : 'bad';
    const ic = pct === 0 ? 'i-arrow-right' : up ? 'i-arrow-up-right' : 'i-arrow-down-left';
    return `<span class="delta ${cls}">${icon(ic)}${Math.abs(pct).toFixed(1)}%</span><span>vs ${esc(prevLabel)}</span>`;
  }

  function moneyValue(cents) {
    return `<span>${fmtNumber(cents)}</span><span class="cur">RON</span>`;
  }

  function summaryCardsHtml(summary, period) {
    const prev = summary.previous;
    const allTime = !!(period.allTime || period.year === 'all' || !period.year);
    const prevLabel = period.prevMonth ? `${MONTHS[period.prevMonth - 1]} ${period.prevYear}` : String(period.prevYear);
    const hasPrev = prev.count > 0;

    const incomeFoot = allTime ? '<span>Across all years</span>' : deltaBadge(summary.deltas.incomePct, prevLabel, false);
    const expenseFoot = allTime ? '<span>Across all years</span>' : deltaBadge(summary.deltas.expensesPct, prevLabel, true);

    let netFoot;
    if (allTime || !hasPrev) {
      netFoot = '<span>Income minus expenses</span>';
    } else {
      const d = summary.deltas.netCents;
      const cls = d === 0 ? 'flat' : d > 0 ? 'good' : 'bad';
      const ic = d === 0 ? 'i-arrow-right' : d > 0 ? 'i-arrow-up-right' : 'i-arrow-down-left';
      netFoot = `<span class="delta ${cls}">${icon(ic)}${d === 0 ? '0.00' : fmtSignedMoney(d)}</span><span>vs ${esc(prevLabel)}</span>`;
    }

    const rate = summary.savingsRate;
    const meterWidth = rate == null ? 0 : Math.max(0, Math.min(100, rate));
    const savingsFoot =
      rate == null
        ? '<span>No income in this period</span>'
        : rate >= 0
          ? '<span>of income kept</span>'
          : '<span>Spending exceeds income</span>';
    const savingsValue = rate == null ? '—' : `${rate.toFixed(1)}<span class="cur">%</span>`;

    const card = (kind, iconName, label, value, foot, extra) =>
      `<article class="card stat-card ${kind}">` +
      `<div class="stat-top"><span class="stat-chip">${icon(iconName)}</span><span>${esc(label)}</span></div>` +
      `<div class="stat-value">${value}</div>${extra || ''}<div class="stat-foot">${foot}</div></article>`;

    return (
      `<section class="stats-grid" aria-label="Summary">` +
      card('income', 'i-arrow-down-left', 'Income', moneyValue(summary.incomeCents), incomeFoot) +
      card('expense', 'i-arrow-up-right', 'Expenses', moneyValue(summary.expensesCents), expenseFoot) +
      card('net', 'i-wallet', 'Net cash flow', moneyValue(summary.netCents), netFoot) +
      card('savings', 'i-trend-up', 'Savings rate', savingsValue, savingsFoot, `<div class="meter" aria-hidden="true"><i style="width:${meterWidth}%"></i></div>`) +
      `</section>`
    );
  }

  function niceCeil(cents) {
    if (!(cents > 0)) return 100000;
    const pow = Math.pow(10, Math.floor(Math.log10(cents)));
    const n = cents / pow;
    const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : n <= 6 ? 6 : 10;
    return step * pow;
  }

  function monthlyChartHtml(monthly, selectedMonth, year) {
    const W = 760;
    const H = 300;
    const left = 48;
    const right = 10;
    const top = 14;
    const bottom = 30;
    const innerW = W - left - right;
    const innerH = H - top - bottom;
    const allTime = year === 'all' || year == null;
    const maxVal = monthly.reduce((m, row) => Math.max(m, row.incomeCents, row.expensesCents), 0);

    if (maxVal <= 0) {
      return (
        `<div class="empty" style="padding:34px 12px 26px">` +
        `<span class="empty-icon">${icon('i-calendar')}</span>` +
        `<h3>${allTime ? 'No activity yet' : `No activity in ${esc(String(year))}`}</h3>` +
        `<p>${selectedMonth ? 'Try another month, year or source filter.' : 'There are no transactions for this selection yet.'}</p></div>`
      );
    }

    const scaleMax = niceCeil(maxVal);
    const groupW = innerW / 12;
    const barW = Math.min(14, Math.max(8, groupW * 0.18));
    const gap = 3;
    const yOf = (v) => top + innerH * (1 - v / scaleMax);

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const value = (scaleMax * i) / 4;
      const y = yOf(value);
      grid += `<line class="chart-grid${i === 0 ? ' base' : ''}" x1="${left}" x2="${W - right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
      grid += `<text class="axis-label" x="${left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${fmtCompact(value)}</text>`;
    }

    let bands = '';
    let bars = '';
    let labels = '';
    let hits = '';
    for (const row of monthly) {
      const idx = row.month - 1;
      const gx = left + idx * groupW;
      const cx = gx + groupW / 2;
      const active = selectedMonth === row.month;
      const dim = selectedMonth != null && !active;
      if (active) {
        bands += `<rect class="month-band" x="${(gx + 2).toFixed(1)}" y="${top - 6}" width="${(groupW - 4).toFixed(1)}" height="${innerH + 10}" rx="10"/>`;
      }
      if (row.incomeCents > 0) {
        const h = Math.max(2, innerH * (row.incomeCents / scaleMax));
        bars += `<rect class="${dim ? 'bar-income dim' : 'bar-income'}" x="${(cx - gap / 2 - barW).toFixed(1)}" y="${(top + innerH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>`;
      }
      if (row.expensesCents > 0) {
        const h = Math.max(2, innerH * (row.expensesCents / scaleMax));
        bars += `<rect class="${dim ? 'bar-expense dim' : 'bar-expense'}" x="${(cx + gap / 2).toFixed(1)}" y="${(top + innerH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>`;
      }
      labels += `<text class="month-label${active ? ' active' : ''}" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${MONTHS_SHORT[idx]}</text>`;
      const title = allTime ? `${MONTHS[idx]} · all time` : `${MONTHS[idx]} ${year}`;
      const actionAttrs = allTime ? '' : ` data-action="select-month" data-month="${row.month}" role="button" tabindex="0"`;
      hits +=
        `<rect class="month-hit" x="${gx.toFixed(1)}" y="${top - 6}" width="${groupW.toFixed(1)}" height="${innerH + 22}" rx="8"${actionAttrs}` +
        ` data-tt-kind="month" data-tt-title="${esc(title)}"` +
        ` data-tt-income="${esc(fmtMoney(row.incomeCents))}" data-tt-expense="${esc(fmtMoney(row.expensesCents))}"` +
        ` data-tt-net="${esc(fmtSignedMoney(row.incomeCents - row.expensesCents))}"` +
        ` aria-label="${esc(title)}: income ${esc(fmtMoney(row.incomeCents))}, expenses ${esc(fmtMoney(row.expensesCents))}"></rect>`;
    }

    const chartLabel = allTime ? 'all time' : String(year);
    return (
      `<div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly income and expenses for ${esc(chartLabel)}">` +
      `${bands}${grid}${bars}${labels}${hits}</svg></div>`
    );
  }

  function donutHtml(categories, totalCents) {
    if (!categories.length || totalCents <= 0) {
      return miniEmpty('i-tags', 'No spending yet', 'Expenses in the selected period will be grouped by category here.');
    }
    const R = 70;
    const C = 2 * Math.PI * R;
    const gap = categories.length > 1 ? 1.6 : 0;
    let offset = 0;
    let segs = '';
    for (const c of categories) {
      const frac = c.amountCents / totalCents;
      const full = frac * C;
      const len = Math.max(full - gap, 0.6);
      const color = c.color || '#94a3b8';
      const label = `${c.emoji ? c.emoji + ' ' : ''}${c.name}`;
      segs +=
        `<circle class="donut-seg" cx="90" cy="90" r="${R}" stroke="${esc(color)}"` +
        ` stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"` +
        ` data-action="open-category" data-category="${c.id == null ? 'uncategorized' : c.id}" role="button" tabindex="0"` +
        ` data-tt-kind="slice" data-tt-title="${esc(label)}" data-tt-amount="${esc(fmtMoney(c.amountCents))}"` +
        ` data-tt-pct="${esc(fmtPct(c.pct))}" data-tt-count="${c.count}"` +
        ` aria-label="${esc(label)}: ${esc(fmtMoney(c.amountCents))}">` +
        `<title>${esc(label)}: ${esc(fmtMoney(c.amountCents))} (${esc(fmtPct(c.pct))})</title></circle>`;
      offset += full;
    }
    const totalStr = fmtNumber(totalCents);
    const totalSize = totalStr.length > 11 ? 'font-size:15px' : totalStr.length > 9 ? 'font-size:17px' : '';
    const legend = categories
      .map((c) => {
        const color = c.color || '#94a3b8';
        return (
          `<button type="button" class="cat-legend-item" data-action="open-category" data-category="${c.id == null ? 'uncategorized' : c.id}"` +
          ` title="${esc(plural(c.count, 'transaction'))} · click to view">` +
          `<span class="cat-dot" style="background:${esc(color)}"></span>` +
          `<span class="cat-legend-name">${c.emoji ? `<em>${esc(c.emoji)}</em>` : ''}<span>${esc(c.name)}</span></span>` +
          `<span class="cat-legend-pct">${fmtPct(c.pct)}</span>` +
          `<span class="cat-legend-amount">${fmtMoney(c.amountCents)}</span></button>`
        );
      })
      .join('');
    return (
      `<div class="donut-layout">` +
      `<div class="donut-wrap"><svg class="donut-svg" viewBox="0 0 180 180" role="img" aria-label="Spending by category">${segs}</svg>` +
      `<div class="donut-center"><small>Spent</small><span class="donut-total" style="${totalSize}">${totalStr}</span><span class="cur">RON</span></div></div>` +
      `<div class="cat-legend">${legend}</div></div>`
    );
  }

  function merchantsHtml(merchants, totalExpenses) {
    if (!merchants.length) {
      return miniEmpty('i-transactions', 'No expenses yet', 'Companies and places you pay will be ranked here.');
    }
    const top = merchants.slice(0, 8);
    const max = top[0].amountCents || 1;
    const rows = top
      .map((m, i) => {
        const share = totalExpenses > 0 ? (m.amountCents / totalExpenses) * 100 : 0;
        return (
          `<button type="button" class="merchant-row" data-action="open-merchant" data-merchant="${esc(m.merchant)}" title="Show ${esc(m.merchant)} transactions">` +
          `<span class="merchant-rank">${String(i + 1).padStart(2, '0')}</span>` +
          `<span class="merchant-main">` +
          `<span class="merchant-line"><span class="merchant-name">${esc(m.merchant)}</span><span class="merchant-amount">${fmtMoney(m.amountCents)}</span></span>` +
          `<span class="merchant-bar"><i style="width:${Math.max(4, Math.round((m.amountCents / max) * 100))}%"></i></span>` +
          `<span class="merchant-meta">${plural(m.count, 'payment')} · ${share.toFixed(1)}% of spending</span>` +
          `</span></button>`
        );
      })
      .join('');
    return `<div class="merchant-list">${rows}</div>`;
  }

  function largestHtml(largest) {
    if (!largest.length) {
      return miniEmpty('i-transactions', 'No expenses yet', 'Biggest payments in the selected period will be ranked here.');
    }
    const rows = largest
      .map((t) => {
        const d = parseIso(t.date);
        const color = t.categoryColor || '#94a3b8';
        const cat = t.categoryName
          ? `${t.categoryEmoji ? esc(t.categoryEmoji) + ' ' : ''}${esc(t.categoryName)}`
          : 'Uncategorized';
        return (
          `<button type="button" class="largest-row" data-action="open-merchant" data-merchant="${esc(t.merchant)}" title="Show ${esc(t.merchant)} transactions">` +
          `<span class="date-badge"><b>${d.getDate()}</b><span>${MONTHS_SHORT[d.getMonth()]}</span></span>` +
          `<span class="largest-main">` +
          `<span class="largest-merchant"><span>${esc(t.merchant)}</span><span class="source-badge ${esc(t.source)}">${esc(sourceShort(t.source))}</span></span>` +
          `${t.description ? `<span class="largest-desc">${esc(t.description)}</span>` : ''}` +
          `</span>` +
          `<span class="largest-cat"><span class="cat-dot" style="background:${esc(color)}"></span>${cat}</span>` +
          `<span class="amount ${t.amountCents >= 0 ? 'pos' : 'neg'}">${fmtSignedMoney(t.amountCents)}</span>` +
          `</button>`
        );
      })
      .join('');
    return `<div class="largest-list">${rows}</div>`;
  }

  function yearlyTableHtml(yearly, currentYear) {
    const rows = yearly
      .map((row) => {
        const rate = row.incomeCents > 0 ? Math.round((row.netCents / row.incomeCents) * 1000) / 10 : null;
        return (
          `<tr class="clickable${row.year === currentYear ? ' selected-row' : ''}" data-action="select-year" data-year="${row.year}" tabindex="0" role="button" aria-label="Show ${row.year}">` +
          `<td><span class="year-pill">${icon('i-calendar')}${row.year}</span></td>` +
          `<td class="num">${row.count}</td>` +
          `<td class="num" style="color:var(--emerald-dark)">${fmtMoney(row.incomeCents)}</td>` +
          `<td class="num">${fmtMoney(row.expensesCents)}</td>` +
          `<td class="num"><strong>${fmtSignedMoney(row.netCents)}</strong></td>` +
          `<td class="num">${rate == null ? '—' : `${rate.toFixed(1)}%`}</td></tr>`
        );
      })
      .join('');
    return (
      `<div class="table-wrap"><table class="data-table">` +
      `<thead><tr><th>Year</th><th class="num">Transactions</th><th class="num">Income</th><th class="num">Expenses</th><th class="num">Net</th><th class="num">Savings rate</th></tr></thead>` +
      `<tbody>${rows}</tbody></table></div>`
    );
  }

  function dashboardHtml(dash) {
    const p = dash.period;
    const allTime = !!p.allTime || p.year == null;
    const periodName = allTime ? 'All time' : String(p.year);
    const scope = `${periodLabel(p)} · ${p.source ? SOURCE_SEG[p.source] || SOURCE_BADGE[p.source] : 'All sources'}`;
    const yearIncome = dash.monthly.reduce((s, m) => s + m.incomeCents, 0);
    const yearExpenses = dash.monthly.reduce((s, m) => s + m.expensesCents, 0);
    const chartFoot =
      `<div class="chart-foot">` +
      (p.month
        ? `<span class="chip">${icon('i-calendar')}${esc(MONTHS[p.month - 1])} ${p.year}<button type="button" data-action="clear-month" aria-label="Show all months" title="Show all months">${icon('i-x')}</button></span>`
        : allTime
          ? `<span>Income vs expenses aggregated across all years.</span>`
          : `<span>Click a bar to focus the dashboard on that month.</span>`) +
      `<span>${allTime ? 'All time' : `${p.year} so far`}: ${fmtMoney(yearIncome)} in · ${fmtMoney(yearExpenses)} out</span>` +
      `</div>`;

    const cards = [
      `<div class="dash-row">` +
        `<section class="card chart-card">` +
          `<div class="card-head"><div><h2>Cash flow</h2><p class="card-sub">Income vs expenses per month · ${periodName}</p></div>` +
          `<div class="legend-inline"><span><i class="legend-swatch"></i>Income</span><span><i class="legend-swatch expense"></i>Expenses</span></div></div>` +
          `<div class="card-body">${monthlyChartHtml(dash.monthly, p.month, allTime ? 'all' : p.year)}${chartFoot}</div>` +
        `</section>` +
        `<section class="card">` +
          `<div class="card-head"><div><h2>Spending by category</h2><p class="card-sub">Where your money went · ${esc(periodLabel(p))}</p></div>` +
          `<button type="button" class="card-link" data-action="open-transactions">All transactions${icon('i-arrow-right')}</button></div>` +
          `<div class="card-body">${donutHtml(dash.categories, dash.summary.expensesCents)}</div>` +
        `</section>` +
      `</div>`,
      `<div class="dash-row flip">` +
        `<section class="card">` +
          `<div class="card-head"><div><h2>Top merchants</h2><p class="card-sub">Places you paid the most · ${esc(periodLabel(p))}</p></div></div>` +
          `<div class="card-body">${merchantsHtml(dash.merchants, dash.summary.expensesCents)}</div>` +
        `</section>` +
        `<section class="card">` +
          `<div class="card-head"><div><h2>Largest expenses</h2><p class="card-sub">Biggest single payments · ${esc(periodLabel(p))}</p></div>` +
          `<button type="button" class="card-link" data-action="open-transactions">View all${icon('i-arrow-right')}</button></div>` +
          `<div class="card-body">${largestHtml(dash.largest)}</div>` +
        `</section>` +
      `</div>`,
      `<section class="card yearly-card">` +
        `<div class="card-head"><div><h2>Yearly overview</h2><p class="card-sub">All years in your ledger · click a year to switch to it</p></div></div>` +
        `${dash.yearly.length ? yearlyTableHtml(dash.yearly, p.year) : miniEmpty('i-calendar', 'No years yet', 'Import transactions to see a yearly summary.')}` +
      `</section>`,
    ].join('');

    return (
      pageHead('Dashboard', { html: esc(scope) }, periodControls()) +
      summaryCardsHtml(dash.summary, p) +
      cards
    );
  }

  async function renderDashboard() {
    const seq = ++routeSeq;
    const view = $('#view');
    if (!state.meta || state.meta.totals.all === 0) {
      view.innerHTML = pageHead('Dashboard', { html: 'Your money at a glance' }) + emptyDashboardHtml();
      return;
    }
    view.innerHTML =
      pageHead('Dashboard', { html: 'Loading…' }, periodControls()) +
      `<div class="card">${loadingHtml('Crunching numbers…')}</div>`;
    const params = new URLSearchParams();
    if (state.year != null) params.set('year', state.year);
    if (state.month != null) params.set('month', state.month);
    if (state.source) params.set('source', state.source);
    let dash;
    try {
      dash = await api(`/api/dashboard?${params.toString()}`);
    } catch (err) {
      if (seq === routeSeq && state.route === 'dashboard') {
        view.innerHTML = pageHead('Dashboard', { html: 'Your money at a glance' }, periodControls()) + errorCardHtml(err.message);
      }
      return;
    }
    if (seq !== routeSeq || state.route !== 'dashboard') return;
    state.year = dash.period.allTime ? 'all' : dash.period.year || null;
    state.month = dash.period.month == null ? null : dash.period.month;
    state.source = dash.period.source || null;
    view.innerHTML = dashboardHtml(dash);
  }

  // ------------------------------------------------------------------ tooltip

  function hideTooltip() {
    const tip = $('#tooltip');
    if (tip) tip.hidden = true;
  }

  function tooltipHtmlFor(el) {
    const kind = el.getAttribute('data-tt-kind');
    const title = esc(el.getAttribute('data-tt-title') || '');
    if (kind === 'month') {
      return (
        `<strong>${title}</strong>` +
        `<div class="tt-row"><span><i class="income"></i>Income</span><span>${esc(el.getAttribute('data-tt-income') || '')}</span></div>` +
        `<div class="tt-row"><span><i class="expense"></i>Expenses</span><span>${esc(el.getAttribute('data-tt-expense') || '')}</span></div>` +
        `<div class="tt-row"><span>Net</span><span>${esc(el.getAttribute('data-tt-net') || '')}</span></div>`
      );
    }
    if (kind === 'slice') {
      const count = el.getAttribute('data-tt-count') || '0';
      return (
        `<strong>${title}</strong>` +
        `<div class="tt-row"><span>Spent</span><span>${esc(el.getAttribute('data-tt-amount') || '')}</span></div>` +
        `<div class="tt-row"><span>Share</span><span>${esc(el.getAttribute('data-tt-pct') || '')} · ${esc(plural(Number(count), 'transaction'))}</span></div>`
      );
    }
    return '';
  }

  function onPointerMove(evt) {
    const tip = $('#tooltip');
    if (!tip) return;
    const target = evt.target;
    const el = target && target.closest ? target.closest('[data-tt-title]') : null;
    if (!el || state.route !== 'dashboard') {
      tip.hidden = true;
      return;
    }
    const html = tooltipHtmlFor(el);
    if (tip.dataset.html !== html) {
      tip.innerHTML = html;
      tip.dataset.html = html;
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = evt.clientX + 16;
    let y = evt.clientY - th - 12;
    if (x + tw > window.innerWidth - 10) x = evt.clientX - tw - 16;
    if (x < 8) x = 8;
    if (y < 8) y = evt.clientY + 18;
    if (y + th > window.innerHeight - 8) y = window.innerHeight - th - 8;
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }

  // ------------------------------------------------------------------ transactions

  function txPeriodText() {
    const src = state.source ? ` · ${SOURCE_SEG[state.source] || SOURCE_BADGE[state.source]}` : '';
    return `${periodLabel({ year: state.year, month: state.month })}${src}`;
  }

  function hasActiveTxFilters() {
    const tx = state.tx;
    return !!(tx.search || tx.type !== 'all' || tx.category !== 'all' || tx.merchant || tx.includeExcluded);
  }

  function activeTxFilterLabels() {
    const tx = state.tx;
    const labels = [];
    if (tx.search) labels.push(`search “${tx.search}”`);
    if (tx.merchant) labels.push(`merchant ${tx.merchant}`);
    if (tx.type !== 'all') labels.push(tx.type === 'income' ? 'income only' : 'expenses only');
    if (tx.category === 'uncategorized') labels.push('uncategorized only');
    else if (tx.category !== 'all') {
      const cat = state.categories.find((c) => String(c.id) === String(tx.category));
      if (cat) labels.push(`category ${cat.name}`);
    }
    if (tx.includeExcluded) labels.push('including excluded');
    return labels;
  }

  function txExtrasHtml() {
    const tx = state.tx;
    const parts = [];
    if (tx.merchant) {
      parts.push(
        `<span class="chip" title="Filtered by merchant">Merchant: ${esc(tx.merchant)}` +
          `<button type="button" data-action="clear-merchant" aria-label="Clear merchant filter">${icon('i-x')}</button></span>`
      );
    }
    if (hasActiveTxFilters()) {
      parts.push(`<button type="button" class="btn btn-soft btn-sm" data-action="clear-tx-filters">Reset filters</button>`);
    }
    return parts.join('');
  }

  function txToolbarHtml() {
    const tx = state.tx;
    const catOptions = state.categories
      .map((c) => `<option value="${c.id}"${tx.category === String(c.id) ? ' selected' : ''}>${esc((c.emoji ? c.emoji + ' ' : '') + c.name)}</option>`)
      .join('');
    return (
      `<div class="tx-toolbar">` +
      `<div class="search-box">${icon('i-search')}` +
      `<input id="tx-search" type="text" placeholder="Search merchant or description…" value="${esc(tx.search)}" autocomplete="off" spellcheck="false" aria-label="Search transactions">` +
      `<button type="button" class="search-clear" id="tx-search-clear" data-action="clear-search" aria-label="Clear search"${tx.search ? '' : ' hidden'}>${icon('i-x')}</button></div>` +
      `<select class="select" id="tx-type" aria-label="Transaction type">` +
      `<option value="all"${tx.type === 'all' ? ' selected' : ''}>All types</option>` +
      `<option value="expense"${tx.type === 'expense' ? ' selected' : ''}>Expenses</option>` +
      `<option value="income"${tx.type === 'income' ? ' selected' : ''}>Income</option></select>` +
      `<select class="select" id="tx-category" aria-label="Category filter">` +
      `<option value="all"${tx.category === 'all' ? ' selected' : ''}>All categories</option>` +
      `<option value="uncategorized"${tx.category === 'uncategorized' ? ' selected' : ''}>Uncategorized</option>${catOptions}</select>` +
      `<select class="select" id="tx-sort" aria-label="Sort transactions">` +
      `<option value="date_desc"${tx.sort === 'date_desc' ? ' selected' : ''}>Newest first</option>` +
      `<option value="date_asc"${tx.sort === 'date_asc' ? ' selected' : ''}>Oldest first</option>` +
      `<option value="amount_desc"${tx.sort === 'amount_desc' ? ' selected' : ''}>Amount: largest first</option>` +
      `<option value="amount_asc"${tx.sort === 'amount_asc' ? ' selected' : ''}>Amount: smallest first</option></select>` +
      `<label class="checkbox"><input type="checkbox" id="tx-excluded"${tx.includeExcluded ? ' checked' : ''}><span>Show excluded</span></label>` +
      `<span id="tx-extras" style="display:contents">${txExtrasHtml()}</span>` +
      `</div>`
    );
  }

  function updateTxExtras() {
    const el = $('#tx-extras');
    if (el) el.innerHTML = txExtrasHtml();
  }

  function updateTxSubtitle() {
    const el = $('#tx-sub');
    if (!el) return;
    let text = txPeriodText();
    if (state.txData) text += ` · ${plural(state.txData.total, 'transaction')}`;
    el.textContent = text;
  }

  function bindTxToolbar() {
    const search = $('#tx-search');
    if (search) {
      search.addEventListener('input', () => {
        state.tx.search = search.value;
        const clear = $('#tx-search-clear');
        if (clear) clear.hidden = !search.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          loadTransactions({ reset: true });
        }, 250);
      });
      search.addEventListener('keydown', (evt) => {
        if (evt.key === 'Escape' && search.value) {
          search.value = '';
          state.tx.search = '';
          const clear = $('#tx-search-clear');
          if (clear) clear.hidden = true;
          clearTimeout(searchTimer);
          loadTransactions({ reset: true });
        }
      });
    }
    const type = $('#tx-type');
    if (type) {
      type.addEventListener('change', () => {
        state.tx.type = type.value;
        loadTransactions({ reset: true });
      });
    }
    const cat = $('#tx-category');
    if (cat) {
      cat.addEventListener('change', () => {
        state.tx.category = cat.value;
        loadTransactions({ reset: true });
      });
    }
    const sort = $('#tx-sort');
    if (sort) {
      sort.addEventListener('change', () => {
        state.tx.sort = sort.value;
        loadTransactions({ reset: true });
      });
    }
    const excl = $('#tx-excluded');
    if (excl) {
      excl.addEventListener('change', () => {
        state.tx.includeExcluded = excl.checked;
        loadTransactions({ reset: true });
      });
    }
  }

  function txRowHtml(t, isNew) {
    const color = t.categoryColor || '#94a3b8';
    const options = state.categories
      .map((c) => `<option value="${c.id}"${c.id === t.categoryId ? ' selected' : ''}>${esc((c.emoji ? c.emoji + ' ' : '') + c.name)}</option>`)
      .join('');
    const status = t.excluded
      ? 'Not counted'
      : t.categorySource === 'manual'
        ? 'Manual'
        : t.categorySource === 'auto'
          ? 'Auto'
          : 'Uncategorized';
    return (
      `<tr class="tx-row${t.excluded ? ' excluded' : ''}${isNew ? ' is-new' : ''}" data-id="${t.id}">` +
      `<td class="col-date">${esc(fmtDateShort(t.date))}</td>` +
      `<td class="col-main">` +
      `<div class="tx-merchant"><span>${esc(t.merchant)}</span><span class="source-badge ${esc(t.source)}">${esc(sourceShort(t.source))}</span></div>` +
      `${t.description ? `<div class="tx-desc">${esc(t.description)}</div>` : ''}` +
      `</td>` +
      `<td class="col-cat">` +
      `<div class="cat-pill" style="--pill-color:${esc(color)};--pill-bg:${rgba(color, 0.12)}">` +
      `<select data-tx-category="${t.id}" aria-label="Category for ${esc(t.merchant)}">` +
      `<option value=""${t.categoryId == null ? ' selected' : ''}>Uncategorized</option>${options}</select></div>` +
      `<span class="cat-source${t.categorySource === 'manual' && !t.excluded ? ' manual' : ''}">${esc(status)}</span>` +
      `</td>` +
      `<td class="col-amount"><span class="amount ${t.amountCents >= 0 ? 'pos' : 'neg'}">${fmtSignedMoney(t.amountCents)}</span></td>` +
      `<td class="col-excl"><button type="button" class="exclude-btn${t.excluded ? ' on' : ''}" data-action="toggle-exclude" data-id="${t.id}"` +
      ` title="${t.excluded ? 'Include in totals' : 'Exclude from totals (e.g. internal transfer)'}"` +
      ` aria-label="${t.excluded ? 'Include' : 'Exclude'} ${esc(t.merchant)}" aria-pressed="${t.excluded}">${icon(t.excluded ? 'i-eye' : 'i-eye-off')}</button></td>` +
      `</tr>`
    );
  }

  function renderTxSummary() {
    const el = $('#tx-summary');
    if (!el) return;
    const data = state.txData;
    if (!data || data.total === 0) {
      el.innerHTML = '';
      return;
    }
    const labels = activeTxFilterLabels();
    el.innerHTML =
      `<span>Showing <strong>${data.items.length}</strong> of <strong>${plural(data.total, 'transaction')}</strong></span>` +
      (labels.length ? `<span>· ${esc(labels.join(' · '))}</span>` : '');
  }

  function renderTxResults(newFrom) {
    const el = $('#tx-results');
    if (!el) return;
    const data = state.txData;
    if (!data || data.total === 0) {
      const filtered = hasActiveTxFilters();
      el.innerHTML =
        `<div class="empty" style="padding:48px 20px">` +
        `<span class="empty-icon">${icon(filtered ? 'i-search' : 'i-calendar')}</span>` +
        `<h3>${filtered ? 'No matching transactions' : 'No transactions in this period'}</h3>` +
        `<p>${filtered ? 'Try a different search, category or period, or reset the filters.' + (!state.tx.includeExcluded ? ' Internal transfers stay hidden until “Show excluded” is ticked.' : '') : 'Pick another month, year or source to see transactions.'}</p>` +
        (filtered ? `<button type="button" class="btn btn-ghost" data-action="clear-tx-filters">${icon('i-x')}Reset filters</button>` : '') +
        `</div>`;
      return;
    }
    const start = newFrom || 0;
    const rows = data.items.map((t, i) => txRowHtml(t, i >= start)).join('');
    const more = data.items.length < data.total;
    let foot = '';
    if (more || data.items.length > TX_PAGE) {
      foot =
        `<div class="tx-foot"><span>Showing ${data.items.length} of ${data.total}</span>` +
        (more
          ? `<button type="button" class="btn btn-ghost btn-sm" data-action="load-more">Load ${Math.min(TX_PAGE, data.total - data.items.length)} more</button>`
          : '') +
        `</div>`;
    }
    el.innerHTML =
      `<div class="table-wrap" style="margin:0;border-top:0"><table class="tx-table">` +
      `<thead><tr><th>Date</th><th>Merchant</th><th>Category</th><th class="col-amount">Amount</th><th class="col-excl" aria-label="Excluded"></th></tr></thead>` +
      `<tbody>${rows}</tbody></table></div>${foot}`;
  }

  async function loadTransactions(opts) {
    const o = opts || {};
    const mySeq = ++txSeq;
    const results = $('#tx-results');
    const summary = $('#tx-summary');
    if (!results || !summary) return;
    updateTxExtras();
    if (o.reset) {
      state.txData = null;
      results.innerHTML = loadingHtml('Loading transactions…');
      summary.innerHTML = '';
    }
    const current = state.txData;
    const limit = o.reload ? Math.max(TX_PAGE, current ? current.items.length : 0) : TX_PAGE;
    const offset = o.append && current ? current.items.length : 0;
    const params = new URLSearchParams();
    if (state.year != null) params.set('year', state.year);
    if (state.month != null) params.set('month', state.month);
    if (state.source) params.set('source', state.source);
    if (state.tx.search) params.set('search', state.tx.search);
    if (state.tx.type !== 'all') params.set('type', state.tx.type);
    if (state.tx.category !== 'all') params.set('category', state.tx.category);
    if (state.tx.merchant) params.set('merchant', state.tx.merchant);
    if (state.tx.includeExcluded) params.set('includeExcluded', '1');
    if (state.tx.sort && state.tx.sort !== 'date_desc') params.set('sort', state.tx.sort);
    params.set('limit', limit);
    params.set('offset', offset);

    let data;
    try {
      data = await api(`/api/transactions?${params.toString()}`);
    } catch (err) {
      if (mySeq !== txSeq) return;
      results.innerHTML =
        `<div class="empty" style="padding:40px 20px">` +
        `<span class="empty-icon" style="background:var(--coral-soft);color:var(--coral-dark)">${icon('i-alert')}</span>` +
        `<h3>Could not load transactions</h3><p>${esc(err.message)}</p>` +
        `<button type="button" class="btn btn-ghost" data-action="reload-transactions">${icon('i-refresh')}Try again</button></div>`;
      return;
    }
    if (mySeq !== txSeq || state.route !== 'transactions') return;
    const appended = o.append && current;
    const items = appended ? current.items.concat(data.items) : data.items;
    state.txData = { items, total: data.total };
    updateTxSubtitle();
    renderTxSummary();
    renderTxResults(appended ? current.items.length : 0);
  }

  function openTransactions(filters) {
    const f = filters || {};
    state.tx = {
      search: '',
      type: 'all',
      category: f.category != null ? String(f.category) : 'all',
      merchant: f.merchant || '',
      includeExcluded: false,
      sort: 'date_desc',
    };
    if (state.route === 'transactions') renderTransactions();
    else if (currentRoute() === 'transactions') handleRoute();
    else navigate('/transactions');
  }

  function clearTxFilters() {
    state.tx = { ...state.tx, search: '', type: 'all', category: 'all', merchant: '', includeExcluded: false };
    renderTransactions();
  }

  async function handleCategorySelect(select) {
    const id = Number(select.dataset.txCategory);
    const value = select.value;
    select.disabled = true;
    try {
      const updated = await api(`/api/transactions/${id}`, {
        method: 'PATCH',
        body: { categoryId: value === '' ? null : Number(value) },
      });
      toast(updated.categoryId == null ? 'Category cleared' : `Moved to ${updated.categoryName}`, 'success');
      await refreshMeta();
    } catch (err) {
      toast(err.message, 'error');
    }
    if (state.route === 'transactions') await loadTransactions({ reload: true });
  }

  async function toggleExclude(id) {
    const tx = state.txData && state.txData.items.find((t) => t.id === id);
    if (!tx) return;
    const next = !tx.excluded;
    try {
      await api(`/api/transactions/${id}`, { method: 'PATCH', body: { excluded: next } });
      toast(
        next ? 'Excluded from totals — tick “Show excluded” to see it again' : 'Included in totals again',
        next ? 'info' : 'success'
      );
      await refreshMeta();
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    if (state.route === 'transactions') await loadTransactions({ reload: true });
  }

  async function renderTransactions() {
    const seq = ++routeSeq;
    const view = $('#view');
    if (!state.meta || state.meta.totals.all === 0) {
      view.innerHTML =
        pageHead('Transactions', { html: 'Every transaction in your ledger' }) +
        `<div class="card"><div class="empty">` +
        `<span class="empty-icon" style="background:var(--emerald-soft);color:var(--emerald-dark)">${icon('i-transactions')}</span>` +
        `<h3>No transactions yet</h3><p>Import a bank statement or meal-ticket list and every transaction will show up here, ready to search and categorize.</p>` +
        `<a class="btn btn-accent" href="/import">${icon('i-upload')}Import files</a></div></div>`;
      return;
    }
    const valid = state.categories.map((c) => String(c.id));
    if (state.tx.category !== 'all' && state.tx.category !== 'uncategorized' && !valid.includes(state.tx.category)) {
      state.tx.category = 'all';
    }
    view.innerHTML =
      pageHead('Transactions', { id: 'tx-sub', html: 'Loading…' }, periodControls()) +
      txToolbarHtml() +
      `<div id="tx-summary" class="tx-summary"></div>` +
      `<div class="card tx-table-card" id="tx-results">${loadingHtml('Loading transactions…')}</div>`;
    bindTxToolbar();
    updateTxSubtitle();
    if (seq !== routeSeq) return;
    await loadTransactions({ reset: true });
  }

  // ------------------------------------------------------------------ categories

  function categoryCardHtml(c) {
    const kws = c.keywords || [];
    const shown = kws.slice(0, 8).map((k) => `<span class="kw-chip">${esc(k)}</span>`).join('');
    const more = kws.length > 8 ? `<span class="kw-chip more" title="${esc(kws.slice(8).join(', '))}">+${kws.length - 8} more</span>` : '';
    const kwHtml = kws.length ? shown + more : '<span class="kw-empty">No keywords yet — edit to add some for automatic matching.</span>';
    return (
      `<article class="card cat-card cat-card-clickable" data-category="${c.id}" style="--cat-color:${esc(c.color)};--cat-soft:${rgba(c.color, 0.14)}">` +
      `<div class="cat-card-top">` +
      `<span class="cat-card-icon" aria-hidden="true">${esc(c.emoji || '🏷️')}</span>` +
      `<h3 class="cat-card-name" title="${esc(c.name)}">${esc(c.name)}</h3>` +
      `<button type="button" class="icon-btn" data-action="edit-category" data-id="${c.id}" aria-label="Edit ${esc(c.name)}" title="Edit category">${icon('i-edit')}</button>` +
      `</div>` +
      `<div class="cat-card-stats">` +
      `<div class="cat-stat"><span>Spent</span><strong>${fmtMoney(c.spentCents)}</strong></div>` +
      `<div class="cat-stat"><span>Received</span><strong>${fmtMoney(c.receivedCents)}</strong></div>` +
      `<div class="cat-stat"><span>Transactions</span><strong>${c.txCount}</strong></div>` +
      `</div>` +
      `<div class="kw-list">${kwHtml}</div>` +
      (c.fallbackIncome ? `<span class="fallback-note">${icon('i-info')}Fallback for unmatched income</span>` : '') +
      `<div class="cat-card-foot">` +
      `<button type="button" class="card-link" data-action="open-category" data-category="${c.id}" aria-label="View ${esc(c.name)} transactions">View transactions${icon('i-arrow-right')}</button>` +
      `</div>` +
      `</article>`
    );
  }

  function categoriesHtml(data) {
    const u = data.uncategorized;
    const banner =
      u.txCount > 0
        ? `<div class="uncat-banner">` +
          `<span class="uncat-icon">${icon('i-alert')}</span>` +
          `<div><h3>${plural(u.txCount, 'transaction')} still uncategorized</h3>` +
          `<p>${fmtMoney(u.spentCents)} spent${u.receivedCents ? ` · ${fmtMoney(u.receivedCents)} received` : ''}. Add a keyword to one of your categories or assign them by hand on the transactions page.</p></div>` +
          `<span class="spacer"></span>` +
          `<button type="button" class="btn btn-ghost" data-action="open-uncategorized">Review uncategorized${icon('i-arrow-right')}</button>` +
          `</div>`
        : '';
    const sub = `${plural(data.categories.length, 'category', 'categories')} · keywords are matched automatically after every import and category change`;
    return (
      pageHead(
        'Categories',
        { html: esc(sub) },
        `<button type="button" class="btn btn-ghost" data-action="rerun-rules">${icon('i-refresh')}Re-run rules</button>` +
          `<button type="button" class="btn btn-primary" data-action="new-category">${icon('i-plus')}New category</button>`
      ) +
      banner +
      `<div class="cat-grid">${data.categories.map(categoryCardHtml).join('')}</div>`
    );
  }

  async function renderCategories() {
    const seq = ++routeSeq;
    const view = $('#view');
    const actions =
      `<button type="button" class="btn btn-ghost" data-action="rerun-rules">${icon('i-refresh')}Re-run rules</button>` +
      `<button type="button" class="btn btn-primary" data-action="new-category">${icon('i-plus')}New category</button>`;
    view.innerHTML =
      pageHead('Categories', { html: 'Loading…' }, actions) +
      `<div class="card">${loadingHtml('Loading categories…')}</div>`;
    let data;
    try {
      data = await api('/api/categories');
    } catch (err) {
      if (seq === routeSeq && state.route === 'categories') {
        view.innerHTML = pageHead('Categories', { html: 'Organize your spending' }, actions) + errorCardHtml(err.message);
      }
      return;
    }
    if (seq !== routeSeq || state.route !== 'categories') return;
    state.categoriesData = data;
    view.innerHTML = categoriesHtml(data);
  }

  function renderPalette() {
    const wrap = $('#cat-palette');
    wrap.innerHTML = PALETTE.map((color) => {
      const active = color.toLowerCase() === categoryColor;
      return (
        `<button type="button" class="swatch${active ? ' active' : ''}" style="--sw:${color}" data-color="${color}"` +
        ` role="radio" aria-checked="${active}" aria-label="Color ${color}" title="${color}"></button>`
      );
    }).join('');
    $('#cat-color-custom').value = /^#[0-9a-f]{6}$/i.test(categoryColor) ? categoryColor : '#64748b';
  }

  function openCategoryDialog(cat) {
    const dlg = $('#category-dialog');
    const form = $('#category-form');
    const editing = !!cat;
    dlg.dataset.editingId = editing ? String(cat.id) : '';
    $('#category-dialog-title').textContent = editing ? 'Edit category' : 'New category';
    $('#category-dialog-sub').textContent = editing
      ? 'Rename it, change its look or adjust the keywords that route transactions here.'
      : 'Give it a name, a look and keywords for automatic matching.';
    form.reset();
    $('#cat-error').hidden = true;
    $('#cat-name').value = editing ? cat.name : '';
    $('#cat-emoji').value = editing ? cat.emoji || '' : '';
    $('#cat-keywords').value = editing ? (cat.keywords || []).join(', ') : '';
    categoryColor =
      editing && /^#[0-9a-f]{6}$/i.test(cat.color || '')
        ? cat.color.toLowerCase()
        : PALETTE[(state.categories.length + 3) % PALETTE.length];
    renderPalette();
    $('#cat-delete').hidden = !editing;
    $('#cat-submit').textContent = editing ? 'Save changes' : 'Create category';
    dlg.showModal();
    setTimeout(() => $('#cat-name').focus(), 30);
  }

  async function submitCategoryForm(evt) {
    evt.preventDefault();
    const dlg = $('#category-dialog');
    const errorEl = $('#cat-error');
    const submitBtn = $('#cat-submit');
    const name = $('#cat-name').value.trim();
    const emoji = $('#cat-emoji').value.trim();
    const keywords = $('#cat-keywords').value;
    const editingId = dlg.dataset.editingId ? Number(dlg.dataset.editingId) : null;
    if (!name) {
      errorEl.textContent = 'Please enter a category name.';
      errorEl.hidden = false;
      $('#cat-name').focus();
      return;
    }
    errorEl.hidden = true;
    submitBtn.disabled = true;
    try {
      const payload = { name, color: categoryColor, emoji, keywords };
      const res = editingId
        ? await api(`/api/categories/${editingId}`, { method: 'PUT', body: payload })
        : await api('/api/categories', { method: 'POST', body: payload });
      dlg.close('saved');
      const auto = res.auto || {};
      if (editingId) {
        toast(auto.updated ? `Category saved · ${plural(auto.updated, 'transaction')} re-categorized` : 'Category saved', 'success');
      } else {
        toast(auto.updated ? `Category created · ${plural(auto.updated, 'transaction')} categorized` : 'Category created', 'success');
      }
      await refreshMeta();
      await rerenderCurrent();
    } catch (err) {
      errorEl.textContent = err.message || 'Could not save the category.';
      errorEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function deleteCategoryFromDialog() {
    const dlg = $('#category-dialog');
    const id = Number(dlg.dataset.editingId);
    const cat = state.categoriesData && state.categoriesData.categories.find((c) => c.id === id);
    if (!cat) return;
    const ok = await confirmDialog({
      title: `Delete “${cat.name}”?`,
      message:
        'Transactions in this category will lose it, and auto-categorization runs again with the remaining rules. This cannot be undone.',
      confirmLabel: 'Delete category',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/categories/${id}`, { method: 'DELETE' });
      dlg.close('deleted');
      const auto = res.auto || {};
      toast(auto.updated ? `Category deleted · ${plural(auto.updated, 'transaction')} re-categorized` : 'Category deleted', 'success');
      await refreshMeta();
      await rerenderCurrent();
    } catch (err) {
      const errorEl = $('#cat-error');
      errorEl.textContent = err.message || 'Could not delete the category.';
      errorEl.hidden = false;
    }
  }

  async function rerunAutoCategorize() {
    try {
      const res = await api('/api/transactions/auto-categorize', { method: 'POST', body: {} });
      toast(
        `Rules re-run: ${res.categorized} categorized, ${res.uncategorized} uncategorized` +
          (res.updated ? ` · ${plural(res.updated, 'transaction')} changed` : ' · nothing changed'),
        'success'
      );
      await refreshMeta();
      await rerenderCurrent();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ------------------------------------------------------------------ import

  function infoItem(tone, iconName, title, text) {
    return (
      `<div class="info-item"><span class="info-bullet ${tone}">${icon(iconName)}</span>` +
      `<div><h4>${esc(title)}</h4><p>${esc(text)}</p></div></div>`
    );
  }

  function resultCardHtml(r) {
    if (!r.ok) {
      return (
        `<div class="result-card error"><span class="result-icon">${icon('i-alert')}</span><div class="result-main">` +
        `<div class="result-title">${esc(r.filename)}</div>` +
        `<div class="result-line">${esc(r.error || 'Could not import this file.')}</div></div></div>`
      );
    }
    const metaBits = [];
    if (r.meta) {
      if (r.meta.holder) metaBits.push(`Holder: ${r.meta.holder}`);
      if (r.meta.iban) metaBits.push(`IBAN: ${r.meta.iban}`);
      if (r.meta.period) metaBits.push(`Period: ${r.meta.period}`);
    }
    const already = r.inserted === 0 && r.skipped > 0;
    return (
      `<div class="result-card ok"><span class="result-icon">${icon(already ? 'i-info' : 'i-check')}</span><div class="result-main">` +
      `<div class="result-title">${esc(r.filename)}<span class="source-badge ${esc(r.source)}">${esc(sourceShort(r.source))}</span>` +
      (already ? '<span class="pill-stat skip">Already imported</span>' : '') +
      `</div>` +
      `<div class="result-line">${esc(r.formatLabel)} · ${esc(fmtRange(r.dateFrom, r.dateTo))}</div>` +
      `<div class="result-stats">` +
      `<span class="pill-stat new">${r.inserted} new</span>` +
      `<span class="pill-stat skip">${r.skipped} duplicate${r.skipped === 1 ? '' : 's'} skipped</span>` +
      `<span class="pill-stat skip">${r.parsed} in file</span>` +
      `</div>` +
      (metaBits.length ? `<div class="result-line dim" style="margin-top:7px">${esc(metaBits.join(' · '))}</div>` : '') +
      `</div></div>`
    );
  }

  function importsHtml(imports) {
    if (!imports || imports.length === 0) {
      return (
        `<div class="empty" style="padding:38px 20px 32px">` +
        `<span class="empty-icon">${icon('i-file')}</span>` +
        `<h3>No imports yet</h3><p>Files you import are listed here with the option to undo each one.</p></div>`
      );
    }
    const rows = imports
      .map(
        (imp) =>
          `<tr>` +
          `<td><div class="history-file"><span class="file-glyph">${icon('i-file')}</span>` +
          `<div><div class="history-name" title="${esc(imp.filename)}">${esc(imp.filename)}</div>` +
          `<div class="history-sub">${esc(fmtRange(imp.dateFrom, imp.dateTo))}</div></div></div></td>` +
          `<td><span class="source-badge ${esc(imp.source)}">${esc(sourceShort(imp.source))}</span></td>` +
          `<td class="nowrap" style="color:var(--ink-2)">${esc(fmtDateTime(imp.importedAt))}</td>` +
          `<td class="num"><strong>${imp.inserted}</strong> added` +
          (imp.skipped ? `<div class="history-sub">${imp.skipped} duplicate${imp.skipped === 1 ? '' : 's'} skipped</div>` : '') +
          `</td>` +
          `<td class="num">${imp.currentCount}</td>` +
          `<td class="num"><button type="button" class="btn btn-ghost btn-sm" data-action="undo-import" data-id="${imp.id}" data-name="${esc(imp.filename)}" data-count="${imp.currentCount}" title="Remove the transactions added by this import">${icon('i-undo')}Undo</button></td>` +
          `</tr>`
      )
      .join('');
    return (
      `<div class="table-wrap" style="margin:16px 0 0;border-top:1px solid var(--line-2)"><table class="data-table">` +
      `<thead><tr><th>File</th><th>Source</th><th>Imported</th><th class="num">Added</th><th class="num">In ledger</th><th class="num"></th></tr></thead>` +
      `<tbody>${rows}</tbody></table></div>`
    );
  }

  function importShellHtml() {
    return (
      pageHead('Import', { html: 'Add a bank statement or meal-ticket export — duplicates are skipped automatically' }) +
      `<div class="import-grid">` +
        `<section class="card">` +
          `<div class="card-head"><div><h2>Upload files</h2><p class="card-sub">Raiffeisen “Extras de cont” (.xlsx) and Pluxee “Lista tranzacții” (.pdf)</p></div></div>` +
          `<div class="card-body">` +
            `<div class="dropzone" id="dropzone" role="button" tabindex="0" aria-label="Choose files to import">` +
              `<span class="dropzone-icon">${icon('i-upload')}</span>` +
              `<h3>Drop files here or <u>browse</u></h3>` +
              `<p>Choose one or several files at once. Files are uploaded to the server and stored in its database.</p>` +
              `<div class="format-chips">` +
                `<span class="format-chip"><span class="dot bank"></span>Bank statement · .xlsx</span>` +
                `<span class="format-chip"><span class="dot pluxee"></span>Pluxee list · .pdf</span>` +
              `</div>` +
            `</div>` +
            `<div id="staged" class="staged"></div>` +
            `<div class="staged-actions" id="staged-actions" hidden></div>` +
            `<div id="last-import"></div>` +
          `</div>` +
        `</section>` +
        `<aside class="card"><div class="card-head"><div><h2>How imports work</h2><p class="card-sub">Good to know before uploading</p></div></div>` +
          `<div class="card-body info-panel">` +
            infoItem('green', 'i-check', 'Safe to re-upload', 'Every transaction gets a fingerprint (source, date, amount, merchant, description). Importing the same file again only adds what is new.') +
            infoItem('blue', 'i-sparkles', 'Automatic categorization', 'Keywords are matched against each new transaction right after import. Your manual category changes are never overwritten.') +
            infoItem('amber', 'i-eye-off', 'Internal transfers excluded', 'Raiffeisen rows that say “Transfer intre conturile proprii” are imported but left out of totals. Include or exclude any row from the Transactions page.') +
            infoItem('', 'i-undo', 'Undo any import', 'The history below lets you remove all the transactions that a particular import added.') +
          `</div>` +
        `</aside>` +
      `</div>` +
      `<section class="card"><div class="card-head"><div><h2>Import history</h2><p class="card-sub">Undo removes the transactions added by that import</p></div></div>` +
      `<div id="imports-slot">${loadingHtml('Loading history…')}</div></section>`
    );
  }

  function bindDropzone() {
    const dz = $('#dropzone');
    if (!dz) return;
    dz.addEventListener('click', () => $('#file-input').click());
    dz.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        $('#file-input').click();
      }
    });
    let depth = 0;
    dz.addEventListener('dragenter', (evt) => {
      evt.preventDefault();
      depth++;
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragover', (evt) => {
      evt.preventDefault();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'copy';
    });
    dz.addEventListener('dragleave', (evt) => {
      evt.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) dz.classList.remove('dragover');
    });
    dz.addEventListener('drop', (evt) => {
      evt.preventDefault();
      depth = 0;
      dz.classList.remove('dragover');
      if (evt.dataTransfer && evt.dataTransfer.files) addStagedFiles(evt.dataTransfer.files);
    });
  }

  function addStagedFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const unsupported = [];
    let tooMany = false;
    for (const file of files) {
      if (!ALLOWED_UPLOAD.test(file.name)) {
        unsupported.push(file.name);
        continue;
      }
      if (state.stagedFiles.some((f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) continue;
      if (state.stagedFiles.length >= MAX_FILES) {
        tooMany = true;
        continue;
      }
      state.stagedFiles.push(file);
    }
    renderStaged();
    if (unsupported.length) {
      const names = unsupported.slice(0, 3).map(esc).join(', ') + (unsupported.length > 3 ? ` and ${unsupported.length - 3} more` : '');
      toast(`Unsupported file${unsupported.length === 1 ? '' : 's'}: ${names}. Use .xlsx or .pdf.`, 'error');
    }
    if (tooMany) toast(`You can import up to ${MAX_FILES} files at a time.`, 'error');
  }

  function renderStaged() {
    const wrap = $('#staged');
    const actions = $('#staged-actions');
    if (!wrap || !actions) return;
    if (state.stagedFiles.length === 0) {
      wrap.innerHTML = '';
      actions.hidden = true;
      actions.innerHTML = '';
      return;
    }
    wrap.innerHTML = state.stagedFiles
      .map(
        (f, i) =>
          `<div class="staged-item"><span class="file-glyph">${icon('i-file')}</span>` +
          `<span class="staged-main"><span class="staged-name" title="${esc(f.name)}">${esc(f.name)}</span>` +
          `<span class="staged-size">${fmtBytes(f.size)} · ready to import</span></span>` +
          `<button type="button" class="icon-btn danger" data-action="remove-staged" data-index="${i}" aria-label="Remove ${esc(f.name)}" title="Remove"${importing ? ' disabled' : ''}>${icon('i-x')}</button></div>`
      )
      .join('');
    actions.hidden = false;
    const total = state.stagedFiles.reduce((sum, f) => sum + f.size, 0);
    actions.innerHTML =
      `<span class="hint">${plural(state.stagedFiles.length, 'file')} · ${fmtBytes(total)}</span><span class="spacer"></span>` +
      `<button type="button" class="btn btn-ghost btn-sm" data-action="clear-staged"${importing ? ' disabled' : ''}>Clear</button>` +
      `<button type="button" class="btn btn-accent" data-action="start-import"${importing ? ' disabled' : ''}>` +
      (importing
        ? '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span>Importing…'
        : `${icon('i-upload')}Import ${plural(state.stagedFiles.length, 'file')}`) +
      `</button>`;
  }

  function renderLastImport() {
    const el = $('#last-import');
    if (!el) return;
    const res = state.lastImport;
    if (!res) {
      el.innerHTML = '';
      return;
    }
    const ok = res.results.filter((r) => r.ok);
    const failed = res.results.length - ok.length;
    const inserted = ok.reduce((sum, r) => sum + r.inserted, 0);
    const skipped = ok.reduce((sum, r) => sum + r.skipped, 0);
    const auto = res.auto || {};
    const bits = [`${inserted} new`, `${skipped} duplicate${skipped === 1 ? '' : 's'} skipped`];
    if (failed) bits.push(`${failed} failed`);
    if (auto.checked) bits.push(`auto-categorization: ${auto.categorized} categorized, ${auto.uncategorized} uncategorized`);
    el.innerHTML =
      `<div class="last-import"><div class="last-import-head"><div><h3>Last import</h3><p class="hint">${esc(bits.join(' · '))}</p></div>` +
      `<button type="button" class="card-link" data-action="dismiss-import-result">Dismiss${icon('i-x')}</button></div>` +
      `<div class="result-list">${res.results.map(resultCardHtml).join('')}</div></div>`;
  }

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : '');
      };
      reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  async function startImport() {
    if (importing || state.stagedFiles.length === 0) return;
    const files = state.stagedFiles.slice();
    importing = true;
    renderStaged();
    let res;
    try {
      const payload = await Promise.all(
        files.map(async (f) => ({ name: f.name, data: await readBase64(f) }))
      );
      res = await api('/api/import', { method: 'POST', body: { files: payload } });
    } catch (err) {
      importing = false;
      renderStaged();
      toast(err.message, 'error');
      return;
    }
    importing = false;
    state.stagedFiles = [];
    state.lastImport = res;
    const ok = res.results.filter((r) => r.ok);
    const failed = res.results.length - ok.length;
    const inserted = ok.reduce((sum, r) => sum + r.inserted, 0);
    const skipped = ok.reduce((sum, r) => sum + r.skipped, 0);
    if (inserted > 0) {
      toast(
        `Imported ${plural(inserted, 'new transaction')}${skipped ? ` · ${plural(skipped, 'duplicate')} skipped` : ''}${failed ? ` · ${plural(failed, 'file')} failed` : ''}`,
        failed ? 'info' : 'success'
      );
    } else if (failed > 0) {
      toast(`${plural(failed, 'file')} could not be imported`, 'error');
    } else {
      toast(`Nothing new — ${plural(skipped, 'duplicate')} skipped`, 'info');
    }
    try {
      await refreshMeta();
    } catch (err) {
      toast(err.message, 'error');
    }
    if (state.route === 'import') await renderImport();
  }

  async function undoImport(id, name, count) {
    const ok = await confirmDialog({
      title: `Undo import of “${name}”?`,
      message:
        count > 0
          ? `This permanently removes the ${plural(count, 'transaction')} that this import added. You can always import the file again later.`
          : 'This import has no transactions left in the ledger. The history entry will be removed.',
      confirmLabel: count > 0 ? 'Remove transactions' : 'Remove entry',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/imports/${id}`, { method: 'DELETE' });
      toast(`Removed ${plural(res.deletedTransactions, 'transaction')} from “${res.filename}”`, 'success');
      await refreshMeta();
      if (state.route === 'import') await renderImport();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function renderImport() {
    const seq = ++routeSeq;
    const view = $('#view');
    view.innerHTML = importShellHtml();
    bindDropzone();
    renderStaged();
    renderLastImport();
    let imports;
    try {
      imports = await api('/api/imports');
    } catch (err) {
      if (seq === routeSeq && state.route === 'import') {
        const slot = $('#imports-slot');
        if (slot) slot.innerHTML = miniEmpty('i-alert', 'Could not load history', err.message);
      }
      return;
    }
    if (seq !== routeSeq || state.route !== 'import') return;
    state.importsData = imports;
    const slot = $('#imports-slot');
    if (slot) slot.innerHTML = importsHtml(imports);
  }

  // ------------------------------------------------------------------ global events

  function onClick(evt) {
    const target = evt.target instanceof Element ? evt.target : null;
    if (!target) return;

    // Client-side navigation for internal app links (nav, brand, empty-state buttons).
    const link = target.closest('a[href]');
    if (link && !link.hasAttribute('download') && !link.target) {
      const url = new URL(link.href, location.href);
      const route = routeFromPath(url.pathname);
      const plainClick = evt.button === 0 && !evt.metaKey && !evt.ctrlKey && !evt.shiftKey && !evt.altKey;
      if (route && url.origin === location.origin && plainClick) {
        evt.preventDefault();
        // Clicking the Transactions nav item always starts from an unfiltered list.
        if (link.matches('a.nav-link[data-route="transactions"]')) {
          clearTimeout(searchTimer);
          state.tx = { search: '', type: 'all', category: 'all', merchant: '', includeExcluded: false, sort: 'date_desc' };
        }
        const dest = url.pathname + url.search + url.hash;
        const current = location.pathname + location.search + location.hash;
        if (dest === current) handleRoute();
        else navigate(dest);
        return;
      }
    }
    const closeBtn = target.closest('[data-close-dialog]');
    if (closeBtn) {
      const dlg = closeBtn.closest('dialog');
      if (dlg) dlg.close('cancel');
      return;
    }
    // Clicking anywhere on a category card opens that category in Transactions;
    // interactive children (edit / view buttons) handle their own clicks below.
    const catCard = target.closest('.cat-card[data-category]');
    if (catCard && !target.closest('button, a, input, select, textarea, dialog')) {
      openTransactions({ category: catCard.dataset.category });
      return;
    }
    const actionable = target.closest('[data-action], [data-source]');
    if (!actionable) return;
    const action = actionable.getAttribute('data-action');
    if (!action) {
      if (actionable.hasAttribute('data-source')) {
        const value = actionable.getAttribute('data-source') || null;
        if (state.source !== value) {
          state.source = value;
          rerenderCurrent();
        }
      }
      return;
    }
    switch (action) {
      case 'retry':
        handleRoute();
        break;
      case 'select-month': {
        const month = Number(actionable.dataset.month);
        if (month >= 1 && month <= 12) {
          state.month = state.month === month ? null : month;
          hideTooltip();
          renderDashboard();
        }
        break;
      }
      case 'clear-month':
        state.month = null;
        hideTooltip();
        renderDashboard();
        break;
      case 'select-year': {
        const year = Number(actionable.dataset.year);
        if (Number.isInteger(year)) {
          state.year = year;
          state.month = null;
          rerenderCurrent();
        }
        break;
      }
      case 'open-transactions':
        openTransactions({});
        break;
      case 'open-category':
        openTransactions({ category: actionable.dataset.category });
        break;
      case 'open-merchant':
        openTransactions({ merchant: actionable.dataset.merchant });
        break;
      case 'open-uncategorized':
        openTransactions({ category: 'uncategorized' });
        break;
      case 'clear-tx-filters':
        clearTxFilters();
        break;
      case 'clear-merchant':
        state.tx.merchant = '';
        renderTransactions();
        break;
      case 'clear-search': {
        const input = $('#tx-search');
        if (input) {
          input.value = '';
          input.focus();
        }
        state.tx.search = '';
        const clear = $('#tx-search-clear');
        if (clear) clear.hidden = true;
        clearTimeout(searchTimer);
        loadTransactions({ reset: true });
        break;
      }
      case 'load-more':
        loadTransactions({ append: true });
        break;
      case 'reload-transactions':
        loadTransactions({ reload: true });
        break;
      case 'toggle-exclude':
        toggleExclude(Number(actionable.dataset.id));
        break;
      case 'new-category':
        openCategoryDialog(null);
        break;
      case 'edit-category': {
        const id = Number(actionable.dataset.id);
        const cat = state.categoriesData && state.categoriesData.categories.find((c) => c.id === id);
        if (cat) openCategoryDialog(cat);
        break;
      }
      case 'rerun-rules':
        rerunAutoCategorize();
        break;
      case 'remove-staged': {
        if (importing) break;
        const idx = Number(actionable.dataset.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < state.stagedFiles.length) {
          state.stagedFiles.splice(idx, 1);
          renderStaged();
        }
        break;
      }
      case 'clear-staged':
        if (!importing) {
          state.stagedFiles = [];
          renderStaged();
        }
        break;
      case 'start-import':
        startImport();
        break;
      case 'dismiss-import-result':
        state.lastImport = null;
        renderLastImport();
        break;
      case 'undo-import':
        undoImport(Number(actionable.dataset.id), actionable.dataset.name || 'file', Number(actionable.dataset.count || 0));
        break;
      default:
        break;
    }
  }

  function onChange(evt) {
    const t = evt.target;
    if (!t || !t.matches) return;
    if (t.matches('[data-period="year"]')) {
      const raw = t.value;
      const value = raw === 'all' ? 'all' : raw ? Number(raw) : null;
      if (state.year !== value) {
        state.year = value;
        if (value === 'all') state.month = null;
        if (state.route === 'dashboard' || state.route === 'transactions') rerenderCurrent();
      }
      return;
    }
    if (t.matches('[data-period="month"]')) {
      state.month = t.value ? Number(t.value) : null;
      if (state.route === 'dashboard' || state.route === 'transactions') rerenderCurrent();
      return;
    }
    if (t.matches('[data-tx-category]')) {
      handleCategorySelect(t);
    }
  }

  function onKeydown(evt) {
    if (evt.key !== 'Enter' && evt.key !== ' ') return;
    const el = evt.target;
    if (!(el instanceof Element)) return;
    if (el.closest('button, a, input, select, textarea, dialog')) return;
    const actionable = el.closest('[role="button"][data-action]');
    if (actionable) {
      evt.preventDefault();
      actionable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    }
  }

  function bindGlobalEvents() {
    initTheme();
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('mousemove', onPointerMove);
    document.documentElement.addEventListener('mouseleave', hideTooltip);
    window.addEventListener('scroll', hideTooltip, true);
    window.addEventListener('resize', hideTooltip);
    window.addEventListener('popstate', handleRoute);

    const fileInput = $('#file-input');
    fileInput.addEventListener('change', (evt) => {
      const input = evt.target;
      if (state.route === 'import') addStagedFiles(input.files);
      input.value = '';
    });

    $('#category-form').addEventListener('submit', submitCategoryForm);
    $('#cat-delete').addEventListener('click', deleteCategoryFromDialog);
    $('#cat-palette').addEventListener('click', (evt) => {
      const btn = evt.target instanceof Element ? evt.target.closest('[data-color]') : null;
      if (!btn) return;
      categoryColor = String(btn.dataset.color || '').toLowerCase();
      renderPalette();
    });
    $('#cat-color-custom').addEventListener('input', (evt) => {
      categoryColor = String(evt.target.value || '').toLowerCase();
      renderPalette();
    });

    // Click on the dimmed backdrop closes a modal (equivalent to Cancel).
    document.querySelectorAll('dialog.modal').forEach((dlg) => {
      dlg.addEventListener('click', (evt) => {
        if (evt.target === dlg) dlg.close('cancel');
      });
    });

    // Stop the browser from navigating away when a file is dropped outside the dropzone.
    ['dragover', 'drop'].forEach((type) => {
      window.addEventListener(type, (evt) => {
        if (state.route === 'import') evt.preventDefault();
      });
    });
  }

  async function init() {
    bindGlobalEvents();
    try {
      await refreshMeta();
    } catch (err) {
      $('#view').innerHTML = errorCardHtml(err.message);
      return;
    }
    state.route = currentRoute();
    setActiveNav(state.route);
    hideTooltip();
    await handleRoute();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
