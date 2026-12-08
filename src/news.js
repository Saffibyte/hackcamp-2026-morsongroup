'use strict';

const fs = require('node:fs/promises');

const DEFAULT_NEWS_URL = 'https://feeds.bbci.co.uk/news/business/rss.xml';
const MIN_HEADLINES = 3;
const MAX_HEADLINES = 15;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, name) => (name.toLowerCase() in ENTITIES ? ENTITIES[name.toLowerCase()] : m));
}

function cleanText(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function resolveUrl(href, baseUrl) {
  if (!href) return null;
  try {
    const u = new URL(decodeEntities(href), baseUrl);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// Navigation / boilerplate link text that should never be treated as a headline.
const NOISE = /^(home|menu|search|skip to|sign in|log in|login|contact|privacy|cookies?|terms|accessibility|next|previous|more|read more|back to top)\b/i;

function isHeadlineText(text) {
  const words = text.split(' ').length;
  return text.length >= 15 && text.length <= 200 && words >= 3 && !NOISE.test(text);
}

/**
 * Extract headline items ({ title, url }) from an HTML page.
 * Looks at <h1>-<h4> headings (with an optional nested/adjacent link) and
 * at <a> elements whose text looks like a headline. De-duplicates by title.
 */
function parseHeadlines(html, baseUrl = DEFAULT_NEWS_URL) {
  if (typeof html !== 'string' || html.length === 0) return [];
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ');

  const items = [];
  const seen = new Set();
  const add = (title, url) => {
    const key = title.toLowerCase();
    if (!isHeadlineText(title) || seen.has(key)) return;
    seen.add(key);
    items.push({ title, url: url || null });
  };

  const headingRe = /<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = headingRe.exec(body)) && items.length < MAX_HEADLINES) {
    const inner = m[2];
    const link = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(inner);
    add(cleanText(inner), link ? resolveUrl(link[1], baseUrl) : null);
  }

  const linkRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = linkRe.exec(body)) && items.length < MAX_HEADLINES) {
    add(cleanText(m[2]), resolveUrl(m[1], baseUrl));
  }

  return items;
}

/** Text of the first <tag>…</tag> in a snippet, unwrapping <![CDATA[…]]> and decoding entities. */
function tagText(xml, tag) {
  const m = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(xml);
  if (!m) return '';
  const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return cleanText(raw);
}

/** True when the response body is an RSS or Atom feed rather than an HTML page. */
function isFeed(text) {
  return typeof text === 'string' && /<(rss|feed|rdf:RDF)\b/i.test(text.slice(0, 2000));
}

/**
 * Extract { title, url } items from an RSS 2.0 (<item>) or Atom (<entry>) feed.
 * Only item/entry titles are used, so the channel's own <title> is never a headline.
 */
function parseFeed(xml, baseUrl = DEFAULT_NEWS_URL) {
  if (typeof xml !== 'string' || xml.length === 0) return [];
  const items = [];
  const seen = new Set();
  const blockRe = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRe.exec(xml)) && items.length < MAX_HEADLINES) {
    const block = m[2];
    const title = tagText(block, 'title');
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    // RSS: <link>url</link>. Atom: <link href="url"/> (prefer rel="alternate" / no rel).
    let href = tagText(block, 'link');
    if (!href) {
      const atom = /<link\b(?![^>]*rel\s*=\s*["'](?!alternate)[^"']*["'])[^>]*href\s*=\s*["']([^"']+)["']/i.exec(block);
      href = atom ? atom[1] : '';
    }
    items.push({ title, url: resolveUrl(href, baseUrl) });
  }
  return items;
}

async function readFallback(fallbackFile) {
  try {
    const parsed = JSON.parse(await fs.readFile(fallbackFile, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : parsed && parsed.items;
    return (Array.isArray(list) ? list : [])
      .filter((i) => i && typeof i.title === 'string' && i.title.trim())
      .map((i) => ({ title: i.title.trim(), url: typeof i.url === 'string' ? i.url : null }));
  } catch {
    return [];
  }
}

/**
 * Fetch live headlines, falling back to the local JSON file when the source is
 * offline, slow, returns a non-2xx status, or yields fewer than MIN_HEADLINES.
 * Always resolves (never rejects).
 */
async function getNews({
  url = DEFAULT_NEWS_URL,
  fallbackFile,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000
} = {}) {
  let reason = 'unknown';
  try {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'CommsDashboard/1.0', Accept: 'application/rss+xml,application/atom+xml,application/xml;q=0.9,text/html;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const items = isFeed(text) ? parseFeed(text, url) : parseHeadlines(text, url);
    if (items.length >= MIN_HEADLINES) {
      return { source: 'live', sourceUrl: url, fetchedAt: new Date().toISOString(), items };
    }
    reason = `only ${items.length} parseable headline(s)`;
  } catch (e) {
    reason = e && e.message ? e.message : String(e);
  }
  return {
    source: 'fallback',
    reason,
    fetchedAt: new Date().toISOString(),
    items: await readFallback(fallbackFile)
  };
}

module.exports = { getNews, parseHeadlines, parseFeed, isFeed, readFallback, DEFAULT_NEWS_URL, MIN_HEADLINES };
