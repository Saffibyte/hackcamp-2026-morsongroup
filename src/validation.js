'use strict';

/**
 * Dashboard JSON validation + normalisation.
 *
 * - validateDashboard(obj)  -> { valid, errors[] }   strict check used by PUT /api/dashboard
 * - normaliseDashboard(obj) -> complete, clean object used by GET /api/dashboard;
 *                              never throws, fills any missing / malformed field with a safe default.
 */

const SYSTEM_STATUSES = ['Online', 'Offline'];
const BUILD_STATUSES = ['Successful build', 'Build fail'];

const DEFAULT_SYSTEMS = [
  'Database 1 Dev', 'Database 2 Dev',
  'Database UK Live', 'Database EU West Live', 'Database EU South Live',
  'Morson Web App Dev', 'Morson Web App Live',
  'Morson API Dev', 'Morson API Live'
];

const DEFAULT_BUILDS = [
  'Morson Main Timesheet Tracker', 'Morson Accounts Management App',
  'Morson HR website', 'Morson BIM Modelling Tool'
];

// Required numeric fields per month (these sections must always have a `monthly` array).
const MONTHLY_FIELDS = {
  businessDevelopment: ['bids', 'liveBids', 'liveBidsValue', 'currentLeads'],
  healthSafety: ['accidents', 'absences'],
  itSystems: ['scheduledOutageDays']
};

// Optional per-month text / list fields. hr.monthly and commercial.monthly are optional arrays.
const MONTHLY_TEXT = {
  healthSafety: { text: ['bulletin'], lists: [] },
  hr: { text: ['bulletin', 'benefits'], lists: [] },
  commercial: { text: ['payrollBulletin'], lists: ['bestProjects'] }
};

// ---------- small helpers ----------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNonNegNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isMonth = (v) => Number.isInteger(v) && v >= 1 && v <= 12;
const isIsoDate = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

function str(v, fallback = '') {
  return isStr(v) ? v.trim() : fallback;
}

/** Free text where the spreadsheet convention "None" means "nothing this month". */
function txt(v) {
  const s = str(v);
  return /^none$/i.test(s) ? '' : s;
}

/** A list of names: accepts ["A", "B"], [{ name: "A" }], or a comma-separated string "A, B". */
function nameList(v) {
  const raw = isStr(v) ? v.split(',') : arr(v).map((i) => (isObj(i) ? i.name : i));
  return raw.map(txt).filter(Boolean);
}

/** Optional non-negative number: returns null when absent or invalid. */
function optNum(v) {
  const n = num(v, -1);
  return n >= 0 ? n : null;
}

function num(v, fallback = 0) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : fallback;
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

/** Always returns 12 records (months 1..12) with every numeric, text and list field present. */
function normaliseMonthly(list, fields, { text = [], lists = [] } = {}) {
  const byMonth = new Map();
  for (const rec of arr(list)) {
    if (isObj(rec) && isMonth(Number(rec.month))) byMonth.set(Number(rec.month), rec);
  }
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const src = byMonth.get(m) || {};
    const rec = { month: m };
    for (const f of fields) rec[f] = num(src[f], 0);
    for (const f of text) rec[f] = txt(src[f]);
    for (const f of lists) rec[f] = nameList(src[f]);
    out.push(rec);
  }
  return out;
}

function normaliseTextItems(list, keys) {
  return arr(list)
    .filter(isObj)
    .map((item) => {
      const o = {};
      for (const k of keys) o[k] = str(item[k]);
      return o;
    })
    .filter((o) => keys.some((k) => o[k] !== ''));
}

function normaliseStatusList(list, defaults, allowed, withVersion = false) {
  const items = arr(list).filter(isObj).filter((i) => str(i.name) !== '');
  const source = items.length ? items : defaults.map((name) => ({ name }));
  return source.map((i) => {
    const out = {
      name: str(i.name),
      status: allowed.includes(i.status) ? i.status : 'Unknown',
      note: txt(i.note)
    };
    if (withVersion) out.version = str(i.version);
    return out;
  });
}

function normaliseBulletin(b, fallbackTitle) {
  if (isStr(b)) return { title: fallbackTitle, body: txt(b) };
  const o = isObj(b) ? b : {};
  return { title: str(o.title, fallbackTitle) || fallbackTitle, body: txt(o.body) };
}

// ---------- normalise (GET) ----------

function normaliseDashboard(input) {
  const d = isObj(input) ? input : {};
  const meta = isObj(d.meta) ? d.meta : {};
  const bd = isObj(d.businessDevelopment) ? d.businessDevelopment : {};
  const hs = isObj(d.healthSafety) ? d.healthSafety : {};
  const it = isObj(d.itSystems) ? d.itSystems : {};
  const hr = isObj(d.hr) ? d.hr : {};
  const cm = isObj(d.commercial) ? d.commercial : {};

  const year = Number.isInteger(meta.year) ? meta.year : new Date().getFullYear();
  const rotation = num(meta.rotationSeconds, 30);

  return {
    meta: {
      title: str(meta.title, 'Communications Dashboard') || 'Communications Dashboard',
      organisation: str(meta.organisation, 'Morson Praxis') || 'Morson Praxis',
      year,
      currentMonth: isMonth(meta.currentMonth) ? meta.currentMonth : 12,
      rotationSeconds: rotation >= 5 && rotation <= 600 ? rotation : 30,
      lastUpdated: str(meta.lastUpdated)
    },
    businessDevelopment: {
      monthly: normaliseMonthly(bd.monthly, MONTHLY_FIELDS.businessDevelopment)
    },
    healthSafety: {
      monthly: normaliseMonthly(hs.monthly, MONTHLY_FIELDS.healthSafety, MONTHLY_TEXT.healthSafety),
      bulletin: normaliseBulletin(hs.bulletin, 'H&S Bulletin')
    },
    itSystems: {
      monthly: normaliseMonthly(it.monthly, MONTHLY_FIELDS.itSystems),
      systems: normaliseStatusList(it.systems, DEFAULT_SYSTEMS, SYSTEM_STATUSES),
      builds: normaliseStatusList(it.builds, DEFAULT_BUILDS, BUILD_STATUSES, true)
    },
    hr: {
      monthly: normaliseMonthly(hr.monthly, [], MONTHLY_TEXT.hr),
      bulletin: normaliseBulletin(hr.bulletin, 'HR Bulletin'),
      bankHolidays: arr(hr.bankHolidays)
        .filter((h) => isObj(h) && isIsoDate(h.date))
        .map((h) => ({ date: h.date, name: str(h.name, 'Bank Holiday') || 'Bank Holiday' }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      benefits: normaliseTextItems(hr.benefits, ['title', 'detail'])
    },
    commercial: {
      monthly: normaliseMonthly(cm.monthly, [], MONTHLY_TEXT.commercial),
      paydays: arr(cm.paydays)
        .filter((p) => isObj(p) && isMonth(Number(p.month)) && isIsoDate(p.date))
        .map((p) => ({ month: Number(p.month), date: p.date })),
      payrollBulletins: normaliseTextItems(cm.payrollBulletins, ['title', 'detail']),
      bestProjects: arr(cm.bestProjects)
        .filter((p) => isObj(p) && str(p.name) !== '')
        .map((p) => ({
          name: str(p.name),
          client: str(p.client),
          value: optNum(p.value), // null = not supplied (hidden on the TV, never shown as £0)
          margin: optNum(p.margin)
        }))
    }
  };
}

// ---------- strict validation (PUT) ----------

function validateDashboard(input) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);

  if (!isObj(input)) {
    return { valid: false, errors: ['root: must be a JSON object'] };
  }

  const requiredSections = ['meta', 'businessDevelopment', 'healthSafety', 'itSystems', 'hr', 'commercial'];
  for (const s of requiredSections) {
    if (!isObj(input[s])) err(s, 'missing or not an object');
  }
  if (errors.length) return { valid: false, errors };

  const { meta } = input;
  if (!Number.isInteger(meta.year) || meta.year < 2000 || meta.year > 2100) err('meta.year', 'must be an integer year (2000-2100)');
  if (!isMonth(meta.currentMonth)) err('meta.currentMonth', 'must be an integer 1-12');
  if (meta.rotationSeconds !== undefined && !(isNonNegNum(meta.rotationSeconds) && meta.rotationSeconds >= 5 && meta.rotationSeconds <= 600)) {
    err('meta.rotationSeconds', 'must be a number between 5 and 600');
  }

  for (const [section, fields] of Object.entries(MONTHLY_FIELDS)) {
    const monthly = input[section].monthly;
    if (!Array.isArray(monthly)) {
      err(`${section}.monthly`, 'must be an array of month records');
      continue;
    }
    const seen = new Set();
    monthly.forEach((rec, i) => {
      const p = `${section}.monthly[${i}]`;
      if (!isObj(rec)) return err(p, 'must be an object');
      if (!isMonth(rec.month)) err(`${p}.month`, 'must be an integer 1-12');
      else if (seen.has(rec.month)) err(`${p}.month`, `duplicate month ${rec.month}`);
      else seen.add(rec.month);
      for (const f of fields) {
        if (!isNonNegNum(rec[f])) err(`${p}.${f}`, 'must be a non-negative number');
      }
    });
  }

  // Optional per-month text/list fields (and the optional hr.monthly / commercial.monthly arrays).
  for (const [section, { text, lists }] of Object.entries(MONTHLY_TEXT)) {
    const monthly = input[section].monthly;
    if (monthly === undefined) continue;
    if (!Array.isArray(monthly)) {
      err(`${section}.monthly`, 'must be an array of month records');
      continue;
    }
    const seen = new Set();
    monthly.forEach((rec, i) => {
      const p = `${section}.monthly[${i}]`;
      if (!isObj(rec)) return err(p, 'must be an object');
      if (!MONTHLY_FIELDS[section]) {
        if (!isMonth(rec.month)) err(`${p}.month`, 'must be an integer 1-12');
        else if (seen.has(rec.month)) err(`${p}.month`, `duplicate month ${rec.month}`);
        else seen.add(rec.month);
      }
      for (const f of text) {
        if (rec[f] !== undefined && !isStr(rec[f])) err(`${p}.${f}`, 'must be a string');
      }
      for (const f of lists) {
        const v = rec[f];
        if (v === undefined || isStr(v)) continue;
        if (!Array.isArray(v) || !v.every((x) => isStr(x) || (isObj(x) && isStr(x.name)))) {
          err(`${p}.${f}`, 'must be a list of names (strings)');
        }
      }
    });
  }

  const checkBulletin = (b, p) => {
    if (isStr(b)) return;
    if (!isObj(b) || !isStr(b.body)) err(p, 'must be a string or { title, body } with a string body');
  };
  checkBulletin(input.healthSafety.bulletin, 'healthSafety.bulletin');
  checkBulletin(input.hr.bulletin, 'hr.bulletin');

  const checkStatuses = (list, p, allowed) => {
    if (!Array.isArray(list)) return err(p, 'must be an array');
    list.forEach((item, i) => {
      if (!isObj(item) || !isStr(item.name) || item.name.trim() === '') err(`${p}[${i}].name`, 'must be a non-empty string');
      if (!isObj(item) || !allowed.includes(item.status)) err(`${p}[${i}].status`, `must be one of: ${allowed.join(', ')}`);
      for (const k of ['note', 'version']) {
        if (isObj(item) && item[k] !== undefined && !isStr(item[k])) err(`${p}[${i}].${k}`, 'must be a string');
      }
    });
  };
  checkStatuses(input.itSystems.systems, 'itSystems.systems', SYSTEM_STATUSES);
  checkStatuses(input.itSystems.builds, 'itSystems.builds', BUILD_STATUSES);

  const checkTextList = (list, p, keys) => {
    if (!Array.isArray(list)) return err(p, 'must be an array');
    list.forEach((item, i) => {
      if (!isObj(item)) return err(`${p}[${i}]`, 'must be an object');
      for (const k of keys) if (!isStr(item[k])) err(`${p}[${i}].${k}`, 'must be a string');
    });
  };
  checkTextList(input.hr.benefits, 'hr.benefits', ['title', 'detail']);
  checkTextList(input.commercial.payrollBulletins, 'commercial.payrollBulletins', ['title', 'detail']);

  if (!Array.isArray(input.hr.bankHolidays)) err('hr.bankHolidays', 'must be an array');
  else input.hr.bankHolidays.forEach((h, i) => {
    if (!isObj(h) || !isIsoDate(h.date)) err(`hr.bankHolidays[${i}].date`, 'must be a YYYY-MM-DD date');
    if (!isObj(h) || !isStr(h.name)) err(`hr.bankHolidays[${i}].name`, 'must be a string');
  });

  if (!Array.isArray(input.commercial.paydays)) err('commercial.paydays', 'must be an array');
  else input.commercial.paydays.forEach((p, i) => {
    if (!isObj(p) || !isMonth(p.month)) err(`commercial.paydays[${i}].month`, 'must be an integer 1-12');
    if (!isObj(p) || !isIsoDate(p.date)) err(`commercial.paydays[${i}].date`, 'must be a YYYY-MM-DD date');
  });

  if (!Array.isArray(input.commercial.bestProjects)) err('commercial.bestProjects', 'must be an array');
  else input.commercial.bestProjects.forEach((p, i) => {
    if (!isObj(p) || !isStr(p.name) || !p.name.trim()) err(`commercial.bestProjects[${i}].name`, 'must be a non-empty string');
    // value (£) and margin (%) are optional, but must be numbers when given.
    if (isObj(p) && p.value != null && !isNonNegNum(p.value)) err(`commercial.bestProjects[${i}].value`, 'must be a non-negative number');
    if (isObj(p) && p.margin != null && !isNonNegNum(p.margin)) err(`commercial.bestProjects[${i}].margin`, 'must be a non-negative number (percent)');
  });

  return { valid: errors.length === 0, errors };
}

module.exports = {
  validateDashboard,
  normaliseDashboard,
  SYSTEM_STATUSES,
  BUILD_STATUSES,
  DEFAULT_SYSTEMS,
  DEFAULT_BUILDS
};
