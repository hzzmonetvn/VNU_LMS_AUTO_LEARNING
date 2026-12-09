// Browser-only LMS client: no proxy, no password/token persistence.
export const LMS_API = 'https://lms.vnu.edu.vn/dhqg.lms.api/api/v1';
export const LMS_AUTH = 'https://lms.vnu.edu.vn/dhqg.authentication.api/connect/token';

export class LmsError extends Error {
  constructor(message, code = 'LMS_ERROR') {
    super(message);
    this.name = 'LmsError';
    this.code = code;
  }
}

export function parseTime(value) {
  const m = /^(\d+)(?:\s*[-~:]\s*(\d+))?$/.exec(String(value).trim());
  if (!m) throw new LmsError('Thời lượng phải là số giây hoặc khoảng, ví dụ 1200-1800.', 'INPUT');
  const min = Number(m[1]);
  const max = m[2] === undefined ? min : Number(m[2]);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) ||
      min < 0 || min > max || max > 86400) {
    throw new LmsError('Thời lượng phải nằm từ 0 đến 86400 giây, min không lớn hơn max.', 'INPUT');
  }
  return { min, max };
}

export function parseConcurrency(value) {
  const raw = String(value).trim();
  const num = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(num) || num < 1 || num > 16) {
    throw new LmsError('Số request đồng thời phải là số nguyên từ 1 đến 16.', 'INPUT');
  }
  return num;
}

export function classIdFromUrl(value) {
  const raw = String(value || 'all').trim();
  const m = raw.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1] : (raw || 'all');
}

const sameGuid = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const done = (rec) => !!rec && [true, 1, 'true', '1'].includes(rec.isFinish);
const apiMessage = (r) => {
  const j = r?.json;
  if (!j) return String(r?.text || '').slice(0, 160) || 'Phản hồi không xác định';
  return [j.code, j.exception?.Message || j.message || j.exception?.innerException?.Message]
    .filter(Boolean).join(' | ').slice(0, 250) || 'Không rõ lỗi';
};

function normalizeClass(it) {
  if (!it || typeof it !== 'object') return null;
  const raw = it.class || it.lmsClass || it;
  const id = it.classId || raw.id || it.id;
  return id ? {
    id, code: raw.code || it.code || '',
    title: raw.title || raw.name || raw.classTitle || it.classTitle ||
      it.classTitleFull || it.title || it.name || '(Không tên)',
  } : null;
}

async function concurrent(items, concurrency, worker) {
  let index = 0;
  await Promise.all(Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (index < items.length) {
        const next = index++;
        await worker(items[next], next);
      }
    }
  ));
}

export function createLmsClient({ fetchImpl = (...args) => fetch(...args), onEvent = () => {},
  apiBase = LMS_API, authUrl = LMS_AUTH, timeoutMs = 30000 } = {}) {
  // Only the bearer token stays in memory, never localStorage, cookies or GitHub.
  let token = '';
  let expiresAt = 0;
  let calls = 0;
  const emit = (type, message) => onEvent({ type, message });

  async function transport(url, init = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        ...init, mode: 'cors', credentials: 'omit', redirect: 'follow',
        cache: 'no-store', signal: controller.signal,
      });
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch (_) { json = null; }
      return { status: response.status, ok: response.ok, json, text };
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new LmsError('Kết nối LMS quá thời gian chờ. Kiểm tra mạng hoặc thử lại.', 'TIMEOUT');
      }
      // A browser cannot distinguish DNS/TLS failures from rejected CORS.
      throw new LmsError(
        'Trình duyệt không gọi được API LMS từ GitHub Pages. Có thể do CORS, DNS, TLS hoặc máy chủ LMS đang lỗi. ' +
        'Nếu là CORS, chỉ quản trị viên LMS có thể cấp quyền; GitHub Pages không thể tự bỏ qua.',
        'NETWORK_OR_CORS'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function forget() {
    token = '';
    expiresAt = 0;
  }

  async function login(msv) {
    const identifier = String(msv || '').trim();
    if (!identifier) throw new LmsError('Nhập mã sinh viên trước khi đăng nhập.', 'INPUT');
    forget();
    emit('dim', 'Đang đăng nhập trực tiếp với LMS...');
    const body = new URLSearchParams({
      grant_type: 'password', client_id: 'web',
      username: identifier, password: identifier,
    });
    const result = await transport(authUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!result.ok || !result.json?.access_token) {
      throw new LmsError('LMS từ chối đăng nhập: ' +
        String(result.json?.error_description || result.json?.error ||
          result.json?.message || 'HTTP ' + result.status).slice(0, 200), 'LOGIN');
    }
    token = result.json.access_token;
    expiresAt = Date.now() + Math.max(60, Number(result.json.expires_in) || 3600) * 1000;
    emit('ok', 'Đăng nhập thành công. Token chỉ lưu trong bộ nhớ của tab.');
    return true;
  }

  function requireAuth() {
    if (!token || Date.now() + 10000 >= expiresAt) {
      forget();
      throw new LmsError('Phiên đăng nhập chưa có hoặc đã hết hạn. Hãy nhập MSSV và đăng nhập lại.', 'AUTH');
    }
  }

  async function api(method, rel, body) {
    requireAuth();
    const endpoint = String(rel).replace(/^\/+/, '');
    const options = {
      method,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    };
    if (body !== undefined) {
      options.headers['content-type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const r = await transport(apiBase.replace(/\/+$/, '') + '/' + endpoint, options);
    calls++;
    if (r.status === 401) { forget(); throw new LmsError('Token hết hạn (401). Đăng nhập lại.', 'AUTH'); }
    if (r.status === 403) throw new LmsError('Không có quyền truy cập API (403): ' + endpoint, 'FORBIDDEN');
    return r;
  }

  async function classes() {
    requireAuth();
    const seen = new Map();
    const push = (items) => {
      if (!Array.isArray(items)) return;
      items.forEach((item) => {
        const row = normalizeClass(item);
        if (row && !seen.has(String(row.id).toLowerCase())) seen.set(String(row.id).toLowerCase(), row);
      });
    };
    const failures = [];
    try {
      const r = await api('GET', 'LmsHistory/FeClassCurrent?order=1');
      push(r.json?.data?.details);
    } catch (error) {
      if (error.code === 'AUTH' || error.code === 'NETWORK_OR_CORS') throw error;
      failures.push(error);
    }
    if (!seen.size) {
      try {
        const r = await api('POST', 'LmsClass/search',
          { offset: 0, limit: 300, keyword: '' });
        push(r.json?.data);
      } catch (error) {
        if (error.code === 'AUTH' || error.code === 'NETWORK_OR_CORS') throw error;
        failures.push(error);
      }
    }
    if (!seen.size) {
      try {
        const r = await api('GET', 'LmsClass/FeGetClassList');
        push(r.json?.data);
      } catch (error) {
        if (error.code === 'AUTH' || error.code === 'NETWORK_OR_CORS') throw error;
        failures.push(error);
      }
    }
    if (!seen.size && failures.length >= 3) throw failures[0];
    return [...seen.values()];
  }

  async function resolveClasses(selector) {
    const all = await classes();
    const raw = String(selector || 'all').trim();
    if (raw.toLowerCase() === 'all') {
      if (!all.length) throw new LmsError('Không tìm thấy lớp học nào trong tài khoản.', 'NO_CLASS');
      return { selected: all, unknown: [] };
    }
    const selected = [], unknown = [];
    for (const piece of raw.split(',').map(s => classIdFromUrl(s)).filter(Boolean)) {
      const match = all.find(c => sameGuid(c.id, piece) || c.code === piece);
      if (match) selected.push(match);
      else if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(piece)) {
        selected.push({ id: piece, title: '(Lớp nhập tay)', code: '' });
      } else unknown.push(piece);
    }
    return { selected, unknown };
  }

  async function classDetail(classId) {
    let r = await api('GET', 'LmsClass/FrUserJoinClassNew/' + encodeURIComponent(classId));
    let data = r.json?.data;
    if (!data?.id) {
      const old = await api('GET', 'LmsClass/FrUserJoinClass/' + encodeURIComponent(classId));
      data = old.json?.data;
      if (data?.id) r = old;
    }
    if (!data?.id) throw new LmsError('Không lấy được classUserId: ' + apiMessage(r));
    const byContent = new Map();
    for (const item of (Array.isArray(data.lmsClassUserLearning) ? data.lmsClassUserLearning : [])) {
      if (item?.classContentId) byContent.set(String(item.classContentId).toLowerCase(), item);
    }
    return { classUserId: data.id, byContent };
  }

  async function contents(classId) {
    const r = await api('GET', 'LmsClassContent/frGetByClassId/' + encodeURIComponent(classId));
    const all = Array.isArray(r.json?.data) ? r.json.data.filter(Boolean) : [];
    if (!all.length) return [];
    // Some LMS responses contain records from other courses. Do not write cross-class records.
    const hasClassId = all.some(item => item.classId);
    const mine = hasClassId
      ? all.filter(item => !item.classId || sameGuid(item.classId, classId))
      : all;
    const byId = new Map(mine.map(item => [String(item.id).toLowerCase(), item]));
    const children = new Map();
    for (const item of mine) {
      const parent = item.parentId ? String(item.parentId).toLowerCase() : null;
      if (parent && byId.has(parent)) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(item);
      }
    }
    const sorted = arr => arr.sort((a, b) => Number(a.orderNum || 0) - Number(b.orderNum || 0));
    for (const array of children.values()) sorted(array);
    const output = [];
    const visited = new Set();
    const walk = (item, ancestors) => {
      const id = String(item.id).toLowerCase();
      if (visited.has(id)) return;
      visited.add(id);
      if (item.isFolder) {
        for (const child of children.get(id) || []) walk(child, ancestors.concat(item.title || '(Thư mục)'));
      } else {
        output.push({ node: item, path: [...ancestors, item.title || '(Không tên)'].join(' / ') });
      }
    };
    for (const item of sorted(mine.filter(x =>
      !x.parentId || !byId.has(String(x.parentId).toLowerCase())))) walk(item, []);
    return output;
  }

  async function scanOne(cls) {
    const detail = await classDetail(cls.id);
    const leaves = await contents(cls.id);
    const doneItems = [], pending = [];
    for (const item of leaves) {
      const rec = detail.byContent.get(String(item.node.id).toLowerCase());
      (done(rec) ? doneItems : pending).push({ ...item, rec });
    }
    return { cls, detail, leaves, done: doneItems, pending };
  }

  // Read-only diagnostics. Candidate field names are shown verbatim; no assumed required threshold.
  function timeFields(node) {
    const out = [];
    const match = /(?:time|duration|seconds?|minutes?|hours?)/i;
    const ignore = /(?:created|updated|modified|deleted|start|end|expire|publish|deadline|timestamp|date|zone)/i;
    const visit = (obj, prefix = '') => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      for (const [key, value] of Object.entries(obj)) {
        const full = prefix ? prefix + '.' + key : key;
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

  const REQUIRED_TIME_KEYS = [
    'timeRequest', 'requireTime', 'requiredTime',
    'minLearnTime', 'learnTimeRequest', 'timeRequire', 'duration',
  ];

  function extractRequiredTime(node) {
    let found = null;
    const visit = (obj, prefix = '') => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || found) return;
      for (const target of REQUIRED_TIME_KEYS) {
        const hitKey = Object.keys(obj).find(k => k.toLowerCase() === target.toLowerCase());
        if (hitKey !== undefined) {
          const raw = obj[hitKey];
          if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 0) {
              found = { value: num, field: prefix ? prefix + '.' + hitKey : hitKey };
              return;
            }
          }
        }
      }
      if (prefix === '') {
        for (const key of ['config', 'settings', 'metadata', 'resource', 'document', 'video', 'content']) {
          if (obj[key] && typeof obj[key] === 'object') visit(obj[key], key);
          if (found) return;
        }
      }
    };
    visit(node);
    return found;
  }

  function scanItem(item, finished) {
    const rec = item.rec;
    const seconds = rec && Number.isFinite(Number(rec.learnTime)) && Number(rec.learnTime) >= 0
      ? Number(rec.learnTime) : null;
    return {
      id: String(item.node.id),
      path: item.path,
      done: finished,
      recordedSeconds: seconds,
      requiredTime: extractRequiredTime(item.node),
      timeFields: timeFields(item.node),
    };
  }

  async function scan(selector = 'all') {
    requireAuth();
    const { selected, unknown } = await resolveClasses(selector);
    if (!selected.length) throw new LmsError('Không tìm thấy lớp phù hợp.');
    const results = [];
    for (const cls of selected) {
      const value = await scanOne(cls);
      results.push({ title: cls.title, id: cls.id, code: cls.code,
        total: value.leaves.length, done: value.done.length,
        pending: value.pending.map(item => item.path),
        items: [
          ...value.done.map(item => scanItem(item, true)),
          ...value.pending.map(item => scanItem(item, false)),
        ] });
      emit('dim', cls.title + ': ' + value.done.length + '/' + value.leaves.length +
        ' đã hoàn thành; còn ' + value.pending.length + ' mục.');
    }
    return { classes: results, unknown };
  }

  async function markOne(classUserId, item, learnTime, force) {
    const rec = { ...(item.rec || {}) };
    delete rec.class;
    delete rec.content;
    delete rec.childrens;
    rec.classUserId = classUserId;
    rec.classContentId = item.node.id;
    rec.isFinish = true;
    rec.isPassed = true;
    const previous = Number(item.rec?.learnTime || 0) || 0;
    rec.learnTime = force ? learnTime : Math.max(previous, learnTime);
    let reason = 'Server từ chối';
    try {
      const result = await api('POST', 'LmsClassUserLearning', rec);
      if (result.json?.status === true) return { ok: true, via: 'LmsClassUserLearning' };
      reason = apiMessage(result);
    } catch (error) {
      if (error.code === 'AUTH' || error.code === 'NETWORK_OR_CORS') throw error;
      reason = error.message;
    }
    try {
      const result = await api('PUT', 'LmsClassContent/ConfirmContent', {
        classContentId: item.node.id, classUserId,
        isConfirm: true, isFinish: true,
      });
      if (result.json?.status === true) return { ok: true, via: 'ConfirmContent' };
    } catch (error) {
      if (error.code === 'AUTH' || error.code === 'NETWORK_OR_CORS') throw error;
    }
    return { ok: false, error: reason };
  }

  async function run({ classSelector = 'all', time = '60', concurrency = 1, force = false,
    dryRun = false } = {}) {
    requireAuth();
    const timeRange = parseTime(time);
    const parallel = parseConcurrency(concurrency);
    const { selected, unknown } = await resolveClasses(classSelector);
    if (!selected.length) throw new LmsError('Không tìm thấy lớp phù hợp.', 'NO_CLASS');
    const report = { classes: [], ok: 0, fail: 0, skipped: 0, unknown, dryRun,
      startedAt: new Date().toISOString() };
    for (const cls of selected) {
      emit('dim', '== ' + cls.title + ' (' + (cls.code || 'LMS') + ')');
      const row = { title: cls.title, id: cls.id, total: 0, alreadyDone: 0,
        marked: 0, failed: 0, items: [], errors: [] };
      try {
        const scanned = await scanOne(cls);
        row.total = scanned.leaves.length;
        row.alreadyDone = scanned.done.length;
        const pending = force ? scanned.pending.concat(scanned.done) : scanned.pending;
        if (dryRun) {
          row.items = pending.map(x => ({ path: x.path, result: 'dry-run' }));
          report.skipped += pending.length;
          emit('ok', '[Thử] ' + pending.length + ' mục sẽ được xử lý; không gửi lệnh ghi.');
          for (const item of pending) emit('dim', ' - ' + item.path);
        } else {
          await concurrent(pending, parallel, async item => {
            const seconds = timeRange.min + Math.floor(Math.random() * (timeRange.max - timeRange.min + 1));
            const result = await markOne(scanned.detail.classUserId, item, seconds, force);
            if (result.ok) {
              row.marked++;
              row.items.push({ path: item.path, result: 'ok', learnTime: seconds });
              emit('ok', ' + ' + item.path + ' (' + seconds + 's)');
            } else {
              row.failed++;
              row.items.push({ path: item.path, result: 'fail', error: result.error });
              emit('bad', ' x ' + item.path + ': ' + result.error);
            }
          });
          report.ok += row.marked;
          report.fail += row.failed;
          const fresh = await classDetail(cls.id);
          const stillPending = pending.filter(item => !done(fresh.byContent.get(String(item.node.id).toLowerCase())));
          row.afterPending = stillPending.length;
          if (stillPending.length) {
            row.errors.push(stillPending.length + ' mục vẫn chưa được LMS xác nhận.');
            emit('bad', ' ! LMS vẫn báo ' + stillPending.length + ' mục chưa hoàn thành.');
          }
        }
      } catch (error) {
        if (error.code === 'NETWORK_OR_CORS' || error.code === 'AUTH') throw error;
        row.errors.push(error.message);
        emit('bad', ' ! Bỏ qua lớp: ' + error.message);
      }
      report.classes.push(row);
    }
    report.calls = calls;
    report.finishedAt = new Date().toISOString();
    return report;
  }

  return {
    login, forget, hasSession: () => !!token && Date.now() + 10000 < expiresAt,
    classes, scan, run,
  };
}
