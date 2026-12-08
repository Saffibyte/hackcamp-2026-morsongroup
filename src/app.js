'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');

const { validateDashboard, normaliseDashboard } = require('./validation');
const { getNews, DEFAULT_NEWS_URL } = require('./news');
const { openDatabase } = require('./db');
const auth = require('./auth');

const ROOT = path.join(__dirname, '..');

/**
 * Build the Express app. Paths, the database file and fetch are injectable so tests
 * can run against a temporary SQLite file, data file and a mocked news source.
 * The open database is exposed as app.locals.db (call app.locals.db.close() when done).
 */
function createApp({
  dataFile = path.join(ROOT, 'data', 'dashboard.json'),
  dbFile = process.env.DB_FILE || path.join(ROOT, 'data', 'morson.db'),
  newsFallbackFile = path.join(ROOT, 'data', 'news-fallback.json'),
  publicDir = path.join(ROOT, 'public'),
  newsUrl = process.env.NEWS_URL || DEFAULT_NEWS_URL,
  newsCacheMs = 5 * 60 * 1000,
  fetchImpl = globalThis.fetch,
  authSecret = process.env.AUTH_SECRET,
  demoPassword = process.env.DEMO_PASSWORD
} = {}) {
  if (!authSecret) {
    // Runtime fallback: secure, but every restart signs everyone out. Set AUTH_SECRET in production.
    authSecret = crypto.randomBytes(32).toString('hex');
  }

  const db = openDatabase({ dbFile, seedFile: dataFile, demoPassword });
  const limiter = auth.createLoginLimiter();

  const app = express();
  app.locals.db = db;
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // ---- Session: attach req.user (fresh from the DB, so role changes apply immediately) ----
  app.use((req, _res, next) => {
    const uid = auth.readSessionToken(auth.parseCookies(req.headers.cookie)[auth.COOKIE_NAME], authSecret);
    req.user = uid ? db.getUser(uid) : null;
    next();
  });

  // ---- CSRF defence in depth (on top of SameSite=Lax): reject cross-origin writes ----
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* malformed -> rejected below */ }
      if (host !== req.headers.host) return res.status(403).json({ ok: false, errors: ['cross-origin request refused'] });
    }
    next();
  });

  const requireRole = (min) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ ok: false, errors: ['sign in required'] });
    if (!auth.hasRole(req.user, min)) return res.status(403).json({ ok: false, errors: [`${min} access required`] });
    next();
  };

  const publicUser = (u) => ({ id: u.id, username: u.username, role: u.role });
  const cookieOpts = (req) => ({ secure: req.secure });

  // ---- Auth ----
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      return res.status(400).json({ ok: false, errors: ['username and password are required'] });
    }
    const ip = req.ip || '';
    if (limiter.blocked(ip, username)) {
      return res.status(429).json({ ok: false, errors: ['too many failed attempts - try again in 15 minutes'] });
    }
    const user = db.findUserForLogin(username.trim());
    // Always run scrypt, even for unknown users, so timing does not reveal which usernames exist.
    const ok = auth.verifyPassword(password, user ? user.password_hash : auth.DUMMY_HASH) && Boolean(user);
    if (!ok) {
      limiter.fail(ip, username);
      return res.status(401).json({ ok: false, errors: ['incorrect username or password'] });
    }
    limiter.reset(ip, username);
    res.set('Set-Cookie', auth.sessionCookie(auth.createSessionToken(user.id, authSecret), cookieOpts(req)));
    res.json({ ok: true, user: publicUser(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.set('Set-Cookie', auth.clearedCookie(cookieOpts(req)));
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ ok: false, errors: ['not signed in'] });
    res.json({ ok: true, user: publicUser(req.user) });
  });

  // ---- Dashboard data (public read, admin+ write) ----
  app.get('/api/dashboard', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(db.getDashboard());
  });

  app.put('/api/dashboard', requireRole('admin'), (req, res) => {
    const { valid, errors } = validateDashboard(req.body);
    if (!valid) return res.status(400).json({ ok: false, errors });

    const clean = normaliseDashboard(req.body);
    clean.meta.lastUpdated = new Date().toISOString();
    try {
      db.saveDashboard(clean, req.user, `Saved dashboard (${clean.meta.year}, current month ${clean.meta.currentMonth})`);
    } catch (e) {
      return res.status(500).json({ ok: false, errors: [`write failed: ${e.message}`] });
    }
    res.json({ ok: true, data: clean });
  });

  // ---- CEO panel: audit log + user management ----
  app.get('/api/audit', requireRole('ceo'), (req, res) => {
    res.set('Cache-Control', 'no-store').json({ ok: true, entries: db.listAudit(req.query.limit) });
  });

  app.get('/api/users', requireRole('ceo'), (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ ok: true, users: db.listUsers() });
  });

  app.post('/api/users', requireRole('ceo'), (req, res) => {
    const { username, password, role } = req.body || {};
    const errors = [];
    if (typeof username !== 'string' || !/^[a-z0-9._-]{3,32}$/i.test(username)) errors.push('username: 3-32 letters, numbers, dots, dashes or underscores');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) errors.push('password: at least 8 characters');
    if (!auth.isRole(role)) errors.push(`role: must be one of ${auth.ROLES.join(', ')}`);
    if (errors.length) return res.status(400).json({ ok: false, errors });
    if (db.findUserForLogin(username)) return res.status(409).json({ ok: false, errors: [`username "${username}" is already taken`] });
    res.status(201).json({ ok: true, user: db.createUser({ username, password, role }, req.user) });
  });

  app.patch('/api/users/:id', requireRole('ceo'), (req, res) => {
    const id = Number(req.params.id);
    const { role } = req.body || {};
    if (!auth.isRole(role)) return res.status(400).json({ ok: false, errors: [`role: must be one of ${auth.ROLES.join(', ')}`] });
    const target = Number.isInteger(id) ? db.getUser(id) : null;
    if (!target) return res.status(404).json({ ok: false, errors: ['user not found'] });
    if (target.id === req.user.id && role !== req.user.role) {
      return res.status(400).json({ ok: false, errors: ['you cannot change your own role'] });
    }
    res.json({ ok: true, user: db.setUserRole(id, role, req.user) });
  });

  // ---- News proxy (server-side, avoids browser CORS) ----
  let newsCache = null;
  app.get('/api/news', async (_req, res) => {
    if (!newsCache || Date.now() - newsCache.at > newsCacheMs) {
      newsCache = { at: Date.now(), payload: await getNews({ url: newsUrl, fallbackFile: newsFallbackFile, fetchImpl }) };
    }
    res.set('Cache-Control', 'no-store').json(newsCache.payload);
  });

  // ---- Logo swap: drop an official .png beside the placeholder .svg and it is served at the same URL ----
  app.get('/assets/:name.svg', (req, res, next) => {
    const base = path.basename(req.params.name);
    const png = path.join(publicDir, 'assets', `${base}.png`);
    if (fs.existsSync(png)) return res.type('png').sendFile(png);
    next();
  });

  // The admin page gates itself (sign-in screen first); every write is enforced by the API above.
  app.get('/admin', (_req, res) => res.sendFile(path.join(publicDir, 'admin.html')));
  app.use(express.static(publicDir));

  app.use('/api', (_req, res) => res.status(404).json({ ok: false, errors: ['not found'] }));
  // Malformed JSON bodies -> 400 instead of an HTML stack trace.
  app.use((err, _req, res, _next) => {
    const status = err.type === 'entity.parse.failed' ? 400 : err.status || 500;
    res.status(status).json({ ok: false, errors: [status === 400 ? 'invalid JSON body' : 'server error'] });
  });

  return app;
}

module.exports = { createApp };
