'use strict';

/**
 * SQLite storage (Node's built-in node:sqlite - no native addon to compile).
 *
 * Tables:
 *   dashboard_state  one row (id = 1) holding the normalised dashboard JSON
 *   users            login accounts: scrypt password hash + role (employee | admin | ceo)
 *   audit_log        who saved the dashboard / changed a user, and when
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { normaliseDashboard } = require('./validation');
const { hashPassword, ROLES } = require('./auth');

// Demo accounts, created only when the users table is empty. Documented in README.md;
// change them (or set DEMO_PASSWORD) before using the dashboard anywhere real.
const DEMO_USERS = [
  { username: 'employee', password: 'Employee#2026', role: 'employee' },
  { username: 'admin', password: 'Admin#2026', role: 'admin' },
  { username: 'ceo', password: 'Ceo#2026', role: 'ceo' }
];

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS dashboard_state (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    data         TEXT    NOT NULL,
    source_mtime REAL    NOT NULL DEFAULT 0,
    updated_at   TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL CHECK (role IN (${ROLES.map((r) => `'${r}'`).join(', ')})),
    created_at    TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT    NOT NULL,
    role       TEXT    NOT NULL,
    action     TEXT    NOT NULL,
    summary    TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL
  );
`;

const now = () => new Date().toISOString();

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function fileMtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Open (and create if needed) the database.
 * `seedFile` is data/dashboard.json: it seeds an empty database, receives a copy of
 * every save, and is re-imported if someone edits it by hand after the last sync.
 */
function openDatabase({ dbFile, seedFile, demoPassword = process.env.DEMO_PASSWORD } = {}) {
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  const q = {
    getState: db.prepare('SELECT data, source_mtime FROM dashboard_state WHERE id = 1'),
    putState: db.prepare(`INSERT INTO dashboard_state (id, data, source_mtime, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET data = excluded.data, source_mtime = excluded.source_mtime, updated_at = excluded.updated_at`),
    countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
    insertUser: db.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)'),
    userById: db.prepare('SELECT id, username, role, created_at FROM users WHERE id = ?'),
    userByName: db.prepare('SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?'),
    listUsers: db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id'),
    setRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
    insertAudit: db.prepare('INSERT INTO audit_log (username, role, action, summary, created_at) VALUES (?, ?, ?, ?, ?)'),
    listAudit: db.prepare('SELECT id, username, role, action, summary, created_at FROM audit_log ORDER BY id DESC LIMIT ?')
  };

  const plain = (row) => (row ? { ...row } : null);

  function audit(user, action, summary = '') {
    q.insertAudit.run(user.username, user.role, action, summary, now());
  }

  // ---- first-run seeding ----
  if (!q.getState.get()) {
    const seed = seedFile ? readJsonFile(seedFile) : null;
    q.putState.run(JSON.stringify(normaliseDashboard(seed || {})), seedFile ? fileMtime(seedFile) : 0, now());
  }
  if (q.countUsers.get().n === 0) {
    for (const u of DEMO_USERS) {
      q.insertUser.run(u.username, hashPassword(demoPassword || u.password), u.role, now());
    }
  }

  return {
    raw: db,

    /** Normalised dashboard JSON. Picks up hand edits to the seed file made since the last sync. */
    getDashboard() {
      let row = q.getState.get();
      const mtime = seedFile ? fileMtime(seedFile) : 0;
      if (seedFile && mtime > row.source_mtime + 1) {
        const fromFile = readJsonFile(seedFile);
        if (fromFile) {
          q.putState.run(JSON.stringify(normaliseDashboard(fromFile)), mtime, now());
          audit({ username: 'system', role: 'system' }, 'dashboard.import', `Imported hand edits from ${path.basename(seedFile)}`);
          row = q.getState.get();
        }
      }
      let parsed = {};
      try {
        parsed = JSON.parse(row.data);
      } catch (e) {
        console.warn(`[db] dashboard_state is not valid JSON (${e.message}) - serving defaults`);
      }
      return normaliseDashboard(parsed);
    },

    /** Save clean (already validated + normalised) data to SQLite, then mirror it to the JSON file. */
    saveDashboard(clean, user, summary) {
      const json = JSON.stringify(clean, null, 2) + '\n';
      let mtime = 0;
      if (seedFile) {
        // Temp file + rename so a crash can never leave half-written JSON.
        const tmp = `${seedFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, json, 'utf8');
        fs.renameSync(tmp, seedFile);
        mtime = fileMtime(seedFile);
      }
      q.putState.run(json, mtime, now());
      audit(user, 'dashboard.save', summary);
    },

    findUserForLogin(username) {
      return plain(q.userByName.get(String(username || '')));
    },
    getUser(id) {
      return plain(q.userById.get(Number(id)));
    },
    listUsers() {
      return q.listUsers.all().map(plain);
    },
    createUser({ username, password, role }, actor) {
      const info = q.insertUser.run(username, hashPassword(password), role, now());
      const created = plain(q.userById.get(Number(info.lastInsertRowid)));
      audit(actor, 'user.create', `Created ${created.username} as ${role}`);
      return created;
    },
    setUserRole(id, role, actor) {
      const before = plain(q.userById.get(Number(id)));
      if (!before) return null;
      q.setRole.run(role, before.id);
      audit(actor, 'user.role', `${before.username}: ${before.role} -> ${role}`);
      return plain(q.userById.get(before.id));
    },
    listAudit(limit = 100) {
      return q.listAudit.all(Math.min(Math.max(1, Number(limit) || 100), 500)).map(plain);
    },
    audit,
    close() {
      if (db.isOpen) db.close();
    }
  };
}

module.exports = { openDatabase, DEMO_USERS };
