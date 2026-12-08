'use strict';

/**
 * Password hashing (scrypt, built into Node - no native addon) and signed session cookies.
 *
 * Roles form a hierarchy: employee < admin < ceo.
 *   employee  read-only admin view
 *   admin     edit + save dashboard data
 *   ceo       admin rights + audit log + user management
 */

const crypto = require('node:crypto');

const ROLES = ['employee', 'admin', 'ceo'];
const RANK = { employee: 1, admin: 2, ceo: 3 };

const COOKIE_NAME = 'mp_session';
const SESSION_MS = 8 * 60 * 60 * 1000; // one working day

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// ---------------------------------------------------------------- passwords

/** "scrypt$<salt hex>$<hash hex>" with a random 16-byte salt per user. */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (!salt.length || expected.length !== SCRYPT.keylen) return false;
  const actual = crypto.scryptSync(String(password), salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return crypto.timingSafeEqual(actual, expected);
}

// Compared against when a username does not exist, so a miss takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ---------------------------------------------------------------- roles

const isRole = (r) => ROLES.includes(r);
const hasRole = (user, min) => Boolean(user && RANK[user.role] >= RANK[min]);

// ---------------------------------------------------------------- session cookies

function sign(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Token = base64url(JSON { uid, exp }) + "." + HMAC-SHA256 signature. */
function createSessionToken(userId, secret, ttlMs = SESSION_MS) {
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp: Date.now() + ttlMs })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

/** Returns the user id from a valid, unexpired token, otherwise null. */
function readSessionToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(sig || '');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const { uid, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isInteger(uid) && typeof exp === 'number' && exp > Date.now() ? uid : null;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[key] = part.slice(i + 1).trim();
    }
  }
  return out;
}

function sessionCookie(token, { secure = false, maxAgeMs = SESSION_MS } = {}) {
  return [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    secure ? 'Secure' : ''
  ].filter(Boolean).join('; ');
}

function clearedCookie({ secure = false } = {}) {
  return sessionCookie('', { secure, maxAgeMs: 0 });
}

// ---------------------------------------------------------------- login throttle

/** Simple in-memory limiter: too many failed logins for one IP + username -> 429 for a while. */
function createLoginLimiter({ max = 5, windowMs = 15 * 60 * 1000 } = {}) {
  const fails = new Map();
  const key = (ip, username) => `${ip}|${String(username || '').toLowerCase()}`;
  return {
    blocked(ip, username) {
      const f = fails.get(key(ip, username));
      if (f && Date.now() - f.first > windowMs) fails.delete(key(ip, username));
      return Boolean(f && f.count >= max && Date.now() - f.first <= windowMs);
    },
    fail(ip, username) {
      const k = key(ip, username);
      const f = fails.get(k);
      if (!f || Date.now() - f.first > windowMs) fails.set(k, { count: 1, first: Date.now() });
      else f.count++;
    },
    reset(ip, username) {
      fails.delete(key(ip, username));
    }
  };
}

module.exports = {
  ROLES,
  RANK,
  COOKIE_NAME,
  SESSION_MS,
  DUMMY_HASH,
  hashPassword,
  verifyPassword,
  isRole,
  hasRole,
  createSessionToken,
  readSessionToken,
  parseCookies,
  sessionCookie,
  clearedCookie,
  createLoginLimiter
};
