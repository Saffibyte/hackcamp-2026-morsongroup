/* Morson Praxis Communications Dashboard - TV view controller.
 * Vanilla JS, no build step. Metric maths lives in /metrics.js (shared with tests).
 *
 * Keys:  ArrowRight / ArrowLeft  next / previous department
 *        Space                   pause / resume rotation
 *        M                       cycle Cumulative (YTD) -> Jan ... Dec -> Cumulative
 */
(function () {
  'use strict';

  var M = window.DashboardMetrics;

  var DEPARTMENTS = [
    { key: 'businessDevelopment', title: 'Business Development', cls: 'bd', render: renderBusinessDevelopment },
    { key: 'healthSafety', title: 'Health & Safety', cls: 'hs', render: renderHealthSafety },
    { key: 'itSystems', title: 'IT & Systems', cls: 'it', render: renderItSystems },
    { key: 'hr', title: 'HR', cls: 'hr', render: renderHr },
    { key: 'commercial', title: 'Commercial & Accounts', cls: 'cm', render: renderCommercial }
  ];

  var NEWS_REFRESH_MS = 10 * 60 * 1000;
  var TRANSITION_MS = 700;

  var state = {
    data: null,
    dataSig: '',
    index: 0,
    viewMonth: null, // null = cumulative (YTD) view
    paused: false,
    elapsed: 0,
    lastTs: null,
    newsSig: ''
  };

  var el = {
    body: document.body,
    slides: document.getElementById('slides'),
    title: document.getElementById('deptTitle'),
    period: document.getElementById('period'),
    dots: document.getElementById('dots'),
    paused: document.getElementById('pausedBadge'),
    ticker: document.getElementById('tickerTrack'),
    stage: document.getElementById('stage')
  };

  var sections = [];
  var fills = [];

  // ---------------------------------------------------------------- helpers

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function shortMonth(m) { return M.MONTH_NAMES[m - 1].slice(0, 3); }

  function parseDate(iso) { return new Date(iso + 'T12:00:00'); }

  function durationMs() {
    var s = state.data && state.data.meta.rotationSeconds;
    return (s || 30) * 1000;
  }

  function isYtd() { return state.viewMonth === null; }

  function month() { return M.resolveMonth(state.viewMonth, state.data.meta.currentMonth); }

  function card(label, inner, extraCls, aside) {
    return '<section class="card ' + (extraCls || '') + '">' +
      '<h2 class="card__label">' + esc(label) + (aside ? '<span class="card__aside">' + esc(aside) + '</span>' : '') + '</h2>' +
      inner + '</section>';
  }

  function kpi(label, value, sub, emphasis, unit) {
    return card(label,
      '<div class="kpi__value">' + esc(value) + (unit ? '<span class="kpi__unit">' + esc(unit) + '</span>' : '') + '</div>' +
      (sub ? '<div class="kpi__sub">' + esc(sub) + '</div>' : ''),
      'kpi' + (emphasis ? ' kpi--emphasis' : ''));
  }

  /** Single-series 12-month bar chart in the department hue. */
  function barChart(label, values, fmt, extraCls) {
    var sel = month();
    var max = Math.max.apply(null, values.concat([1]));
    var cols = values.map(function (v, i) {
      var m = i + 1;
      var cls = m === sel ? 'is-selected' : m < sel ? 'is-ytd' : 'is-future';
      var h = Math.max(1, (v / max) * 100);
      return '<div class="bars__col ' + cls + '" title="' + esc(M.MONTH_NAMES[i] + ': ' + fmt(v)) + '">' +
        (m === sel ? '<span class="bars__value" style="bottom:' + h + '%">' + esc(fmt(v)) + '</span>' : '') +
        '<div class="bars__bar" style="height:' + h + '%"></div></div>';
    }).join('');
    var axis = values.map(function (_, i) {
      return '<span class="' + (i + 1 === sel ? 'is-selected' : '') + '">' + shortMonth(i + 1) + '</span>';
    }).join('');
    var aside = isYtd() ? 'Jan – ' + shortMonth(sel) + ' highlighted' : shortMonth(sel) + ' highlighted';
    return card(label, '<div class="bars">' + cols + '</div><div class="bars__axis">' + axis + '</div>',
      'chart-card ' + (extraCls || ''), aside);
  }

  /**
   * Bulletin card. The selected month's bulletin (from the `monthly` data) wins;
   * otherwise the standing { title, body } bulletin is shown; otherwise an empty state.
   */
  /**
   * Single-series SVG line + gradient area chart. The SVG stretches to fill the plot
   * (non-scaling strokes keep lines crisp); dots and the callout are HTML overlays
   * positioned in % so they stay perfectly round at any TV size.
   */
  function lineChart(label, values, fmt, extraCls) {
    var sel = month();
    var max = M.niceCeil(Math.max.apply(null, values));
    var pts = M.chartPoints(values, max);
    var toPath = function (list) {
      return list.map(function (p, i) { return (i ? 'L' : 'M') + p.x.toFixed(2) + ' ' + p.y.toFixed(2); }).join(' ');
    };
    var done = pts.slice(0, sel);
    var ahead = pts.slice(sel - 1);
    var area = toPath(done) + ' L' + done[done.length - 1].x.toFixed(2) + ' 100 L' + done[0].x.toFixed(2) + ' 100 Z';
    var cur = pts[sel - 1];
    var calloutAlign = cur.x > 80 ? 'is-right' : cur.x < 20 ? 'is-left' : '';

    var svg = '<svg class="linechart__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs><linearGradient id="lcFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="currentColor" stop-opacity="0.26"/><stop offset="1" stop-color="currentColor" stop-opacity="0.02"/>' +
      '</linearGradient></defs>' +
      [0, 50, 100].map(function (y) { return '<line class="linechart__grid" x1="0" x2="100" y1="' + y + '" y2="' + y + '"/>'; }).join('') +
      '<line class="linechart__marker" x1="' + cur.x + '" x2="' + cur.x + '" y1="' + cur.y + '" y2="100"/>' +
      '<path class="linechart__area" d="' + area + '"/>' +
      (ahead.length > 1 ? '<path class="linechart__line linechart__line--ahead" d="' + toPath(ahead) + '"/>' : '') +
      '<path class="linechart__line" d="' + toPath(done) + '"/></svg>';

    var dots = pts.map(function (p, i) {
      var m = i + 1;
      var cls = m === sel ? 'is-selected' : m > sel ? 'is-future' : '';
      return '<span class="linechart__dot ' + cls + '" style="left:' + p.x + '%;top:' + p.y + '%" title="' +
        esc(M.MONTH_NAMES[i] + ': ' + fmt(p.value)) + '"></span>';
    }).join('');

    var callout = '<span class="linechart__callout ' + calloutAlign + '" style="left:' + cur.x + '%;top:' + cur.y + '%">' +
      '<strong>' + esc(fmt(cur.value)) + '</strong><small>' + esc(M.MONTH_NAMES[sel - 1]) + '</small></span>';

    var yAxis = '<div class="linechart__yaxis">' + [max, max / 2, 0].map(function (v) {
      return '<span>' + esc(fmt(v)) + '</span>';
    }).join('') + '</div>';

    var axis = values.map(function (_, i) {
      return '<span class="' + (i + 1 === sel ? 'is-selected' : '') + '">' + shortMonth(i + 1) + '</span>';
    }).join('');

    return card(label,
      '<div class="linechart">' + yAxis +
      '<div class="linechart__plot">' + svg + dots + callout + '</div>' +
      '<div class="bars__axis linechart__xaxis">' + axis + '</div></div>',
      'chart-card ' + (extraCls || ''), 'Month-end pipeline');
  }

  function bulletin(label, standing, monthText) {
    var inner;
    if (monthText) {
      inner = '<h3 class="bulletin__title bulletin__title--hero">' + esc(monthText) + '</h3>';
    } else if (standing.body) {
      inner = '<h3 class="bulletin__title">' + esc(standing.title) + '</h3><p class="bulletin__body">' + esc(standing.body) + '</p>';
    } else {
      inner = '<p class="empty bulletin__empty">No bulletin for ' + esc(M.MONTH_NAMES[month() - 1]) + '.</p>';
    }
    return '<section class="card bulletin"><h2 class="card__label">' + esc(label) + '</h2>' + inner + '</section>';
  }

  function textList(items, emptyText) {
    if (!items.length) return '<p class="empty">' + esc(emptyText || 'Nothing to report.') + '</p>';
    return '<ul class="list">' + items.map(function (i) {
      return '<li class="list__item"><div><div class="list__title">' + esc(i.title) + '</div>' +
        (i.detail ? '<div class="list__detail">' + esc(i.detail) + '</div>' : '') + '</div></li>';
    }).join('') + '</ul>';
  }

  function statusPill(status, text) {
    var good = status === 'Online' || status === 'Successful build';
    var bad = status === 'Offline' || status === 'Build fail';
    var cls = good ? 'pill--good' : bad ? 'pill--bad' : 'pill--unknown';
    var icon = good ? '✓' : bad ? '✕' : '?';
    return '<span class="pill ' + cls + '"><span aria-hidden="true">' + icon + '</span>' + esc(text || status) + '</span>';
  }

  function periodSub() {
    var m = month();
    return isYtd() ? 'Jan – ' + shortMonth(m) + ' ' + state.data.meta.year : M.MONTH_NAMES[m - 1] + ' ' + state.data.meta.year;
  }

  // ---------------------------------------------------------------- department renderers

  function renderBusinessDevelopment(d) {
    var list = d.businessDevelopment.monthly;
    var m = month();
    var y = state.data.meta.year;
    return [
      kpi('Bids · ' + shortMonth(m), M.formatNumber(M.monthlyValue(list, 'bids', m)), 'Submitted in ' + M.MONTH_NAMES[m - 1], !isYtd()),
      kpi('Bids · YTD', M.formatNumber(M.cumulativeValue(list, 'bids', m)), 'Cumulative Jan – ' + shortMonth(m) + ' ' + y, isYtd()),
      kpi('Live Bids', M.formatNumber(M.monthlyValue(list, 'liveBids', m)), 'Open at end of ' + M.MONTH_NAMES[m - 1]),
      kpi('Value of Live Bids', M.formatCurrency(M.monthlyValue(list, 'liveBidsValue', m)), 'Total pipeline value'),
      kpi('Current Leads', M.formatNumber(M.monthlyValue(list, 'currentLeads', m)), 'Active opportunities'),
      barChart('Bids submitted per month', M.series(list, 'bids'), M.formatNumber, 'chart-card--bids'),
      lineChart('Value of live bids', M.series(list, 'liveBidsValue'), M.formatCurrency, 'chart-card--value')
    ].join('');
  }

  function renderHealthSafety(d) {
    var list = d.healthSafety.monthly;
    var m = month();
    return [
      kpi('Accidents · ' + shortMonth(m), M.formatNumber(M.monthlyValue(list, 'accidents', m)), 'Reported in ' + M.MONTH_NAMES[m - 1], !isYtd()),
      kpi('Accidents · YTD', M.formatNumber(M.cumulativeValue(list, 'accidents', m)), 'Cumulative Jan – ' + shortMonth(m), isYtd()),
      kpi('Absences · ' + shortMonth(m), M.formatNumber(M.monthlyValue(list, 'absences', m)), 'Days lost in ' + M.MONTH_NAMES[m - 1], !isYtd()),
      kpi('Absences · YTD', M.formatNumber(M.cumulativeValue(list, 'absences', m)), 'Cumulative Jan – ' + shortMonth(m), isYtd()),
      bulletin('H&S Bulletin · ' + M.MONTH_NAMES[m - 1], d.healthSafety.bulletin, M.monthText(list, 'bulletin', m)),
      barChart('Absences per month', M.series(list, 'absences'), M.formatNumber)
    ].join('');
  }

  /** Online vs offline proportion bar with exact counts inside each segment. */
  function proportionRow(label, groups, goodLabel, badLabel) {
    var segs = [
      { n: groups.bad.length, cls: 'bad', icon: '✕', text: badLabel },
      { n: groups.good.length, cls: 'good', icon: '✓', text: goodLabel },
      { n: groups.unknown.length, cls: 'unknown', icon: '?', text: 'Unknown' }
    ].filter(function (s) { return s.n > 0; });
    var total = groups.bad.length + groups.good.length + groups.unknown.length;
    var summary = groups.good.length + ' ' + goodLabel + ' / ' + groups.bad.length + ' ' + badLabel;
    return '<div class="prop" role="img" aria-label="' + esc(label + ': ' + summary) + '">' +
      '<span class="prop__label">' + esc(label) + '</span>' +
      '<div class="prop__bar">' + segs.map(function (s) {
        return '<span class="prop__seg prop__seg--' + s.cls + '" style="flex-grow:' + s.n + '">' +
          '<span aria-hidden="true">' + s.icon + '</span>' + s.n + ' ' + esc(s.text) + '</span>';
      }).join('') + '</div>' +
      '<span class="prop__total">' + esc(summary) + '<small>of ' + total + '</small></span></div>';
  }

  /** Single-line status rows separated by hairlines. `slots` keeps side-by-side lists row-aligned. */
  function statusRows(items, slots, emptyText) {
    if (!items.length) return '<p class="empty">' + esc(emptyText) + '</p>';
    return '<ul class="rows" style="grid-template-rows:repeat(' + slots + ',minmax(0,1fr))">' + items.map(function (i) {
      var bad = i.status === 'Offline' || i.status === 'Build fail';
      return '<li class="rows__row' + (bad ? ' is-bad' : '') + '">' +
        '<span class="rows__main"><span class="rows__name">' + esc(i.name) +
        (i.version ? ' <span class="rows__version">' + esc(i.version) + '</span>' : '') + '</span>' +
        (i.note ? '<span class="rows__note">' + esc(i.note) + '</span>' : '') + '</span>' +
        statusPill(i.status, i.status === 'Successful build' ? 'Successful' : i.status) + '</li>';
    }).join('') + '</ul>';
  }

  function statusColumn(title, items, kind, slots, emptyText) {
    return '<div class="status-col status-col--' + kind + '">' +
      '<h3 class="status-col__title">' + esc(title + ' (' + items.length + ')') + '</h3>' +
      statusRows(items, slots, emptyText) + '</div>';
  }

  function renderItSystems(d) {
    var it = d.itSystems;
    var m = month();
    var sys = M.groupByStatus(it.systems, 'Online', 'Offline');
    var builds = M.groupByStatus(it.builds, 'Successful build', 'Build fail');
    var outM = M.monthlyValue(it.monthly, 'scheduledOutageDays', m);
    var outY = M.cumulativeValue(it.monthly, 'scheduledOutageDays', m);
    var attention = sys.bad.concat(sys.unknown);
    var slots = Math.max(attention.length, sys.good.length, 1);
    var orderedBuilds = builds.bad.concat(builds.unknown, builds.good);

    return [
      kpi('Outages · ' + shortMonth(m), String(outM), 'Scheduled downtime in ' + M.MONTH_NAMES[m - 1], !isYtd(), outM === 1 ? 'day' : 'days'),
      kpi('Outages · YTD', String(outY), 'Cumulative Jan – ' + shortMonth(m), isYtd(), outY === 1 ? 'day' : 'days'),
      card('Status Overview',
        proportionRow('Systems', sys, 'Online', 'Offline') +
        proportionRow('Builds', builds, 'Successful', 'Build fail'),
        'status-overview', 'Live snapshot'),
      '<section class="card status-panel status-panel--systems"><h2 class="card__label">System Status</h2><div class="status-split">' +
        statusColumn('Offline · Attention Needed', attention, 'bad', slots, 'All systems online') +
        statusColumn('Online', sys.good, 'good', slots, 'No systems online') +
      '</div></section>',
      card('Software Builds', statusRows(orderedBuilds, Math.max(orderedBuilds.length, 1), 'No builds listed'), 'status-panel status-panel--builds')
    ].join('');
  }

  function renderHr(d) {
    var y = state.data.meta.year;
    var from = y + '-' + String(month()).padStart(2, '0') + '-01';
    var upcoming = d.hr.bankHolidays.filter(function (h) { return h.date >= from; }).slice(0, 4);
    var holidays = upcoming.length ? '<ul class="list">' + upcoming.map(function (h) {
      var dt = parseDate(h.date);
      return '<li class="list__item"><span class="date-chip"><span class="date-chip__day">' + dt.getDate() + '</span>' +
        '<span class="date-chip__mon">' + esc(dt.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })) + '</span></span>' +
        '<div><div class="list__title">' + esc(h.name) + '</div><div class="list__detail">' +
        esc(dt.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + '</div></div></li>';
    }).join('') + '</ul>' : '<p class="empty">No upcoming bank holidays listed.</p>';

    var m = month();
    var benefitText = M.monthText(d.hr.monthly, 'benefits', m);
    var benefits = (benefitText ? [{ title: benefitText }] : []).concat(d.hr.benefits);

    return [
      bulletin('HR Bulletin · ' + M.MONTH_NAMES[m - 1], d.hr.bulletin, M.monthText(d.hr.monthly, 'bulletin', m)),
      card('Upcoming Bank Holidays', holidays, '', 'From ' + M.MONTH_NAMES[m - 1]),
      card('Benefits Announcements · ' + M.MONTH_NAMES[m - 1], textList(benefits, 'No benefits announcements for ' + M.MONTH_NAMES[m - 1] + '.'), 'feature')
    ].join('');
  }

  function renderCommercial(d) {
    var c = d.commercial;
    var m = month();
    var pay = c.paydays.filter(function (p) { return p.month === m; })[0];
    var paydayHtml = pay
      ? '<div class="payday__weekday">' + esc(parseDate(pay.date).toLocaleDateString('en-GB', { weekday: 'long' })) + '</div>' +
        '<div class="payday__date">' + esc(parseDate(pay.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })) + '</div>'
      : '<p class="empty">Payday not yet confirmed for ' + esc(M.MONTH_NAMES[m - 1]) + '.</p>';

    // Best projects: the selected month's list (names) wins, enriched with any
    // client / value / margin details from the standing bestProjects list.
    var details = {};
    c.bestProjects.forEach(function (p) { details[p.name.toLowerCase()] = p; });
    var monthNames = M.monthList(c.monthly, 'bestProjects', m);
    var projects = monthNames.length
      ? monthNames.map(function (n) { return details[n.toLowerCase()] || { name: n, client: '', value: null, margin: null }; })
      : c.bestProjects.slice().sort(function (a, b) { return (b.value || 0) - (a.value || 0); });
    projects = projects.slice(0, 5);
    var hasValue = projects.some(function (p) { return p.value != null; });
    var hasMargin = projects.some(function (p) { return p.margin != null; });
    var maxVal = Math.max.apply(null, projects.map(function (p) { return p.value || 0; }).concat([1]));

    var table = projects.length ? '<table class="table' + (hasValue || hasMargin ? '' : ' table--names') + '"><thead><tr><th></th><th>Project</th>' +
      (hasValue ? '<th class="num">Value</th>' : '') + (hasMargin ? '<th class="num">Margin</th>' : '') + '</tr></thead><tbody>' +
      projects.map(function (p, i) {
        return '<tr><td style="width:2.6em"><span class="rank">' + (i + 1) + '</span></td>' +
          '<td><div class="proj__name">' + esc(p.name) + '</div>' + (p.client ? '<div class="proj__client">' + esc(p.client) + '</div>' : '') +
          (hasValue && p.value != null ? '<div class="value-bar"><span style="width:' + (p.value / maxVal * 100) + '%"></span></div>' : '') + '</td>' +
          (hasValue ? '<td class="num">' + (p.value != null ? esc(M.formatCurrency(p.value)) : '—') + '</td>' : '') +
          (hasMargin ? '<td class="num">' + (p.margin != null ? esc(p.margin.toFixed(1)) + '%' : '—') + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table>' : '<p class="empty">No best performing projects listed for ' + esc(M.MONTH_NAMES[m - 1]) + '.</p>';

    var tally = M.projectAppearances(c.monthly, 'bestProjects', m).slice(0, 5);
    var maxCount = tally.length ? tally[0].count : 1;
    var summary = tally.length ? '<div class="tally"><h3 class="tally__title">' + esc(state.data.meta.year + ' Top Performing Projects (YTD Appearances)') +
      '<span>Jan – ' + esc(shortMonth(m)) + '</span></h3><ol class="tally__list">' + tally.map(function (t) {
        return '<li class="tally__row"><div class="tally__main"><div class="tally__name">' + esc(t.name) + '</div>' +
          '<div class="tally__months">' + esc(t.months.map(shortMonth).join(' · ')) + '</div></div>' +
          '<div class="tally__bar"><span style="width:' + (t.count / maxCount * 100) + '%"></span></div>' +
          '<div class="tally__count">' + t.count + '<small>' + (t.count === 1 ? 'month' : 'months') + '</small></div></li>';
      }).join('') + '</ol></div>' : '';

    var payrollText = M.monthText(c.monthly, 'payrollBulletin', m);
    var payroll = (payrollText ? [{ title: payrollText }] : []).concat(c.payrollBulletins);

    return [
      card('What Day is Payday? · ' + M.MONTH_NAMES[m - 1], paydayHtml, 'payday'),
      card('Payroll Bulletins · ' + M.MONTH_NAMES[m - 1], textList(payroll, 'No payroll bulletins for ' + M.MONTH_NAMES[m - 1] + '.'), 'feature'),
      card('Best Performing Projects · ' + M.MONTH_NAMES[m - 1], '<div class="winner">' + table + '</div>' + summary, 'projects', hasValue ? 'Ranked by value' : '')
    ].join('');
  }

  // ---------------------------------------------------------------- rendering

  function buildShell() {
    el.slides.innerHTML = '';
    el.dots.innerHTML = '';
    sections = [];
    fills = [];
    DEPARTMENTS.forEach(function (dept, i) {
      var s = document.createElement('div');
      s.className = 'slide slide--' + dept.cls;
      s.setAttribute('aria-label', dept.title);
      el.slides.appendChild(s);
      sections.push(s);

      var dot = document.createElement('li');
      dot.className = 'dots__dot';
      dot.title = dept.title;
      dot.innerHTML = '<span class="dots__fill"></span>';
      el.dots.appendChild(dot);
      fills.push(dot.firstChild);
      void i;
    });
  }

  function renderAll() {
    if (!state.data) return;
    if (!sections.length) buildShell();
    DEPARTMENTS.forEach(function (dept, i) {
      sections[i].innerHTML = dept.render(state.data);
    });
    el.period.textContent = M.periodLabel(state.viewMonth, state.data.meta.currentMonth, state.data.meta.year);
    applyActive(null);
    fitText();
  }

  /**
   * Shrink large free-text (bulletins, list text) until its card no longer overflows,
   * so long staff-entered messages never get clipped on the TV. Inactive slides are
   * still laid out (only transparent), so they can be measured too.
   */
  function fitText() {
    var cards = el.slides.querySelectorAll('.bulletin, .card');
    Array.prototype.forEach.call(cards, function (cardEl) {
      var targets = cardEl.querySelectorAll('.bulletin__title, .bulletin__body, .list__title, .list__detail, .proj__name, .tally__name');
      if (!targets.length) return;
      Array.prototype.forEach.call(targets, function (t) { t.style.fontSize = ''; });
      var scale = 1;
      var base = Array.prototype.map.call(targets, function (t) { return parseFloat(getComputedStyle(t).fontSize); });
      while (cardEl.scrollHeight > cardEl.clientHeight + 1 && scale > 0.35) {
        scale *= 0.92;
        Array.prototype.forEach.call(targets, function (t, i) { t.style.fontSize = (base[i] * scale) + 'px'; });
      }
    });
  }

  function applyActive(prevIndex) {
    var dept = DEPARTMENTS[state.index];
    el.body.setAttribute('data-dept', dept.key);
    el.title.textContent = dept.title;
    sections.forEach(function (s, i) {
      s.classList.toggle('is-active', i === state.index);
      s.setAttribute('aria-hidden', i === state.index ? 'false' : 'true');
    });
    Array.prototype.forEach.call(el.dots.children, function (d, i) {
      d.classList.toggle('is-active', i === state.index);
    });
    if (prevIndex !== null && prevIndex !== state.index) {
      var leaving = sections[prevIndex];
      leaving.classList.add('is-leaving');
      setTimeout(function () { leaving.classList.remove('is-leaving'); }, TRANSITION_MS);
    }
  }

  function go(next) {
    if (!state.data) return;
    var prev = state.index;
    state.index = (next + DEPARTMENTS.length) % DEPARTMENTS.length;
    state.elapsed = 0;
    applyActive(prev);
    // Loop restart: pick up any edits made to data/dashboard.json without a page refresh.
    if (state.index === 0 && prev === DEPARTMENTS.length - 1) loadDashboard();
  }

  // ---------------------------------------------------------------- data

  function loadDashboard() {
    return fetch('/api/dashboard', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        var sig = JSON.stringify(data);
        if (sig === state.dataSig) return;
        state.data = data;
        state.dataSig = sig;
        renderAll();
      })
      .catch(function (e) {
        console.warn('Dashboard fetch failed:', e);
        if (!state.data) setTimeout(loadDashboard, 10000);
      });
  }

  function loadNews() {
    return fetch('/api/news', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (news) {
        var items = (news.items || []).map(function (i) { return i.title; });
        if (!items.length) items = ['Welcome to the Morson Praxis Communications Dashboard'];
        var sig = items.join('|');
        if (sig === state.newsSig) return;
        state.newsSig = sig;
        var html = items.map(function (t) { return '<span class="ticker__item">' + esc(t) + '</span>'; }).join('');
        // Two identical copies so translateX(-50%) loops seamlessly.
        el.ticker.innerHTML = html + html;
        sizeTicker();
      })
      .catch(function (e) { console.warn('News fetch failed:', e); });
  }

  function sizeTicker() {
    var half = el.ticker.scrollWidth / 2;
    var pxPerSecond = Math.max(60, el.stage.clientWidth * 0.06);
    el.ticker.style.setProperty('--ticker-duration', Math.max(20, half / pxPerSecond) + 's');
  }

  // ---------------------------------------------------------------- timing

  function tick(ts) {
    if (state.lastTs === null) state.lastTs = ts;
    var dt = Math.min(1000, ts - state.lastTs); // clamp after a hidden tab resumes
    state.lastTs = ts;
    if (state.data && !state.paused) {
      state.elapsed += dt;
      if (state.elapsed >= durationMs()) go(state.index + 1);
    }
    var f = fills[state.index];
    if (f) f.style.transform = 'scaleX(' + Math.min(1, state.elapsed / durationMs()) + ')';
    requestAnimationFrame(tick);
  }

  function setPaused(p) {
    state.paused = p;
    el.paused.hidden = !p;
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowRight': e.preventDefault(); go(state.index + 1); break;
      case 'ArrowLeft': e.preventDefault(); go(state.index - 1); break;
      case ' ':
      case 'Spacebar': e.preventDefault(); setPaused(!state.paused); break;
      case 'm':
      case 'M':
        if (!state.data) return;
        state.viewMonth = M.nextViewMonth(state.viewMonth);
        renderAll();
        break;
    }
  });

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    sizeTicker();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fitText, 150);
  });
  // Web fonts change text metrics: re-fit once they have loaded.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitText);

  // Demo deep links: /?slide=3 starts on IT & Systems, /?month=6 starts on June, /?paused=1 starts paused.
  var params = new URLSearchParams(location.search);
  var startSlide = Number(params.get('slide'));
  if (startSlide >= 1 && startSlide <= DEPARTMENTS.length) state.index = startSlide - 1;
  var startMonth = Number(params.get('month'));
  if (startMonth >= 1 && startMonth <= 12) state.viewMonth = startMonth;
  if (params.get('paused') === '1') setPaused(true);

  loadDashboard();
  loadNews();
  setInterval(loadNews, NEWS_REFRESH_MS);
  requestAnimationFrame(tick);
})();
