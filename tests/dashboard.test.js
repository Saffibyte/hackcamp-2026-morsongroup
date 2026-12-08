'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateDashboard, normaliseDashboard } = require('../src/validation');
const { getNews, parseHeadlines, parseFeed, isFeed, DEFAULT_NEWS_URL } = require('../src/news');
const auth = require('../src/auth');
const { createApp } = require('../src/app');
const metrics = require('../public/metrics');

const ROOT = path.join(__dirname, '..');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dashboard.json'), 'utf8'));
const FALLBACK_FILE = path.join(ROOT, 'data', 'news-fallback.json');

const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- validation

describe('JSON validation', () => {
  test('shipped data/dashboard.json is valid', () => {
    const { valid, errors } = validateDashboard(SAMPLE);
    assert.deepEqual(errors, []);
    assert.equal(valid, true);
  });

  test('shipped data has 12 months for every monthly section', () => {
    for (const s of ['businessDevelopment', 'healthSafety', 'itSystems']) {
      assert.equal(SAMPLE[s].monthly.length, 12, s);
    }
  });

  test('shipped data has all 9 systems and all 4 builds', () => {
    assert.equal(SAMPLE.itSystems.systems.length, 9);
    assert.equal(SAMPLE.itSystems.builds.length, 4);
  });

  test('rejects non-object roots', () => {
    for (const bad of [null, [], 'x', 42]) {
      assert.equal(validateDashboard(bad).valid, false);
    }
  });

  test('reports missing sections', () => {
    const d = clone(SAMPLE);
    delete d.hr;
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.startsWith('hr:')));
  });

  test('rejects negative / non-numeric monthly figures', () => {
    const d = clone(SAMPLE);
    d.businessDevelopment.monthly[0].bids = -3;
    d.healthSafety.monthly[1].absences = 'lots';
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.includes('businessDevelopment.monthly[0].bids')));
    assert.ok(r.errors.some((e) => e.includes('healthSafety.monthly[1].absences')));
  });

  test('rejects out-of-range and duplicate months', () => {
    const d = clone(SAMPLE);
    d.itSystems.monthly[0].month = 13;
    d.itSystems.monthly[2].month = 2;
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.includes('must be an integer 1-12')));
    assert.ok(r.errors.some((e) => e.includes('duplicate month 2')));
  });

  test('rejects unknown system / build statuses', () => {
    const d = clone(SAMPLE);
    d.itSystems.systems[0].status = 'Maybe';
    d.itSystems.builds[0].status = 'Online';
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.startsWith('itSystems.systems[0].status')));
    assert.ok(r.errors.some((e) => e.startsWith('itSystems.builds[0].status')));
  });

  test('rejects wrongly-typed optional per-month fields, notes and project figures', () => {
    const d = clone(SAMPLE);
    d.healthSafety.monthly[0].bulletin = 42;
    d.hr.monthly[0].month = 13;
    d.commercial.monthly[0].bestProjects = [7];
    d.itSystems.builds[0].version = 2.4;
    d.commercial.bestProjects = [{ name: 'Project 1', value: -5 }];
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.startsWith('healthSafety.monthly[0].bulletin')));
    assert.ok(r.errors.some((e) => e.startsWith('hr.monthly[0].month')));
    assert.ok(r.errors.some((e) => e.startsWith('commercial.monthly[0].bestProjects')));
    assert.ok(r.errors.some((e) => e.startsWith('itSystems.builds[0].version')));
    assert.ok(r.errors.some((e) => e.startsWith('commercial.bestProjects[0].value')));
  });

  test('accepts best projects without value / margin', () => {
    const d = clone(SAMPLE);
    d.commercial.bestProjects = [{ name: 'Project 12' }];
    assert.deepEqual(validateDashboard(d).errors, []);
  });

  test('rejects bad dates and currentMonth', () => {
    const d = clone(SAMPLE);
    d.meta.currentMonth = 0;
    d.hr.bankHolidays[0].date = '25/12/2023';
    const r = validateDashboard(d);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.startsWith('meta.currentMonth')));
    assert.ok(r.errors.some((e) => e.startsWith('hr.bankHolidays[0].date')));
  });
});

describe('normalisation (safe defaults for GET)', () => {
  test('empty input yields a complete, valid dashboard', () => {
    const n = normaliseDashboard({});
    assert.equal(n.meta.currentMonth, 12);
    assert.equal(n.meta.rotationSeconds, 30);
    assert.equal(n.businessDevelopment.monthly.length, 12);
    assert.equal(n.itSystems.systems.length, 9);
    assert.equal(n.itSystems.builds.length, 4);
    assert.deepEqual(n.hr.bankHolidays, []);
    // A defaulted object still describes the full shape the UI expects.
    for (const key of ['meta', 'businessDevelopment', 'healthSafety', 'itSystems', 'hr', 'commercial']) {
      assert.ok(n[key], key);
    }
  });

  test('garbage input (null, string) never throws', () => {
    assert.doesNotThrow(() => normaliseDashboard(null));
    assert.doesNotThrow(() => normaliseDashboard('nonsense'));
  });

  test('missing months are filled with zeros; bad numbers coerced to 0', () => {
    const n = normaliseDashboard({ healthSafety: { monthly: [{ month: 3, accidents: 4, absences: 'x' }] } });
    assert.equal(n.healthSafety.monthly.length, 12);
    assert.deepEqual(n.healthSafety.monthly[2], { month: 3, accidents: 4, absences: 0, bulletin: '' });
    assert.deepEqual(n.healthSafety.monthly[0], { month: 1, accidents: 0, absences: 0, bulletin: '' });
  });

  test('unknown statuses become "Unknown" rather than a false Online', () => {
    const n = normaliseDashboard({ itSystems: { systems: [{ name: 'Website', status: 'up?' }] } });
    assert.deepEqual(n.itSystems.systems, [{ name: 'Website', status: 'Unknown', note: '' }]);
  });

  test('status notes and build versions are preserved', () => {
    const n = normaliseDashboard(SAMPLE);
    assert.deepEqual(n.itSystems.systems[0], { name: 'Database 1 Dev', status: 'Offline', note: 'unpatched' });
    assert.deepEqual(n.itSystems.builds[2], { name: 'Morson HR website', status: 'Build fail', note: 'see logs', version: 'V3.0' });
    assert.deepEqual(n.itSystems.builds[1], { name: 'Morson Accounts Management App', status: 'Successful build', note: '', version: 'V25.4' });
  });

  test('per-month text and list fields are kept for every month; "None" becomes empty', () => {
    const n = normaliseDashboard({
      healthSafety: { monthly: [{ month: 2, accidents: 1, absences: 38, bulletin: 'None' }, { month: 3, accidents: 1, absences: 50, bulletin: "Don't forget to lock your PCs!" }] },
      commercial: { monthly: [{ month: 4, bestProjects: 'Project 1, Project 5' }] }
    });
    assert.equal(n.healthSafety.monthly[1].bulletin, '');
    assert.equal(n.healthSafety.monthly[2].bulletin, "Don't forget to lock your PCs!");
    assert.equal(n.hr.monthly.length, 12);
    assert.deepEqual(n.hr.monthly[0], { month: 1, bulletin: '', benefits: '' });
    assert.deepEqual(n.commercial.monthly[3].bestProjects, ['Project 1', 'Project 5']);
    assert.deepEqual(n.commercial.monthly[0].bestProjects, []);
  });

  test('best projects without £ value / margin stay null (never shown as £0)', () => {
    const n = normaliseDashboard({ commercial: { bestProjects: [{ name: 'Project 12' }] } });
    assert.deepEqual(n.commercial.bestProjects, [{ name: 'Project 12', client: '', value: null, margin: null }]);
  });

  test('normalised official data matches the Hackcamp spreadsheet', () => {
    const n = normaliseDashboard(SAMPLE);
    assert.equal(n.meta.currentMonth, 12);
    assert.match(n.healthSafety.monthly[0].bulletin, /^Please check with your Line manager/);
    assert.match(n.healthSafety.monthly[2].bulletin, /^Please check your alloted training courses/);
    assert.match(n.healthSafety.monthly[11].bulletin, /^Please contact your Department Representative/);
    assert.equal(n.hr.monthly[9].bulletin, "Don't forget to book your required Annual leave by end of Quarter Four - only 5 days can be carried over into 2027.");
    assert.match(n.hr.monthly[3].benefits, /Performance Related Bonus/);
    assert.match(n.hr.monthly[11].benefits, /Christmas Bonus/);
    assert.match(n.commercial.monthly[11].payrollBulletin, /^December's Salary will be on the earlier date of 22nd December/);
    assert.deepEqual(n.commercial.monthly[5].bestProjects, ['Project NR243 Rail track maintenance scanner']);
    assert.deepEqual(n.commercial.paydays.map((p) => p.date), [
      '2026-01-28', '2026-02-27', '2026-03-27', '2026-04-28', '2026-05-28', '2026-06-26',
      '2026-07-28', '2026-08-28', '2026-09-28', '2026-10-28', '2026-11-27', '2026-12-22'
    ]);
    assert.deepEqual(n.hr.bankHolidays.map((h) => h.date), [
      '2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04',
      '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28'
    ]);
    assert.equal(n.itSystems.systems.filter((s) => s.status === 'Offline').length, 4);
    assert.equal(n.itSystems.systems.filter((s) => s.status === 'Online').length, 5);
    assert.equal(n.itSystems.builds.filter((b) => b.status === 'Build fail').length, 1);
  });

  test('2026 data: year, UK bank holidays and paydays on working days, no stale years in text', () => {
    assert.equal(SAMPLE.meta.year, 2026);
    const holidays = SAMPLE.hr.bankHolidays.map((h) => h.date);
    assert.equal(holidays.length, 8);
    assert.ok(holidays.every((d) => d.startsWith('2026-')));
    for (const p of SAMPLE.commercial.paydays) {
      const day = new Date(p.date + 'T12:00:00Z').getUTCDay();
      assert.ok(day >= 1 && day <= 5, `${p.date} is a weekday`);
      assert.ok(!holidays.includes(p.date), `${p.date} is not a bank holiday`);
      assert.equal(Number(p.date.slice(5, 7)), p.month);
    }
    const text = JSON.stringify([SAMPLE.hr.monthly, SAMPLE.commercial.monthly]);
    assert.doesNotMatch(text, /\b202[34]\b/);
    for (const r of SAMPLE.commercial.monthly) assert.match(r.payrollBulletin, /deadline of \d{1,2}(st|nd|rd|th) [A-Z][a-z]+ 2026\.$/);
    // Figures and names are unchanged from the workbook.
    assert.equal(metrics.cumulativeValue(SAMPLE.businessDevelopment.monthly, 'bids', 12), 816);
    assert.deepEqual(SAMPLE.commercial.monthly[11].bestProjects, ['Project MD443 Drone Navigation Software Update']);
  });

  test('string bulletins are upgraded to { title, body }', () => {
    const n = normaliseDashboard({ hr: { bulletin: 'Hello team' } });
    assert.deepEqual(n.hr.bulletin, { title: 'HR Bulletin', body: 'Hello team' });
  });

  test('normalising valid data keeps it valid', () => {
    assert.equal(validateDashboard(normaliseDashboard(SAMPLE)).valid, true);
  });
});

// ---------------------------------------------------------------- metrics

describe('monthly & cumulative metric calculation', () => {
  const monthly = [
    { month: 1, bids: 10 },
    { month: 2, bids: 5 },
    { month: 3, bids: 7 },
    { month: 4, bids: 'bad' }
  ];

  test('monthlyValue returns the value for that month', () => {
    assert.equal(metrics.monthlyValue(monthly, 'bids', 2), 5);
  });

  test('monthlyValue returns 0 for missing month or non-numeric value', () => {
    assert.equal(metrics.monthlyValue(monthly, 'bids', 9), 0);
    assert.equal(metrics.monthlyValue(monthly, 'bids', 4), 0);
  });

  test('cumulativeValue sums months 1..n inclusive', () => {
    assert.equal(metrics.cumulativeValue(monthly, 'bids', 1), 10);
    assert.equal(metrics.cumulativeValue(monthly, 'bids', 3), 22);
    assert.equal(metrics.cumulativeValue(monthly, 'bids', 12), 22);
  });

  test('cumulative ignores record order', () => {
    const shuffled = [monthly[2], monthly[0], monthly[1]];
    assert.equal(metrics.cumulativeValue(shuffled, 'bids', 2), 15);
  });

  test('YTD totals from the official Hackcamp dataset', () => {
    assert.equal(metrics.cumulativeValue(SAMPLE.businessDevelopment.monthly, 'bids', 12), 816);
    assert.equal(metrics.cumulativeValue(SAMPLE.businessDevelopment.monthly, 'bids', 3), 233);
    assert.equal(metrics.cumulativeValue(SAMPLE.healthSafety.monthly, 'accidents', 12), 31);
    assert.equal(metrics.cumulativeValue(SAMPLE.healthSafety.monthly, 'absences', 6), 84);
    assert.equal(metrics.cumulativeValue(SAMPLE.healthSafety.monthly, 'absences', 12), 230);
    assert.equal(metrics.cumulativeValue(SAMPLE.itSystems.monthly, 'scheduledOutageDays', 12), 25);
  });

  test('point-in-time figures come from the selected month', () => {
    assert.equal(metrics.monthlyValue(SAMPLE.businessDevelopment.monthly, 'liveBids', 12), 31);
    assert.equal(metrics.monthlyValue(SAMPLE.businessDevelopment.monthly, 'liveBidsValue', 12), 3205000);
    assert.equal(metrics.monthlyValue(SAMPLE.businessDevelopment.monthly, 'liveBidsValue', 7), 41500);
    assert.equal(metrics.monthlyValue(SAMPLE.businessDevelopment.monthly, 'currentLeads', 12), 45);
  });

  test('December live-bid value renders as the £3.21m callout', () => {
    const v = metrics.monthlyValue(SAMPLE.businessDevelopment.monthly, 'liveBidsValue', 12);
    assert.equal(metrics.formatCurrency(v), '£3.21m');
  });

  test('niceCeil rounds an axis maximum up to a readable value', () => {
    assert.equal(metrics.niceCeil(3205000), 4000000);
    assert.equal(metrics.niceCeil(124), 150);
    assert.equal(metrics.niceCeil(4000000), 4000000);
    assert.equal(metrics.niceCeil(0), 1);
  });

  test('chartPoints centres x in 12 month columns and maps y from the baseline', () => {
    const pts = metrics.chartPoints(metrics.series(SAMPLE.businessDevelopment.monthly, 'liveBidsValue'), 4000000);
    assert.equal(pts.length, 12);
    assert.ok(Math.abs(pts[0].x - 100 / 24) < 1e-9);
    assert.ok(Math.abs(pts[11].x - (100 - 100 / 24)) < 1e-9);
    assert.ok(Math.abs(pts[11].y - (100 - (3205000 / 4000000) * 100)) < 1e-9);
    assert.ok(pts.every((p) => p.y >= 0 && p.y <= 100));
    assert.equal(metrics.chartPoints([5, -1], 0)[1].y, 100); // negatives clamp to the baseline
  });

  test('groupByStatus splits systems 4 Offline / 5 Online and builds 1 fail / 3 successful', () => {
    const sys = metrics.groupByStatus(SAMPLE.itSystems.systems, 'Online', 'Offline');
    assert.deepEqual(sys.bad.map((s) => s.name), ['Database 1 Dev', 'Database EU West Live', 'Morson Web App Dev', 'Morson API Dev']);
    assert.equal(sys.good.length, 5);
    assert.equal(sys.unknown.length, 0);
    const builds = metrics.groupByStatus(SAMPLE.itSystems.builds, 'Successful build', 'Build fail');
    assert.deepEqual(builds.bad.map((b) => b.name), ['Morson HR website']);
    assert.equal(builds.good.length, 3);
    const odd = metrics.groupByStatus([{ name: 'X', status: 'Unknown' }, null], 'Online', 'Offline');
    assert.equal(odd.unknown.length, 1);
  });

  test('monthText returns the month\'s message, treating blank / "None" as nothing', () => {
    const list = [{ month: 1, bulletin: 'Stay Safe in the Snow!' }, { month: 2, bulletin: 'None' }, { month: 3, bulletin: '' }];
    assert.equal(metrics.monthText(list, 'bulletin', 1), 'Stay Safe in the Snow!');
    assert.equal(metrics.monthText(list, 'bulletin', 2), '');
    assert.equal(metrics.monthText(list, 'bulletin', 3), '');
    assert.equal(metrics.monthText(list, 'bulletin', 9), '');
    assert.equal(metrics.monthText(SAMPLE.hr.monthly, 'bulletin', 1), "Don't forget to book your required Annual leave by end of Quarter One.");
  });

  test('monthList returns per-month names from arrays or comma-separated text', () => {
    assert.deepEqual(metrics.monthList(SAMPLE.commercial.monthly, 'bestProjects', 12), ['Project MD443 Drone Navigation Software Update']);
    assert.deepEqual(metrics.monthList([{ month: 4, p: 'Project 1, Project 5' }], 'p', 4), ['Project 1', 'Project 5']);
    assert.deepEqual(metrics.monthList([{ month: 4, p: 'None' }], 'p', 4), []);
    assert.deepEqual(metrics.monthList([], 'p', 4), []);
  });

  test('projectAppearances tallies the 2023 best performers by project code', () => {
    const tally = metrics.projectAppearances(SAMPLE.commercial.monthly, 'bestProjects', 12);
    assert.deepEqual(tally.map((t) => [t.code, t.count]), [['NR243', 3], ['SL284', 3], ['ST163', 3], ['MD114', 2], ['MD443', 1]]);
    assert.deepEqual(tally[0].months, [1, 6, 9]);
    assert.equal(tally[0].name, 'Project NR243 Rail Track Maintenance 3D Scanner');
  });

  test('projectAppearances only counts up to the selected month', () => {
    const tally = metrics.projectAppearances(SAMPLE.commercial.monthly, 'bestProjects', 3);
    assert.deepEqual(tally.map((t) => t.code), ['NR243', 'SL284', 'ST163']);
    assert.deepEqual(metrics.projectAppearances([], 'bestProjects', 12), []);
  });

  test('series always returns 12 values Jan..Dec', () => {
    assert.deepEqual(metrics.series(monthly, 'bids'), [10, 5, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('cumulative view resolves to currentMonth, month view to itself', () => {
    assert.equal(metrics.resolveMonth(null, 12), 12);
    assert.equal(metrics.resolveMonth(3, 12), 3);
    assert.equal(metrics.resolveMonth(99, 12), 12);
  });

  test('period label matches header format', () => {
    assert.equal(metrics.periodLabel(null, 12, 2023), 'December 2023 · YTD');
    assert.equal(metrics.periodLabel(3, 12, 2023), 'March 2023 · Monthly');
  });

  test('M key cycles Cumulative -> Jan..Dec -> Cumulative', () => {
    let v = null;
    const seen = [];
    for (let i = 0; i < 13; i++) { v = metrics.nextViewMonth(v); seen.push(v); }
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, null]);
  });

  test('currency formatting is compact for TV', () => {
    assert.equal(metrics.formatCurrency(5420000), '£5.42m');
    assert.equal(metrics.formatCurrency(850000), '£850k');
    assert.equal(metrics.formatCurrency(999), '£999');
  });
});

// ---------------------------------------------------------------- news

const fakeFetch = (html, { ok = true, status = 200 } = {}) => async () => ({ ok, status, text: async () => html });

describe('news parsing & fallback', () => {
  const HTML = `
    <html><head><script>var h1 = "<h1>not a headline from script</h1>";</script></head><body>
      <nav><a href="/home">Home</a><a href="/about">About the very long navigation link here</a></nav>
      <h2><a href="/story/1">Engineers complete major rail upgrade ahead of schedule</a></h2>
      <h3>New apprenticeship programme opens for 2024 applicants</h3>
      <a href="https://example.org/story/3">Energy sector hiring reaches a five year high &amp; rising</a>
      <a href="/x">Read more</a>
    </body></html>`;

  test('parseHeadlines extracts headings and headline links, skipping nav/script/noise', () => {
    const items = parseHeadlines(HTML, 'https://news.example.com/');
    assert.deepEqual(items.map((i) => i.title), [
      'Engineers complete major rail upgrade ahead of schedule',
      'New apprenticeship programme opens for 2024 applicants',
      'Energy sector hiring reaches a five year high & rising'
    ]);
    assert.equal(items[0].url, 'https://news.example.com/story/1');
    assert.equal(items[1].url, null);
  });

  test('parseHeadlines de-duplicates and handles empty input', () => {
    assert.deepEqual(parseHeadlines(''), []);
    assert.deepEqual(parseHeadlines(null), []);
    const dup = '<h2>Same headline appears in two places</h2><a href="/a">Same headline appears in two places</a>';
    assert.equal(parseHeadlines(dup).length, 1);
  });

  const RSS = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
      <title><![CDATA[BBC News - Business]]></title>
      <link>https://www.bbc.co.uk/news/business</link>
      <image><title>BBC News - Business</title><url>https://x/img.gif</url></image>
      <item><title><![CDATA[Interest rates held as inflation eases]]></title>
        <description><![CDATA[Short summary]]></description>
        <link>https://www.bbc.co.uk/news/articles/one</link></item>
      <item><title>Retail sales rise &amp; beat forecasts</title><link>https://www.bbc.co.uk/news/articles/two</link></item>
      <item><title><![CDATA[Engineering firms report record order books]]></title><link>https://www.bbc.co.uk/news/articles/three</link></item>
      <item><title><![CDATA[Interest rates held as inflation eases]]></title><link>https://www.bbc.co.uk/news/articles/dup</link></item>
    </channel></rss>`;

  test('default news source is the BBC Business RSS feed', () => {
    assert.equal(DEFAULT_NEWS_URL, 'https://feeds.bbci.co.uk/news/business/rss.xml');
  });

  test('parseFeed reads RSS <item> titles and links (CDATA, entities), ignoring the channel title', () => {
    assert.equal(isFeed(RSS), true);
    assert.equal(isFeed('<html><body><h1>Hi</h1></body></html>'), false);
    const items = parseFeed(RSS);
    assert.deepEqual(items, [
      { title: 'Interest rates held as inflation eases', url: 'https://www.bbc.co.uk/news/articles/one' },
      { title: 'Retail sales rise & beat forecasts', url: 'https://www.bbc.co.uk/news/articles/two' },
      { title: 'Engineering firms report record order books', url: 'https://www.bbc.co.uk/news/articles/three' }
    ]);
    assert.deepEqual(parseFeed(''), []);
  });

  test('parseFeed reads Atom <entry> elements with <link href>', () => {
    const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Feed title</title>' +
      '<entry><title type="html">Atom headline one</title><link rel="self" href="https://x/self"/><link href="https://x/one"/></entry></feed>';
    assert.deepEqual(parseFeed(atom), [{ title: 'Atom headline one', url: 'https://x/one' }]);
  });

  test('getNews uses the RSS parser for feeds and keeps HTML parsing for pages', async () => {
    const r = await getNews({ fallbackFile: FALLBACK_FILE, fetchImpl: fakeFetch(RSS) });
    assert.equal(r.source, 'live');
    assert.equal(r.sourceUrl, DEFAULT_NEWS_URL);
    assert.equal(r.items[0].title, 'Interest rates held as inflation eases');
    assert.ok(r.items.every((i) => i.title !== 'BBC News - Business'));
  });

  test('getNews returns live headlines when the source parses', async () => {
    const r = await getNews({ url: 'https://news.example.com/', fallbackFile: FALLBACK_FILE, fetchImpl: fakeFetch(HTML) });
    assert.equal(r.source, 'live');
    assert.equal(r.items.length, 3);
  });

  test('getNews falls back when the source is offline', async () => {
    const offline = async () => { throw new Error('ECONNREFUSED'); };
    const r = await getNews({ fallbackFile: FALLBACK_FILE, fetchImpl: offline });
    assert.equal(r.source, 'fallback');
    assert.match(r.reason, /ECONNREFUSED/);
    assert.ok(r.items.length > 0);
    assert.ok(r.items.every((i) => typeof i.title === 'string' && i.title.length));
  });

  test('getNews falls back on HTTP errors', async () => {
    const r = await getNews({ fallbackFile: FALLBACK_FILE, fetchImpl: fakeFetch('', { ok: false, status: 503 }) });
    assert.equal(r.source, 'fallback');
    assert.match(r.reason, /503/);
  });

  test('getNews falls back when there are too few parseable headlines', async () => {
    const r = await getNews({ fallbackFile: FALLBACK_FILE, fetchImpl: fakeFetch('<p>No headlines here</p>') });
    assert.equal(r.source, 'fallback');
    assert.match(r.reason, /parseable/);
  });

  test('getNews never rejects, even with a missing fallback file', async () => {
    const r = await getNews({ fallbackFile: path.join(os.tmpdir(), 'does-not-exist.json'), fetchImpl: null });
    assert.equal(r.source, 'fallback');
    assert.deepEqual(r.items, []);
  });
});

// ---------------------------------------------------------------- auth

describe('password hashing & session tokens', () => {
  test('scrypt hashes use a random 16-byte salt and verify only the right password', () => {
    const a = auth.hashPassword('Correct Horse 1');
    const b = auth.hashPassword('Correct Horse 1');
    assert.match(a, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.notEqual(a, b); // different salts
    assert.equal(auth.verifyPassword('Correct Horse 1', a), true);
    assert.equal(auth.verifyPassword('correct horse 1', a), false);
    assert.equal(auth.verifyPassword('anything', 'not-a-hash'), false);
    assert.equal(auth.verifyPassword('anything', ''), false);
  });

  test('session tokens are HMAC-signed, tamper-proof and expire', () => {
    const t = auth.createSessionToken(7, 'secret-a');
    assert.equal(auth.readSessionToken(t, 'secret-a'), 7);
    assert.equal(auth.readSessionToken(t, 'secret-b'), null);
    const [payload, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ uid: 1, exp: Date.now() + 1e6 })).toString('base64url');
    assert.equal(auth.readSessionToken(`${forged}.${sig}`, 'secret-a'), null);
    assert.equal(auth.readSessionToken(`${payload}.`, 'secret-a'), null);
    assert.equal(auth.readSessionToken(auth.createSessionToken(7, 'secret-a', -1000), 'secret-a'), null);
    assert.equal(auth.readSessionToken(undefined, 'secret-a'), null);
  });

  test('role hierarchy: employee < admin < ceo', () => {
    assert.equal(auth.hasRole({ role: 'ceo' }, 'admin'), true);
    assert.equal(auth.hasRole({ role: 'admin' }, 'admin'), true);
    assert.equal(auth.hasRole({ role: 'employee' }, 'admin'), false);
    assert.equal(auth.hasRole({ role: 'admin' }, 'ceo'), false);
    assert.equal(auth.hasRole(null, 'employee'), false);
  });
});

// ---------------------------------------------------------------- HTTP API

describe('HTTP API', () => {
  let server;
  let base;
  let tmpDir;
  let dataFile;
  let dbFile;
  let app;
  const cookies = {};

  const json = (method, body, cookie) => ({
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });

  async function login(username, password) {
    const res = await fetch(`${base}/api/auth/login`, json('POST', { username, password }));
    const setCookie = res.headers.getSetCookie()[0] || '';
    return { res, body: await res.json(), setCookie, cookie: setCookie.split(';')[0] };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
    dataFile = path.join(tmpDir, 'dashboard.json');
    dbFile = path.join(tmpDir, 'morson-test.db');
    fs.writeFileSync(dataFile, JSON.stringify(SAMPLE));
    app = createApp({
      dataFile,
      dbFile,
      authSecret: 'test-secret',
      newsFallbackFile: FALLBACK_FILE,
      fetchImpl: async () => { throw new Error('offline in tests'); }
    });
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    for (const [u, p] of [['employee', 'Employee#2026'], ['admin', 'Admin#2026'], ['ceo', 'Ceo#2026']]) {
      cookies[u] = (await login(u, p)).cookie;
    }
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    app.locals.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('SQLite database is created with seeded dashboard and 3 demo users', () => {
    assert.ok(fs.existsSync(dbFile));
    const users = app.locals.db.listUsers();
    assert.deepEqual(users.map((u) => [u.username, u.role]), [['employee', 'employee'], ['admin', 'admin'], ['ceo', 'ceo']]);
    const row = app.locals.db.raw.prepare('SELECT password_hash FROM users WHERE username = ?').get('admin');
    assert.match(row.password_hash, /^scrypt\$/);
    assert.doesNotMatch(row.password_hash, /Admin#2026/);
    assert.equal(app.locals.db.getDashboard().meta.year, 2026);
  });

  test('login sets a signed HttpOnly SameSite=Lax cookie; bad credentials get 401', async () => {
    const ok = await login('admin', 'Admin#2026');
    assert.equal(ok.res.status, 200);
    assert.deepEqual(ok.body.user, { id: 2, username: 'admin', role: 'admin' });
    assert.match(ok.setCookie, /^mp_session=[\w-]+\.[\w-]+;/);
    assert.match(ok.setCookie, /HttpOnly/);
    assert.match(ok.setCookie, /SameSite=Lax/);
    assert.equal((await login('admin', 'wrong-password')).res.status, 401);
    assert.equal((await login('nobody', 'Admin#2026')).res.status, 401);
    assert.equal((await fetch(`${base}/api/auth/login`, json('POST', {}))).status, 400);
  });

  test('repeated failed logins are throttled with 429', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await login('throttle-me', 'wrong-password');
    assert.equal(last.res.status, 429);
  });

  test('GET /api/auth/me: 401 when signed out, the user when signed in; logout clears the cookie', async () => {
    assert.equal((await fetch(`${base}/api/auth/me`)).status, 401);
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: 'mp_session=forged.token' } })).status, 401);
    const me = await (await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookies.ceo } })).json();
    assert.deepEqual(me.user, { id: 3, username: 'ceo', role: 'ceo' });
    const out = await fetch(`${base}/api/auth/logout`, json('POST', undefined, cookies.ceo));
    assert.equal(out.status, 200);
    assert.match(out.headers.getSetCookie()[0], /^mp_session=;.*Max-Age=0/);
  });

  test('GET /api/dashboard returns normalised data', async () => {
    const res = await fetch(`${base}/api/dashboard`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.meta.year, 2026);
    assert.equal(body.itSystems.systems.length, 9);
  });

  test('GET /api/dashboard returns the December (month 12) bulletins, benefits, payroll and best project', async () => {
    const body = await (await fetch(`${base}/api/dashboard`)).json();
    const dec = (list) => list.find((r) => r.month === 12);

    assert.equal(body.meta.currentMonth, 12); // the cumulative YTD view anchors on December too
    assert.equal(dec(body.healthSafety.monthly).bulletin,
      'Please contact your Department Representative for any required courses in First Aid and Fire Marshalling. Also please familiarise yourself with Emergency Exit and Assembly points for Emergencies.');
    assert.equal(dec(body.hr.monthly).bulletin,
      "Don't forget to book your required Annual leave by end of Quarter Four - only 5 days can be carried over into 2027.");
    assert.equal(dec(body.hr.monthly).benefits,
      'Please check payslips for Christmas Bonus Details, Total Annual Leave remaining and Pension contributions.');
    assert.equal(dec(body.commercial.monthly).payrollBulletin,
      "December's Salary will be on the earlier date of 22nd December. Please submit all Expense Claims and Timesheets (including Overtime) by the deadline of 15th December 2026.");
    assert.deepEqual(dec(body.commercial.monthly).bestProjects, ['Project MD443 Drone Navigation Software Update']);
  });

  test('GET /api/dashboard returns non-empty per-month text for all 12 months', async () => {
    const body = await (await fetch(`${base}/api/dashboard`)).json();
    for (let m = 1; m <= 12; m++) {
      const pick = (list) => list.find((r) => r.month === m);
      assert.ok(pick(body.healthSafety.monthly).bulletin, `H&S bulletin month ${m}`);
      assert.ok(pick(body.hr.monthly).bulletin, `HR bulletin month ${m}`);
      assert.ok(pick(body.hr.monthly).benefits, `benefits month ${m}`);
      assert.ok(pick(body.commercial.monthly).payrollBulletin, `payroll bulletin month ${m}`);
      assert.ok(pick(body.commercial.monthly).bestProjects.length > 0, `best project month ${m}`);
    }
  });

  test('GET /api/dashboard keeps serving the database copy when the JSON file is corrupt', async () => {
    const original = fs.readFileSync(dataFile, 'utf8');
    fs.writeFileSync(dataFile, '{ not json');
    try {
      const body = await (await fetch(`${base}/api/dashboard`)).json();
      assert.equal(body.businessDevelopment.monthly.length, 12);
      assert.equal(body.meta.year, 2026);
      assert.equal(body.itSystems.systems.length, 9);
    } finally {
      fs.writeFileSync(dataFile, original);
    }
  });

  test('GET /api/dashboard serves safe defaults when the stored row is corrupt', async () => {
    const st = app.locals.db.raw;
    const saved = st.prepare('SELECT data FROM dashboard_state WHERE id = 1').get().data;
    st.prepare('UPDATE dashboard_state SET data = ? WHERE id = 1').run('{ not json');
    try {
      const body = await (await fetch(`${base}/api/dashboard`)).json();
      assert.equal(body.businessDevelopment.monthly.length, 12);
    } finally {
      st.prepare('UPDATE dashboard_state SET data = ? WHERE id = 1').run(saved);
    }
  });

  test('hand edits to data/dashboard.json are imported into SQLite', async () => {
    const edited = clone(SAMPLE);
    edited.meta.rotationSeconds = 45;
    fs.writeFileSync(dataFile, JSON.stringify(edited));
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(dataFile, future, future);
    const body = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(body.meta.rotationSeconds, 45);
    assert.ok(app.locals.db.listAudit().some((e) => e.action === 'dashboard.import'));
  });

  test('PUT /api/dashboard: 401 signed out, 403 for employee (nothing written)', async () => {
    const before = fs.readFileSync(dataFile, 'utf8');
    assert.equal((await fetch(`${base}/api/dashboard`, json('PUT', SAMPLE))).status, 401);
    const res = await fetch(`${base}/api/dashboard`, json('PUT', SAMPLE, cookies.employee));
    assert.equal(res.status, 403);
    assert.equal(fs.readFileSync(dataFile, 'utf8'), before);
  });

  test('cross-origin writes are refused even with a valid session', async () => {
    const opts = json('PUT', SAMPLE, cookies.admin);
    opts.headers.Origin = 'https://evil.example';
    assert.equal((await fetch(`${base}/api/dashboard`, opts)).status, 403);
  });

  test('PUT /api/dashboard rejects invalid data and leaves the file untouched', async () => {
    const before = fs.readFileSync(dataFile, 'utf8');
    const bad = clone(SAMPLE);
    bad.meta.currentMonth = 42;
    const res = await fetch(`${base}/api/dashboard`, json('PUT', bad, cookies.admin));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.ok(body.errors.length > 0);
    assert.equal(fs.readFileSync(dataFile, 'utf8'), before);
  });

  test('PUT /api/dashboard rejects malformed JSON with 400', async () => {
    const res = await fetch(`${base}/api/dashboard`, json('PUT', '{ nope', cookies.admin));
    assert.equal(res.status, 400);
  });

  test('PUT /api/dashboard as admin saves to SQLite and data/dashboard.json, and is audited', async () => {
    const good = clone(SAMPLE);
    good.healthSafety.bulletin.body = 'Updated from the test suite';
    const res = await fetch(`${base}/api/dashboard`, json('PUT', good, cookies.admin));
    assert.equal(res.status, 200);
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(saved.healthSafety.bulletin.body, 'Updated from the test suite');
    assert.ok(saved.meta.lastUpdated);
    const row = app.locals.db.raw.prepare('SELECT data FROM dashboard_state WHERE id = 1').get();
    assert.equal(JSON.parse(row.data).healthSafety.bulletin.body, 'Updated from the test suite');
    const body = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(body.healthSafety.bulletin.body, 'Updated from the test suite');
    const entry = app.locals.db.listAudit().find((e) => e.action === 'dashboard.save');
    assert.equal(entry.username, 'admin');
    assert.equal(entry.role, 'admin');
  });

  test('saved data persists in SQLite across app restarts (even without the JSON file)', async () => {
    const again = createApp({ dataFile: path.join(tmpDir, 'missing.json'), dbFile, authSecret: 'test-secret', fetchImpl: async () => { throw new Error('offline'); } });
    try {
      assert.equal(again.locals.db.getDashboard().healthSafety.bulletin.body, 'Updated from the test suite');
      assert.equal(again.locals.db.listUsers().length, 3); // demo users are not re-seeded
    } finally {
      again.locals.db.close();
    }
  });

  test('audit log and user list: 401 signed out, 403 for admin and employee, 200 for ceo', async () => {
    for (const url of ['/api/audit', '/api/users']) {
      assert.equal((await fetch(base + url)).status, 401, url);
      assert.equal((await fetch(base + url, { headers: { Cookie: cookies.employee } })).status, 403, url);
      assert.equal((await fetch(base + url, { headers: { Cookie: cookies.admin } })).status, 403, url);
      assert.equal((await fetch(base + url, { headers: { Cookie: cookies.ceo } })).status, 200, url);
    }
    const users = await (await fetch(`${base}/api/users`, { headers: { Cookie: cookies.ceo } })).json();
    assert.ok(users.users.every((u) => !('password_hash' in u)));
    const auditLog = await (await fetch(`${base}/api/audit`, { headers: { Cookie: cookies.ceo } })).json();
    assert.ok(auditLog.entries.some((e) => e.action === 'dashboard.save'));
  });

  test('ceo can create users and change roles (audited); admins cannot; no self-demotion', async () => {
    const created = await fetch(`${base}/api/users`, json('POST', { username: 'new.starter', password: 'Welcome#2026', role: 'employee' }, cookies.ceo));
    assert.equal(created.status, 201);
    const { user } = await created.json();
    assert.equal(user.role, 'employee');
    assert.equal((await fetch(`${base}/api/users`, json('POST', { username: 'new.starter', password: 'Welcome#2026', role: 'employee' }, cookies.ceo))).status, 409);
    assert.equal((await fetch(`${base}/api/users`, json('POST', { username: 'x', password: 'short', role: 'boss' }, cookies.ceo))).status, 400);
    assert.equal((await fetch(`${base}/api/users`, json('POST', { username: 'sneaky', password: 'Welcome#2026', role: 'ceo' }, cookies.admin))).status, 403);

    const promoted = await fetch(`${base}/api/users/${user.id}`, json('PATCH', { role: 'admin' }, cookies.ceo));
    assert.equal(promoted.status, 200);
    assert.equal((await promoted.json()).user.role, 'admin');
    assert.equal((await fetch(`${base}/api/users/${user.id}`, json('PATCH', { role: 'ceo' }, cookies.admin))).status, 403);
    assert.equal((await fetch(`${base}/api/users/3`, json('PATCH', { role: 'employee' }, cookies.ceo))).status, 400);
    assert.equal((await fetch(`${base}/api/users/999`, json('PATCH', { role: 'admin' }, cookies.ceo))).status, 404);

    // The promoted user can now sign in and save.
    const { cookie } = await login('new.starter', 'Welcome#2026');
    assert.equal((await fetch(`${base}/api/dashboard`, json('PUT', SAMPLE, cookie))).status, 200);
    const actions = app.locals.db.listAudit().map((e) => e.action);
    assert.ok(actions.includes('user.create'));
    assert.ok(actions.includes('user.role'));
  });

  test('a role change takes effect on the next request of an existing session', async () => {
    const { cookie } = await login('new.starter', 'Welcome#2026');
    await fetch(`${base}/api/users/4`, json('PATCH', { role: 'employee' }, cookies.ceo));
    assert.equal((await fetch(`${base}/api/dashboard`, json('PUT', SAMPLE, cookie))).status, 403);
  });

  test('GET /api/news falls back when the live source is unreachable', async () => {
    const body = await (await fetch(`${base}/api/news`)).json();
    assert.equal(body.source, 'fallback');
    assert.ok(body.items.length > 0);
  });

  test('static TV page, admin page and logo placeholders are served', async () => {
    for (const p of ['/', '/admin', '/assets/morson-praxis-white.svg', '/assets/morson-praxis-logo.svg', '/assets/morson-group-logo.svg', '/assets/morson-group-white.svg', '/assets/morson-roundel.svg', '/metrics.js']) {
      const res = await fetch(base + p);
      assert.equal(res.status, 200, p);
    }
  });

  test('TV and admin pages use the roundel favicon and show the Morson logos, never filtered or shadowed', async () => {
    const tv = await (await fetch(base + '/')).text();
    const admin = await (await fetch(base + '/admin')).text();
    for (const html of [tv, admin]) assert.match(html, /<link rel="icon" href="\/assets\/morson-roundel\.svg" type="image\/svg\+xml">/);
    assert.match(tv, /src="\/assets\/morson-praxis-white\.svg"/);
    assert.match(tv, /src="\/assets\/morson-group-white\.svg"/);
    assert.match(admin, /src="\/assets\/morson-praxis-white\.svg"/);
    assert.match(admin, /src="\/assets\/morson-group-logo\.svg"/);
    const css = (await (await fetch(base + '/styles.css')).text()).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /\bfilter\s*:|shadow\s*:/);
  });

  test('legal notice is on the TV and admin pages; no demo passwords are shipped in public files', async () => {
    for (const p of ['/', '/admin']) {
      assert.match((await (await fetch(base + p)).text()).replace(/<[^>]+>/g, ''), /© 2026 Morson Group\. Morson Praxis™ — All rights reserved\./, p);
    }
    for (const f of fs.readdirSync(path.join(ROOT, 'public')).filter((n) => /\.(js|html)$/.test(n))) {
      assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'), /#2026/, f);
    }
  });
});
