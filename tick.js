#!/usr/bin/env node
'use strict';
/*
 * lms-autotick - tu dong tick "hoan thanh" cac item trong LMS VNU (lms.vnu.edu.vn)
 * Credit: HzzMonet | Donate: https://hzzmonet.io.vn/posts/donate
 * Thuan HTTP + token, khong mo trinh duyet.
 *
 * API goc: https://lms.vnu.edu.vn/dhqg.lms.api/api/v1
 *   GET  LmsClass/search (POST)              -> danh sach lop cua ban
 *   GET  LmsClass/FrUserJoinClassNew/{id}    -> classUserId + tien do hien tai
 *   GET  LmsClassContent/frGetByClassId/{id} -> cay noi dung (loc theo classId)
 *   POST LmsClassUserLearning                -> danh dau hoan thanh
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');

const DEFAULT_BASE = process.env.LMS_BASE || 'https://lms.vnu.edu.vn/dhqg.lms.api/api/v1';
const DEFAULT_AUTH = process.env.LMS_AUTH || 'https://lms.vnu.edu.vn/dhqg.authentication.api/connect/token';
const DEFAULT_CLIENT_ID = process.env.LMS_CLIENT_ID || 'web';
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

/* ------------------------------ helpers ------------------------------ */

function ts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
let QUIET = false;
function log(...a) { (QUIET ? console.error : console.log)(`[${ts()}]`, ...a); }
function die(msg, code = 1) { console.error(`[${ts()}] LOI: ${msg}`); process.exit(code); }

class TokenExpired extends Error {}
class ApiError extends Error {}

function jwtInfo(token) {
  const parts = String(token || '').split('.');
  if (parts.length < 2) return null;
  try {
    const b = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(b, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch (e) { return null; }
}

function sameGuid(a, b) {
  if (!a || !b) return false;
  return String(a).toLowerCase() === String(b).toLowerCase();
}

/* --------------------------- api transport --------------------------- */

function makeCtx(opts) {
  return {
    base: (opts.base || DEFAULT_BASE).replace(/\/+$/, ''),
    token: String(opts.token || '').trim(),
    verbose: !!opts.verbose,
    timeout: opts.timeout || 60000,
    stats: { calls: 0, errors: 0 },
  };
}

async function call(ctx, method, rel, body) {
  const url = `${ctx.base}/${String(rel).replace(/^\/+/, '')}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ctx.timeout);
  const headers = { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res, text = '';
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    clearTimeout(timer);
    ctx.stats.errors++;
    throw new ApiError(`khong goi duoc ${method} ${rel}: ${e.name === 'AbortError' ? 'het thoi gian cho' : e.message}`);
  }
  clearTimeout(timer);
  ctx.stats.calls++;
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* co the la rong */ }
  if (res.status === 401) throw new TokenExpired('token khong hop le hoac da het han (401)');
  if (res.status === 403) throw new ApiError(`khong co quyen (403) o ${rel}`);
  if (ctx.verbose) log(`   · ${method} ${rel.slice(0, 100)} -> ${res.status}`);
  return { status: res.status, json, text };
}

function apiMessage(r) {
  const j = r && r.json;
  if (!j) return (r && r.text || '').slice(0, 200) || 'khong ro loi';
  const ex = j.exception || {};
  const inner = ex.innerException || ex.InnerException || {};
  return [j.code, ex.Message || j.message || inner.Message].filter(Boolean).join(' | ').slice(0, 300);
}

/* ---------------------------- oauth auth ----------------------------- */

function resolveAuthUrl(opts = {}) {
  if (opts.auth) return String(opts.auth).replace(/\/+$/, '');
  if (opts.base) {
    try {
      const u = new URL(opts.base);
      return `${u.origin}/dhqg.authentication.api/connect/token`;
    } catch (e) { /* fallback */ }
  }
  return DEFAULT_AUTH;
}

async function oauthTokenRequest(authUrl, params, timeout = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res, text = '';
  try {
    res = await fetch(authUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(params).toString(),
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    clearTimeout(timer);
    throw new ApiError(`khong ket noi duoc auth server: ${e.name === 'AbortError' ? 'het thoi gian cho' : e.message}`);
  }
  clearTimeout(timer);
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* non-json */ }
  if (!res.ok || !json || !json.access_token) {
    const msg = (json && (json.error_description || json.error || json.message)) || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new ApiError(`dang nhap that bai: ${msg}`);
  }
  const info = jwtInfo(json.access_token);
  const expiresAt = (info && info.exp)
    ? info.exp * 1000
    : Date.now() + (Number(json.expires_in) || 3600) * 1000;
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    expiresAt,
    email: (info && info.email) || '',
  };
}

async function loginWithPassword(username, password, opts = {}) {
  if (!username || !password) throw new ApiError('thieu username hoac password');
  return oauthTokenRequest(resolveAuthUrl(opts), {
    grant_type: 'password',
    client_id: opts.clientId || DEFAULT_CLIENT_ID,
    username: String(username),
    password: String(password),
  }, opts.timeout || 30000);
}

async function refreshWithToken(refreshToken, opts = {}) {
  if (!refreshToken) throw new ApiError('thieu refresh_token');
  return oauthTokenRequest(resolveAuthUrl(opts), {
    grant_type: 'refresh_token',
    client_id: opts.clientId || DEFAULT_CLIENT_ID,
    refresh_token: String(refreshToken),
  }, opts.timeout || 30000);
}

/* --------------------------- accounts store -------------------------- */

function accountsFilePath(opts = {}) {
  return opts.accountsFile || process.env.LMS_ACCOUNTS_FILE || path.join(__dirname, 'accounts.json');
}

function loadAccounts(opts = {}) {
  const file = accountsFilePath(opts);
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    const list = Array.isArray(data.accounts) ? data.accounts : [];
    return { active: data.active || (list[0] && list[0].username) || '', accounts: list };
  } catch (e) {
    return { active: '', accounts: [] };
  }
}

function saveAccounts(store, opts = {}) {
  const file = accountsFilePath(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ active: store.active || '', accounts: store.accounts || [] }, null, 2), { mode: 0o600 });
}

function isTokenFresh(token, expiresAt) {
  if (!token) return false;
  const info = jwtInfo(token);
  const expMs = (info && info.exp) ? info.exp * 1000 : Number(expiresAt || 0);
  if (!expMs) return true;
  return expMs - Date.now() > 60000;
}

function sanitizeAccount(acc, activeUsername) {
  const info = acc.accessToken ? jwtInfo(acc.accessToken) : null;
  const expMs = (info && info.exp) ? info.exp * 1000 : Number(acc.expiresAt || 0);
  return {
    username: acc.username,
    label: acc.label || acc.username,
    active: acc.username === activeUsername,
    hasToken: !!acc.accessToken,
    tokenValid: isTokenFresh(acc.accessToken, acc.expiresAt),
    expiresAt: expMs || null,
    updatedAt: acc.updatedAt || null,
  };
}

async function addOrUpdateAccount({ username, password, label }, opts = {}) {
  const uname = String(username || '').trim();
  const pwd = String(password || '');
  if (!uname || !pwd) throw new ApiError('can nhap day du tai khoan va mat khau');
  const tok = await loginWithPassword(uname, pwd, opts);
  const store = loadAccounts(opts);
  const entry = {
    username: uname,
    password: pwd,
    label: (label && String(label).trim()) || uname,
    accessToken: tok.accessToken,
    refreshToken: tok.refreshToken,
    expiresAt: tok.expiresAt,
    updatedAt: new Date().toISOString(),
  };
  const idx = store.accounts.findIndex((a) => a.username === uname);
  if (idx >= 0) store.accounts[idx] = entry;
  else store.accounts.push(entry);
  store.active = uname;
  saveAccounts(store, opts);
  return sanitizeAccount(entry, store.active);
}

function setActiveAccount(username, opts = {}) {
  const store = loadAccounts(opts);
  const hit = store.accounts.find((a) => a.username === username);
  if (!hit) throw new ApiError(`khong tim thay tai khoan "${username}"`);
  store.active = hit.username;
  saveAccounts(store, opts);
  return sanitizeAccount(hit, store.active);
}

function removeAccount(username, opts = {}) {
  const store = loadAccounts(opts);
  const next = store.accounts.filter((a) => a.username !== username);
  if (next.length === store.accounts.length) throw new ApiError(`khong tim thay tai khoan "${username}"`);
  store.accounts = next;
  if (store.active === username) store.active = (next[0] && next[0].username) || '';
  saveAccounts(store, opts);
  return true;
}

async function refreshAccountEntry(acc, store, opts = {}) {
  let tok = null;
  if (acc.refreshToken) {
    try { tok = await refreshWithToken(acc.refreshToken, opts); } catch (e) { tok = null; }
  }
  if (!tok) {
    if (!acc.password) throw new TokenExpired(`tai khoan ${acc.username} het han token va khong co mat khau`);
    tok = await loginWithPassword(acc.username, acc.password, opts);
  }
  acc.accessToken = tok.accessToken;
  if (tok.refreshToken) acc.refreshToken = tok.refreshToken;
  acc.expiresAt = tok.expiresAt;
  acc.updatedAt = new Date().toISOString();
  saveAccounts(store, opts);
  return acc.accessToken;
}

async function resolveAuth(opts = {}, forceRefresh = false) {
  if (opts.username && opts.password) {
    const tok = await loginWithPassword(opts.username, opts.password, opts);
    return { token: tok.accessToken, account: null };
  }
  if (!opts.account && opts.tokenExplicit !== false && opts.token !== undefined) {
    if (opts.token) return { token: String(opts.token).trim(), account: null };
    if (!opts.accountsFile) return { token: '', account: null };
  }
  const store = loadAccounts(opts);
  const targetName = opts.account || store.active;
  const acc = targetName
    ? store.accounts.find((a) => a.username === targetName)
    : store.accounts[0];
  if (!acc) {
    if (opts.account) throw new ApiError(`khong tim thay tai khoan "${opts.account}"`);
    if (opts.token) return { token: String(opts.token).trim(), account: null };
    return { token: '', account: null };
  }
  if (!forceRefresh && isTokenFresh(acc.accessToken, acc.expiresAt)) {
    return { token: acc.accessToken, account: acc.username };
  }
  const token = await refreshAccountEntry(acc, store, opts);
  return { token, account: acc.username };
}

async function withAuthRetry(opts, fn) {
  const auth = await resolveAuth(opts, false);
  if (!auth.token) throw new ApiError('thieu token hoac tai khoan (chay: node tick.js login, hoac dat MSTOKEN / --token)');
  try {
    return await fn(makeCtx(Object.assign({}, opts, { token: auth.token })));
  } catch (e) {
    if (e instanceof TokenExpired && auth.account) {
      const refreshed = await resolveAuth(opts, true);
      return await fn(makeCtx(Object.assign({}, opts, { token: refreshed.token })));
    }
    throw e;
  }
}

/* ----------------------------- domain ------------------------------- */

function normalizeClass(it) {
  if (!it || typeof it !== 'object') return null;
  const raw = it.class || it.lmsClass || it;
  const id = it.classId || raw.id || it.id;
  if (!id) return null;
  return {
    id,
    code: raw.code || it.code || '',
    title: raw.title || raw.name || raw.classTitle || it.classTitle || it.classTitleFull || it.title || it.name || '(khong ten)',
    startDate: raw.startDate || it.startDate || it.classStartDate || null,
    endDate: raw.endDate || it.endDate || it.classEndDate || null,
    raw: it,
  };
}

async function listClasses(ctx) {
  const seen = new Map();
  const push = (arr) => {
    for (const it of arr || []) {
      const n = normalizeClass(it);
      if (n && !seen.has(String(n.id).toLowerCase())) seen.set(String(n.id).toLowerCase(), n);
    }
  };

  // 1) GET /LmsHistory/FeClassCurrent?order=1 - danh sach lop sinh vien dang hoc
  try {
    const r = await call(ctx, 'GET', 'LmsHistory/FeClassCurrent?order=1');
    const d = (r.json && r.json.data && r.json.data.details) || [];
    if (Array.isArray(d) && d.length) push(d);
  } catch (e) {
    if (e instanceof TokenExpired) throw e;
    if (ctx.verbose) log('   · LmsHistory/FeClassCurrent loi:', e.message);
  }

  // 2) POST /LmsClass/search - duong du phong
  if (!seen.size) {
    try {
      const r = await call(ctx, 'POST', 'LmsClass/search', { offset: 0, limit: 300, keyword: '' });
      const d = (r.json && r.json.data) || [];
      if (Array.isArray(d) && d.length) push(d);
    } catch (e) {
      if (e instanceof TokenExpired) throw e;
      if (ctx.verbose) log('   · LmsClass/search loi:', e.message);
    }
  }

  // 3) GET /LmsClass/FeGetClassList - duong du phong
  if (!seen.size) {
    try {
      const r = await call(ctx, 'GET', 'LmsClass/FeGetClassList');
      const d = (r.json && r.json.data) || [];
      if (Array.isArray(d)) push(d);
    } catch (e) {
      if (e instanceof TokenExpired) throw e;
    }
  }

  return [...seen.values()];
}

async function classDetail(ctx, classId) {
  let r = await call(ctx, 'GET', `LmsClass/FrUserJoinClassNew/${classId}`);
  let d = r.json && r.json.data;
  if (!d || !d.id) {
    // du phong duong dan cu
    try {
      const r2 = await call(ctx, 'GET', `LmsClass/FrUserJoinClass/${classId}`);
      if (r2.json && r2.json.data && r2.json.data.id) { d = r2.json.data; r = r2; }
    } catch (e) { if (e instanceof TokenExpired) throw e; }
  }
  if (!d || !d.id) {
    throw new ApiError(`lop ${classId.slice(0, 8)}: khong lay duoc classUserId (${apiMessage(r)})`);
  }
  const learnings = Array.isArray(d.lmsClassUserLearning) ? d.lmsClassUserLearning : [];
  const byContent = new Map();
  for (const l of learnings) {
    if (l && l.classContentId) byContent.set(String(l.classContentId).toLowerCase(), l);
  }
  return {
    classUserId: d.id,
    learnings,
    byContent,
    info: { title: d.title || d.class || '', code: d.code || '' },
  };
}

async function fetchContents(ctx, classId) {
  const r = await call(ctx, 'GET', `LmsClassContent/frGetByClassId/${classId}`);
  const all = ((r.json && r.json.data) || []).filter(Boolean);
  if (!all.length) return [];

  // Endpoint nay co luc tra ve toan bo noi dung cua moi lop -> phai tu loc theo classId
  const withClass = all.filter((x) => x.classId);
  const mine = withClass.length
    ? all.filter((x) => !x.classId || sameGuid(x.classId, classId))
    : all;

  const byId = new Map(mine.map((x) => [String(x.id).toLowerCase(), x]));
  const childrenOf = new Map();
  for (const x of mine) {
    const p = x.parentId ? String(x.parentId).toLowerCase() : null;
    if (p && byId.has(p)) {
      if (!childrenOf.has(p)) childrenOf.set(p, []);
      childrenOf.get(p).push(x);
    }
  }
  for (const arr of childrenOf.values()) {
    arr.sort((a, b) => (a.orderNum || 0) - (b.orderNum || 0));
  }

  const out = [];
  const walk = (node, depth, parentTitle) => {
    const title = node.title || '(khong ten)';
    if (node.isFolder) {
      const kids = childrenOf.get(String(node.id).toLowerCase()) || [];
      for (const k of kids) walk(k, depth + 1, parentTitle ? `${parentTitle} / ${title}` : title);
    } else {
      out.push({ node, depth, isLeaf: true, path: parentTitle ? `${parentTitle} / ${title}` : title });
    }
  };
  const roots = mine.filter((x) => !x.parentId || !byId.has(String(x.parentId).toLowerCase()));
  roots.sort((a, b) => (a.orderNum || 0) - (b.orderNum || 0));
  for (const r2 of roots) walk(r2, 0, '');

  return out;
}

function isDone(rec) {
  if (!rec) return false;
  const f = rec.isFinish;
  return f === true || f === 1 || f === 'true' || f === '1';
}

const REQUIRED_TIME_KEYS = [
  'timeRequest', 'requireTime', 'requiredTime',
  'minLearnTime', 'learnTimeRequest', 'timeRequire', 'duration',
];

function collectTimeFields(node) {
  const out = [];
  const match = /(?:time|duration|seconds?|minutes?|hours?)/i;
  const ignore = /(?:created|updated|modified|deleted|start|end|expire|publish|deadline|timestamp|date|zone)/i;
  const visit = (obj, prefix = '') => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [key, value] of Object.entries(obj)) {
      const full = prefix ? `${prefix}.${key}` : key;
      if (ignore.test(key)) continue;
      if (value && typeof value === 'object') {
        if (prefix === '' && /^(?:config|settings|metadata|resource|document|video|content)$/i.test(key)) {
          visit(value, full);
        }
      } else if (match.test(key) && (typeof value === 'number' || typeof value === 'string') &&
        String(value).trim() !== '' && out.length < 20) {
        out.push({ field: full, value: String(value).slice(0, 100) });
      }
    }
  };
  visit(node);
  return out;
}

function extractTimeInfo(node, rec) {
  const learnedSeconds = rec && Number.isFinite(Number(rec.learnTime)) && Number(rec.learnTime) >= 0
    ? Number(rec.learnTime) : null;
  const timeFields = collectTimeFields(node);
  let requiredTime = null;
  const findRequired = (obj, prefix = '') => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || requiredTime) return;
    for (const target of REQUIRED_TIME_KEYS) {
      const hitKey = Object.keys(obj).find((k) => k.toLowerCase() === target.toLowerCase());
      if (hitKey !== undefined) {
        const raw = obj[hitKey];
        if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
          const num = Number(raw);
          if (Number.isFinite(num) && num >= 0) {
            requiredTime = { value: num, field: prefix ? `${prefix}.${hitKey}` : hitKey };
            return;
          }
        }
      }
    }
    if (prefix === '') {
      for (const sub of ['config', 'settings', 'metadata', 'resource', 'document', 'video', 'content']) {
        if (obj[sub] && typeof obj[sub] === 'object') findRequired(obj[sub], sub);
        if (requiredTime) return;
      }
    }
  };
  findRequired(node);
  return { learnedSeconds, requiredTime, timeFields };
}

function formatScanItem(entry, done) {
  const { learnedSeconds, requiredTime, timeFields } = extractTimeInfo(entry.it.node, entry.rec);
  return {
    id: String(entry.it.node.id),
    path: entry.it.path,
    done,
    learnedSeconds,
    requiredTime,
    timeFields,
  };
}

function formatSecondsText(seconds) {
  if (seconds === null || seconds === undefined) return 'chua co (0s)';
  const n = Number(seconds);
  if (!Number.isFinite(n)) return 'khong hop le';
  return `${n}s (${(n / 60).toFixed(2)} phut)`;
}

function formatRequiredText(requiredTime, timeFields = []) {
  if (requiredTime && Number.isFinite(Number(requiredTime.value))) {
    const n = Number(requiredTime.value);
    if (n === 0) return `0s (khong gioi han) [${requiredTime.field}]`;
    return `${n}s (${(n / 60).toFixed(2)} phut) [${requiredTime.field}]`;
  }
  if (timeFields && timeFields.length) {
    return `${timeFields[0].value} [${timeFields[0].field}]`;
  }
  return 'chua co du lieu';
}

function parseTimeRange(opts = {}) {
  let lo, hi;
  if (opts.timeMin !== undefined || opts.timeMax !== undefined) {
    lo = Number(opts.timeMin !== undefined ? opts.timeMin : (opts.time !== undefined ? opts.time : 60));
    hi = Number(opts.timeMax !== undefined ? opts.timeMax : lo);
  } else {
    const raw = opts.time;
    const m = typeof raw === 'string' && raw.match(/^\s*(\d+(?:\.\d+)?)\s*[-~:]\s*(\d+(?:\.\d+)?)\s*$/);
    if (m) {
      lo = Number(m[1]);
      hi = Number(m[2]);
    } else {
      const n = Number(raw);
      lo = hi = Number.isFinite(n) && n >= 0 ? n : 60;
    }
  }
  if (!Number.isFinite(lo) || lo < 0) lo = 60;
  if (!Number.isFinite(hi) || hi < 0) hi = lo;
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  return { min: Math.round(lo), max: Math.round(hi), isRange: Math.round(lo) !== Math.round(hi) };
}

function pickLearnTime(opts = {}) {
  const { min, max } = parseTimeRange(opts);
  if (min === max) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

function buildRecord(classUserId, content, existing, learnTime, force = false) {
  const rec = Object.assign({}, existing || {});
  delete rec.class;
  delete rec.content;
  delete rec.childrens;
  rec.classUserId = classUserId;
  rec.classContentId = content.id;
  rec.isFinish = true;
  rec.isPassed = true;
  const cur = Number((existing && existing.learnTime) || 0) || 0;
  const next = Number(learnTime) || 0;
  rec.learnTime = force ? next : Math.max(cur, next);
  return rec;
}

async function markOne(ctx, classUserId, content, existing, learnTime, force = false) {
  const rec = buildRecord(classUserId, content, existing, learnTime, force);

  // C1: POST /LmsClassUserLearning (endpoint web app dung)
  try {
    const r = await call(ctx, 'POST', 'LmsClassUserLearning', rec);
    if (r.json && r.json.status === true) return { ok: true, via: 'LmsClassUserLearning' };
    if (ctx.verbose) log('   · C1 that bai:', apiMessage(r));
    var c1msg = apiMessage(r);
  } catch (e) {
    if (e instanceof TokenExpired) throw e;
    var c1msg = e.message;
  }

  // C2: PUT /LmsClassContent/ConfirmContent
  try {
    const body = {
      classContentId: content.id,
      classUserId,
      isConfirm: true,
      isFinish: true,
    };
    const r = await call(ctx, 'PUT', 'LmsClassContent/ConfirmContent', body);
    if (r.json && r.json.status === true) return { ok: true, via: 'ConfirmContent' };
  } catch (e) {
    if (e instanceof TokenExpired) throw e;
  }

  return { ok: false, via: null, error: c1msg || 'server tu choi' };
}

/* ------------------------------- run -------------------------------- */

async function resolveClassList(ctx, selector) {
  const all = await listClasses(ctx);
  const sel = String(selector || 'all').trim();
  if (!sel || sel === 'all') {
    if (!all.length) throw new ApiError('khong tim thay lop nao cho tai khoan nay (token nay co dung tai khoan sinh vien khong?)');
    return { classes: all, unknown: [] };
  }
  const want = sel.split(',').map((s) => s.trim()).filter(Boolean);
  const picked = [];
  const unknown = [];
  for (const w of want) {
    const hit = all.find((c) => sameGuid(c.id, w) || String(c.id) === w || (c.code && String(c.code) === w));
    if (hit) picked.push(hit);
    else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(w)) {
      picked.push({ id: w, title: '(lop nhap tay)', code: '' }); // cho phep dan thang classId
    } else unknown.push(w);
  }
  return { classes: picked, unknown };
}

async function scanClass(ctx, cls) {
  const d = await classDetail(ctx, cls.id);
  const items = await fetchContents(ctx, cls.id);
  const leaves = items.filter((x) => x.isLeaf);
  const pending = [];
  const done = [];
  for (const it of leaves) {
    const rec = d.byContent.get(String(it.node.id).toLowerCase());
    if (isDone(rec)) done.push({ it, rec });
    else pending.push({ it, rec });
  }
  return { cls, detail: d, items, leaves, pending, done };
}

async function run(opts) {
  return withAuthRetry(opts, async (ctx) => {
    const info = jwtInfo(ctx.token);
    let tokenNote = '';
    if (info && info.exp) {
      const left = info.exp * 1000 - Date.now();
      if (left <= 0) throw new TokenExpired('token het han luc ' + new Date(info.exp * 1000).toLocaleString());
      tokenNote = 'token con ' + Math.floor(left / 60000) + ' phut';
      if (opts.verbose) log('   ·', tokenNote, info.email ? '| ' + info.email : '');
    }

    const { classes, unknown } = await resolveClassList(ctx, opts.class);
    const report = { classes: [], ok: 0, fail: 0, skipped: 0, unknown, tokenNote, dryRun: !!opts.dryRun, startedAt: new Date().toISOString() };

    for (const cls of classes) {
      const row = { id: cls.id, title: cls.title, code: cls.code, total: 0, alreadyDone: 0, marked: 0, failed: 0, errors: [], items: [] };
      log(`== Lop: ${cls.title} ${cls.code ? '(' + cls.code + ')' : ''} [${String(cls.id).slice(0, 8)}]`);
      let scanned;
      try {
        scanned = await scanClass(ctx, cls);
      } catch (e) {
        if (e instanceof TokenExpired) throw e;
        row.errors.push(e.message);
        log('   ! bo qua lop nay:', e.message);
        report.classes.push(row);
        continue;
      }

      row.total = scanned.leaves.length;
      row.alreadyDone = scanned.done.length;
      log(`   da xong ${scanned.done.length}/${scanned.leaves.length} item`);

      const pool = opts.force ? scanned.pending.concat(scanned.done) : scanned.pending;
      const targets = pool.filter((p) => {
        if (!opts.only) return true;
        const t = (p.it.path || p.it.node.title || '').toLowerCase();
        return String(opts.only).toLowerCase().split(',').some((k) => k.trim() && t.includes(k.trim()));
      });

      if (opts.dryRun) {
        log(`   [dry-run] se tick ${targets.length} item`);
        for (const t of targets) log('     -', t.it.path);
        report.skipped += targets.length;
        row.items = targets.map((t) => ({ path: t.it.path, result: 'dry-run' }));
        report.classes.push(row);
        continue;
      }

      const timeSpec = parseTimeRange(opts);
      await mapLimit(targets, Math.max(1, Number(opts.concurrency) || 3), async (t) => {
        const lt = pickLearnTime(opts);
        const res = await markOne(ctx, scanned.detail.classUserId, t.it.node, t.rec, lt, !!opts.force);
        if (res.ok) {
          row.marked++;
          log(`   + ${t.it.path}  (${res.via}${timeSpec.isRange ? ', ' + lt + 's' : ''})`);
          row.items.push({ path: t.it.path, result: 'ok', via: res.via, learnTime: lt });
        } else {
          row.failed++;
          log(`   x ${t.it.path}  -> ${res.error}`);
          row.items.push({ path: t.it.path, result: 'fail', error: res.error });
        }
      });

      // kiem tra lai bang du lieu that tu server
      try {
        const after = await classDetail(ctx, cls.id);
        const leftItems = scanned.leaves.filter((it) => !isDone(after.byContent.get(String(it.node.id).toLowerCase())));
        row.afterPending = leftItems.length;
        if (leftItems.length) {
          row.errors.push(`${leftItems.length} item server van bao chua hoan thanh: ` + leftItems.slice(0, 5).map((x) => x.node.title).join(', '));
        }
        log(`   kiem tra lai: con ${leftItems.length} item chua xong`);
        report.ok += row.marked;
        report.fail += row.failed;
      } catch (e) {
        if (e instanceof TokenExpired) throw e;
        log('   ! khong kiem tra lai duoc:', e.message);
        report.ok += row.marked;
        report.fail += row.failed;
      }
      report.classes.push(row);
    }

    report.finishedAt = new Date().toISOString();
    report.calls = ctx.stats.calls;
    return report;
  });
}

function mapLimit(arr, limit, fn) {
  let i = 0;
  const workers = new Array(Math.min(limit, arr.length || 1)).fill(0).map(async () => {
    while (i < arr.length) {
      const idx = i++;
      await fn(arr[idx], idx);
    }
  });
  return Promise.all(workers);
}

/* ------------------------------ serve ------------------------------- */

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => { buf += c; if (buf.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); }
      catch (e) { reject(new Error('body khong phai JSON')); }
    });
    req.on('error', reject);
  });
}

function serve(opts) {
  const port = opts.port !== undefined && opts.port !== '' ? Number(opts.port) : 4321;
  const key = opts.key || process.env.API_KEY || '';
  const page = (() => {
    try { return fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'); } catch (e) { return null; }
  })();

  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj, null, 1));
    };
    const sendHtml = (code, html) => {
      res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    const parsedUrl = new URL(req.url, 'http://localhost');
    const url = parsedUrl.pathname;
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      if (page) return sendHtml(200, page);
      return send(404, { status: false, message: 'thieu public/index.html' });
    }
    if (req.method === 'GET' && url === '/health') return send(200, { status: 'ok' });
    if (key && req.headers['x-api-key'] !== key) return send(401, { status: false, message: 'x-api-key sai' });

    if (req.method === 'GET' && url === '/api/accounts') {
      const store = loadAccounts(opts);
      return send(200, {
        status: true,
        active: store.active,
        data: store.accounts.map((a) => sanitizeAccount(a, store.active)),
      });
    }

    if (req.method === 'POST' && url === '/api/accounts') {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(400, { status: false, message: e.message }); }
      try {
        const acc = await addOrUpdateAccount(body, opts);
        return send(200, { status: true, data: acc });
      } catch (e) {
        return send(400, { status: false, message: e.message });
      }
    }

    if (req.method === 'POST' && url === '/api/accounts/use') {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(400, { status: false, message: e.message }); }
      try {
        const acc = setActiveAccount(body.username, opts);
        return send(200, { status: true, data: acc });
      } catch (e) {
        return send(400, { status: false, message: e.message });
      }
    }

    if (req.method === 'DELETE' && url === '/api/accounts') {
      let body = {};
      try { body = await readJsonBody(req); } catch (e) { return send(400, { status: false, message: e.message }); }
      const uname = body.username || parsedUrl.searchParams.get('username');
      try {
        removeAccount(uname, opts);
        return send(200, { status: true });
      } catch (e) {
        return send(404, { status: false, message: e.message });
      }
    }

    if (req.method === 'POST' && url.startsWith('/api/scan')) {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(400, { status: false, message: e.message }); }
      try {
        const reqOpts = Object.assign({}, opts, { account: body.account || opts.account });
        const data = await withAuthRetry(reqOpts, async (ctx) => {
          const { classes } = await resolveClassList(ctx, classIdFromUrl(body.class || 'all'));
          const out = [];
          for (const cls of classes) {
            const s = await scanClass(ctx, cls);
            out.push({
              id: cls.id, title: cls.title, code: cls.code,
              total: s.leaves.length, done: s.done.length,
              pending: s.pending.map((p) => p.it.path),
              items: [
                ...s.pending.map((p) => formatScanItem(p, false)),
                ...s.done.map((p) => formatScanItem(p, true)),
              ],
            });
          }
          return out;
        });
        return send(200, { status: true, data });
      } catch (e) {
        return send(500, { status: false, message: e.message });
      }
    }

    if (req.method === 'GET' && url.startsWith('/api/classes')) {
      try {
        const reqOpts = Object.assign({}, opts, { account: parsedUrl.searchParams.get('account') || opts.account });
        const cs = await withAuthRetry(reqOpts, (ctx) => listClasses(ctx));
        return send(200, { status: true, data: cs });
      } catch (e) {
        return send(500, { status: false, message: e.message });
      }
    }

    if (req.method === 'POST' && url.startsWith('/api/tick')) {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(400, { status: false, message: e.message }); }
      try {
        const rpt = await run({
          token: opts.token,
          base: opts.base,
          auth: opts.auth,
          accountsFile: opts.accountsFile,
          account: body.account || opts.account,
          class: classIdFromUrl(body.class || 'all'),
          dryRun: !!body.dryRun,
          force: !!body.force,
          time: body.time,
          timeMin: body.timeMin,
          timeMax: body.timeMax,
          concurrency: body.concurrency,
          only: body.only,
          verbose: false,
        });
        return send(200, { status: true, data: rpt });
      } catch (e) {
        return send(500, { status: false, message: e.message });
      }
    }
    send(404, { status: false, message: 'khong co duong dan nay' });
  });
  server.listen(port, () => {
    log(`server chay tai http://0.0.0.0:${port}  (POST /api/tick, GET /api/classes, POST /api/accounts)${key ? ' - can header x-api-key' : ''}`);
  });
  return server;
}

/* ------------------------------- cli -------------------------------- */

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    if (s.startsWith('--')) {
      const k = s.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) a[k] = true;
      else { a[k] = next; i++; }
    } else a._.push(s);
  }
  return a;
}

function loadTokenInfo(a) {
  if (a.token && a.token !== true) return { token: String(a.token).trim(), explicit: true };
  if (process.env.MSTOKEN) return { token: process.env.MSTOKEN.trim(), explicit: true };
  if (process.env.LMS_TOKEN) return { token: process.env.LMS_TOKEN.trim(), explicit: true };
  for (const f of [a['token-file'], 'token.txt', path.join(__dirname, 'token.txt')]) {
    if (!f || typeof f !== 'string') continue;
    try {
      const lines = fs.readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      if (lines.length) return { token: lines[0], explicit: false };
    } catch (e) { /* bo qua */ }
  }
  return { token: '', explicit: false };
}

function classIdFromUrl(s) {
  const m = String(s).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1] : s;
}

function promptInput(question, hidden = false) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) { resolve(''); return; }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (hidden && process.stdout.isTTY) {
      const origWrite = rl._writeToOutput;
      rl._writeToOutput = function (str) {
        if (str.startsWith(question)) origWrite.call(rl, question);
        else if (str === '\r\n' || str === '\n' || str === '\r') origWrite.call(rl, str);
      };
    }
    rl.question(question, (ans) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(ans);
    });
  });
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a._[0] || 'help';
  const tokInfo = loadTokenInfo(a);
  const opts = {
    base: a.base,
    auth: a.auth,
    token: tokInfo.token,
    tokenExplicit: tokInfo.explicit,
    accountsFile: a['accounts-file'],
    account: a.account && a.account !== true ? String(a.account) : '',
    username: a.username && a.username !== true ? String(a.username) : '',
    password: a.password && a.password !== true ? String(a.password) : '',
    verbose: !!a.verbose,
    class: a.class || 'all',
    dryRun: !!a['dry-run'],
    force: !!a.force,
    time: a.time && a.time !== true ? a.time : 60,
    timeMin: a['time-min'],
    timeMax: a['time-max'],
    concurrency: a.concurrency ? Number(a.concurrency) : 3,
    only: a.only,
    port: a.port,
    key: a.key,
  };

  try {
    if (cmd === 'help' || a.help) {
      console.log(`
 lms-autotick - tick hoan thanh item trong LMS VNU (by HzzMonet)
 Donate: https://hzzmonet.io.vn/posts/donate

   node tick.js login    [--username u] [--password p] [--label ten]
   node tick.js accounts                     liet ke tai khoan da luu
   node tick.js use      <username>          chon tai khoan mac dinh
   node tick.js remove   <username>          xoa tai khoan da luu
   node tick.js classes  [--account u]       liet ke lop cua ban
   node tick.js scan     [--class all|<id|url>] [--account u]
   node tick.js run      [--class all|<id|url>] [--dry-run] [--force] [--time 60|60-180] [--time-min n --time-max m]
                         [--concurrency 3] [--only "tu khoa"] [--account u] [--verbose] [--json]
   node tick.js serve    [--port 4321] [--key secret]

 xac thuc: tai khoan da luu (accounts.json)  |  --username/--password  |  --token / MSTOKEN / token.txt
`);
      return;
    }
    if (cmd === 'serve') { serve(opts); return; }

    if (cmd === 'login') {
      const username = opts.username || a._[1] || (await promptInput('Tai khoan (MSSV/email): ')).trim();
      const password = opts.password || (await promptInput('Mat khau: ', true));
      if (!username || !password) die('can nhap username va password (--username ... --password ...)');
      const acc = await addOrUpdateAccount({ username, password, label: a.label }, opts);
      log(`da dang nhap va luu tai khoan: ${acc.username} (het han token: ${acc.expiresAt ? new Date(acc.expiresAt).toLocaleString() : 'n/a'})`);
      return;
    }

    if (cmd === 'accounts') {
      const store = loadAccounts(opts);
      if (!store.accounts.length) { log('chua co tai khoan nao. Chay: node tick.js login'); return; }
      for (const acc of store.accounts) {
        const s = sanitizeAccount(acc, store.active);
        const mark = s.active ? '*' : ' ';
        const st = s.tokenValid ? 'token con han' : 'se tu dang nhap lai khi chay';
        log(`${mark} ${s.username}${s.label && s.label !== s.username ? ' (' + s.label + ')' : ''}  [${st}]`);
      }
      return;
    }

    if (cmd === 'use') {
      const u = a._[1] || opts.username || opts.account;
      if (!u) die('nhap username: node tick.js use <username>');
      const acc = setActiveAccount(u, opts);
      log(`da chon tai khoan mac dinh: ${acc.username}`);
      return;
    }

    if (cmd === 'remove') {
      const u = a._[1] || opts.username || opts.account;
      if (!u) die('nhap username: node tick.js remove <username>');
      removeAccount(u, opts);
      log(`da xoa tai khoan: ${u}`);
      return;
    }

    if (cmd === 'classes') {
      const cs = await withAuthRetry(opts, (ctx) => listClasses(ctx));
      if (!cs.length) log('khong thay lop nao');
      cs.forEach((c, i) => log(`${i + 1}. ${c.title} ${c.code ? '(' + c.code + ')' : ''}  ${c.id}`));
      return;
    }

    if (cmd === 'scan') {
      opts.dryRun = true;
      opts.class = classIdFromUrl(opts.class);
      await withAuthRetry(opts, async (ctx) => {
        const { classes, unknown } = await resolveClassList(ctx, opts.class);
        if (unknown.length) log('khong khop lop nao:', unknown.join(', '));
        let tot = 0, left = 0;
        for (const cls of classes) {
          const s = await scanClass(ctx, cls);
          tot += s.leaves.length;
          left += s.pending.length;
          log(`${cls.title}: ${s.done.length}/${s.leaves.length} xong, con ${s.pending.length}`);
          for (const p of s.pending.slice(0, 40)) {
            const ti = extractTimeInfo(p.it.node, p.rec);
            log(`   - ${p.it.path}  | Can thiet: ${formatRequiredText(ti.requiredTime, ti.timeFields)} | Da hoc: ${formatSecondsText(ti.learnedSeconds)}`);
          }
          if (s.pending.length > 40) log(`   ... va ${s.pending.length - 40} item nua`);
        }
        log(`TONG: ${tot - left}/${tot} xong, con ${left} item`);
      });
      return;
    }

    if (cmd === 'run') {
      if (a.json) QUIET = true;
      opts.class = classIdFromUrl(opts.class);
      const rpt = await run(opts);
      if (a.json) console.log(JSON.stringify(rpt, null, 1));
      else log(`XONG: tick ${rpt.ok} item, loi ${rpt.fail}, goi API ${rpt.calls} lan`);
      if (rpt.fail) process.exitCode = 2;
      return;
    }

    die('lenh khong ro, chay: node tick.js help');
  } catch (e) {
    if (e instanceof TokenExpired) die(`${e.message}\n   -> chay lai "node tick.js login" hoac cap nhat MSTOKEN.`);
    die(e.message || String(e));
  }
}

module.exports = {
  listClasses, classDetail, fetchContents, scanClass, run, serve, makeCtx, jwtInfo, buildRecord, isDone, classIdFromUrl, mapLimit,
  loginWithPassword, refreshWithToken, loadAccounts, saveAccounts, addOrUpdateAccount, setActiveAccount, removeAccount, resolveAuth, withAuthRetry,
  parseTimeRange, pickLearnTime, extractTimeInfo, formatScanItem,
};

if (require.main === module) main();
