/**
 * Shared metric helpers (UMD): used by the browser (window.DashboardMetrics)
 * and by Node (require('../public/metrics.js')) so the TV view and the
 * unit tests run exactly the same calculation code.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DashboardMetrics = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  function clampMonth(month) {
    var m = Math.round(Number(month));
    if (!Number.isFinite(m)) return 12;
    return Math.min(12, Math.max(1, m));
  }

  /** Find the record for a given month (1-12) in a monthly array. */
  function monthRecord(monthly, month) {
    var m = clampMonth(month);
    if (!Array.isArray(monthly)) return null;
    for (var i = 0; i < monthly.length; i++) {
      if (monthly[i] && Number(monthly[i].month) === m) return monthly[i];
    }
    return null;
  }

  /** Value of `field` for one month (0 if missing / not a number). */
  function monthlyValue(monthly, field, month) {
    var rec = monthRecord(monthly, month);
    var v = rec ? Number(rec[field]) : 0;
    return Number.isFinite(v) ? v : 0;
  }

  /** Cumulative year-to-date total of `field` for months 1..month inclusive. */
  function cumulativeValue(monthly, field, month) {
    var m = clampMonth(month);
    if (!Array.isArray(monthly)) return 0;
    var total = 0;
    for (var i = 0; i < monthly.length; i++) {
      var rec = monthly[i];
      if (!rec) continue;
      var recMonth = Number(rec.month);
      var v = Number(rec[field]);
      if (recMonth >= 1 && recMonth <= m && Number.isFinite(v)) total += v;
    }
    return total;
  }

  /** Per-month free text (e.g. a bulletin). '' when missing or the spreadsheet's "None". */
  function monthText(monthly, field, month) {
    var rec = monthRecord(monthly, month);
    var v = rec && typeof rec[field] === 'string' ? rec[field].trim() : '';
    return /^none$/i.test(v) ? '' : v;
  }

  /** Per-month list of names (e.g. best projects). Always an array. */
  function monthList(monthly, field, month) {
    var rec = monthRecord(monthly, month);
    var v = rec ? rec[field] : null;
    if (typeof v === 'string') v = v.split(',');
    if (!Array.isArray(v)) return [];
    return v.map(function (x) { return String(x && x.name !== undefined ? x.name : x).trim(); })
      .filter(function (x) { return x && !/^none$/i.test(x); });
  }

  /** 12-element series of `field` values (Jan..Dec) for charts. */
  function series(monthly, field) {
    var out = [];
    for (var m = 1; m <= 12; m++) out.push(monthlyValue(monthly, field, m));
    return out;
  }

  /**
   * Resolve the view mode into a concrete month.
   * viewMonth === null  -> cumulative view, anchored at the data's currentMonth.
   * viewMonth 1..12     -> that specific month.
   */
  function resolveMonth(viewMonth, currentMonth) {
    if (viewMonth === null || viewMonth === undefined) return clampMonth(currentMonth);
    return clampMonth(viewMonth);
  }

  /** Header label, e.g. "December 2023 · YTD" or "March 2023 · Monthly". */
  function periodLabel(viewMonth, currentMonth, year) {
    var m = resolveMonth(viewMonth, currentMonth);
    var mode = viewMonth === null || viewMonth === undefined ? 'YTD' : 'Monthly';
    return MONTH_NAMES[m - 1] + ' ' + year + ' · ' + mode;
  }

  /** M-key cycle: Cumulative -> Jan -> ... -> Dec -> Cumulative. */
  function nextViewMonth(viewMonth) {
    if (viewMonth === null || viewMonth === undefined) return 1;
    if (viewMonth >= 12) return null;
    return viewMonth + 1;
  }

  /** Round a maximum up to a "nice" axis ceiling: 3,205,000 -> 4,000,000; 124 -> 150. */
  function niceCeil(n) {
    var v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(v)));
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) {
      if (v <= steps[i] * mag + 1e-9) return steps[i] * mag;
    }
    return 10 * mag;
  }

  /**
   * Line-chart geometry in a 0-100 box. x is centred in 12 equal columns (so points
   * line up with the month axis); y is 0 at the top, 100 at the baseline.
   */
  function chartPoints(values, max) {
    var n = values.length;
    var top = max > 0 ? max : 1;
    return values.map(function (v, i) {
      var val = Math.max(0, Number(v) || 0);
      return {
        x: ((i + 0.5) / n) * 100,
        y: 100 - (Math.min(val, top) / top) * 100,
        value: val
      };
    });
  }

  /** Split status items into bad / good / unknown groups, keeping their original order. */
  function groupByStatus(items, goodStatus, badStatus) {
    var out = { bad: [], good: [], unknown: [] };
    (Array.isArray(items) ? items : []).forEach(function (i) {
      if (!i) return;
      if (i.status === badStatus) out.bad.push(i);
      else if (i.status === goodStatus) out.good.push(i);
      else out.unknown.push(i);
    });
    return out;
  }

  /**
   * Tally how many months each project was a best performer, months 1..month inclusive.
   * Projects are matched on their code (e.g. "NR243") so spelling variants of the same
   * project in the workbook count together; the first name seen is used for display.
   * Sorted by appearances (desc), then by first appearance.
   */
  function projectAppearances(monthly, field, month) {
    var m = clampMonth(month);
    var byKey = {};
    var order = [];
    for (var mm = 1; mm <= m; mm++) {
      monthList(monthly, field, mm).forEach(function (name) {
        var code = name.match(/\b([A-Z]{2}\d{3})\b/i);
        var key = code ? code[1].toUpperCase() : name.toLowerCase();
        if (!byKey[key]) {
          byKey[key] = { code: code ? key : '', name: name, count: 0, months: [] };
          order.push(key);
        }
        byKey[key].count++;
        if (byKey[key].months.indexOf(mm) < 0) byKey[key].months.push(mm);
      });
    }
    return order.map(function (k, i) { return { item: byKey[k], i: i }; })
      .sort(function (a, b) { return b.item.count - a.item.count || a.i - b.i; })
      .map(function (x) { return x.item; });
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString('en-GB');
  }

  /** £ formatting with compact suffixes for TV readability: £4.25m, £850k. */
  function formatCurrency(n) {
    var v = Number(n) || 0;
    var abs = Math.abs(v);
    if (abs >= 1e6) return '£' + trim(v / 1e6) + 'm';
    if (abs >= 1e3) return '£' + trim(v / 1e3) + 'k';
    return '£' + v.toLocaleString('en-GB');
  }

  function trim(x) {
    return (Math.round(x * 100) / 100).toString();
  }

  return {
    MONTH_NAMES: MONTH_NAMES,
    clampMonth: clampMonth,
    monthRecord: monthRecord,
    monthlyValue: monthlyValue,
    cumulativeValue: cumulativeValue,
    monthText: monthText,
    monthList: monthList,
    series: series,
    resolveMonth: resolveMonth,
    periodLabel: periodLabel,
    nextViewMonth: nextViewMonth,
    niceCeil: niceCeil,
    chartPoints: chartPoints,
    groupByStatus: groupByStatus,
    projectAppearances: projectAppearances,
    formatNumber: formatNumber,
    formatCurrency: formatCurrency
  };
});
