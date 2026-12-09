'use strict';
/* Mock LMS API de test lms-autotick (khong goi mang ra ngoai) */

const http = require('http');

const GUID = (n) => `${String(n).padStart(8, '0')}-1111-2222-3333-444444444444`;

function buildState() {
  const c1 = GUID(1), c2 = GUID(2);
  const state = {
    classes: [
      { id: c1, code: 'ANT1100', title: 'Nhung nguyen ly co ban cua CN Mac-Lenin' },
      { id: c2, code: 'INT2204', title: 'Cau truc du lieu va giai thuat' },
    ],
    classUsers: {
      [c1]: { id: GUID(101), classId: c1 },
      [c2]: { id: GUID(102), classId: c2 },
    },
    // classContentId -> { classId, title, isFolder, parentId }
    contents: {},
    learnings: {}, // classUserId -> { classContentId: record }
    nextId: 900,
    calls: [],
    // item nay server tu choi (gia lap bai thi chua lam bai)
    lockedId: GUID(555),
    users: {
      sv001: 'pass123',
    },
    validRefresh: 'rt-valid-1',
    issuedCount: 0,
  };

  const add = (classId, id, title, opts = {}) => {
    state.contents[id] = Object.assign({ classId, title, isFolder: !!opts.isFolder, parentId: opts.parentId || null, orderNum: opts.orderNum || 0 }, opts.extra || {});
  };

  // lop 1: 1 folder long 2 item + 2 item le
  add(c1, GUID(11), 'DE CUONG MON HOC');
  add(c1, GUID(12), 'Chuong 1', { isFolder: true });
  add(c1, GUID(13), 'Bai giang 1.1', { parentId: GUID(12) });
  add(c1, GUID(14), 'Bai giang 1.2', { parentId: GUID(12) });
  add(c1, GUID(15), 'KHDH');
  add(c1, GUID(16), 'Folder rong', { isFolder: true });
  // lop 2: 3 item, 1 cai da xong san
  add(c2, GUID(21), 'Slide tong quan');
  add(c2, GUID(22), 'Bai tap tuan 1');
  add(c2, state.lockedId, 'Bai thi giua ky');

  state.learnings[GUID(101)] = {
    [GUID(13)]: { id: GUID(301), classUserId: GUID(101), classContentId: GUID(13), isFinish: true, isPassed: true, learnTime: 120 },
  };
  state.learnings[GUID(102)] = {};

  return state;
}

function hasClass(state, classId, contentId) {
  const cu = Object.values(state.classUsers).find((u) => u.classId === classId);
  const c = state.contents[contentId];
  return { cu, c };
}

function createServer(state) {
  return http.createServer((req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST' && url.pathname === '/dhqg.authentication.api/connect/token') {
        const params = new URLSearchParams(body);
        const grant = params.get('grant_type');
        const makeJwt = (sub, expOffsetSec = 3600) => 'h.' + Buffer.from(JSON.stringify({
          sub,
          email: `${sub}@vnu.edu.vn`,
          exp: Math.floor(Date.now() / 1000) + expOffsetSec,
        })).toString('base64').replace(/=/g, '') + '.s';

        if (grant === 'password') {
          const u = params.get('username');
          const pw = params.get('password');
          if (!state.users[u] || state.users[u] !== pw) {
            return send(400, { error: 'invalid_grant', error_description: 'AUTHENTICATION_COMMON_ACCOUNTNOTFOUND1' });
          }
          state.issuedCount++;
          return send(200, {
            access_token: makeJwt(u),
            refresh_token: state.validRefresh,
            expires_in: 3600,
            token_type: 'Bearer',
          });
        }
        if (grant === 'refresh_token') {
          if (params.get('refresh_token') !== state.validRefresh) {
            return send(400, { error: 'invalid_grant' });
          }
          state.issuedCount++;
          return send(200, {
            access_token: makeJwt('sv001'),
            refresh_token: state.validRefresh,
            expires_in: 3600,
            token_type: 'Bearer',
          });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }

      const p = url.pathname.replace(/^\/api\/v1/, '');
      state.calls.push({ method: req.method, path: p, body });

      const auth = req.headers['authorization'] || '';
      if (!auth.startsWith('Bearer ')) return send(401, { status: false, message: 'no auth' });
      const token = auth.slice(7);
      if (token === 'expired') return send(401, { status: false, message: 'expired' });

      if (req.method === 'POST' && p === '/LmsClass/search') {
        return send(200, { status: true, data: state.classes, metaData: { totalRecord: state.classes.length } });
      }
      if (req.method === 'GET' && p === '/LmsClass/FeGetClassList') {
        return send(200, { status: true, data: state.classes });
      }
      let m = p.match(/^\/LmsClass\/FrUserJoinClassNew\/(.+)$/);
      if (req.method === 'GET' && m) {
        const classId = m[1];
        const cu = Object.values(state.classUsers).find((u) => u.classId === classId);
        if (!cu) return send(200, { status: false, code: 'INTERNAL_ERROR', data: null });
        const ls = Object.values(state.learnings[cu.id] || {});
        return send(200, { status: true, data: { id: cu.id, classId, lmsClassUserLearning: ls } });
      }
      m = p.match(/^\/LmsClassContent\/frGetByClassId\/(.+)$/);
      if (req.method === 'GET' && m) {
        // co tinh tra ve TOAN BO noi dung cua moi lop (giong server that)
        const all = Object.entries(state.contents).map(([id, c]) => Object.assign({ id, isFolder: false, parentId: null }, c));
        return send(200, { status: true, data: all });
      }
      if (req.method === 'POST' && p === '/LmsClassUserLearning') {
        let b;
        try { b = JSON.parse(body || '{}'); } catch (e) { return send(400, { status: false }); }
        const cu = Object.values(state.classUsers).find((u) => u.id === b.classUserId);
        if (!cu) {
          return send(200, { status: false, code: 'INTERNAL_ERROR_1', exception: { innerException: { Message: 'The INSERT statement conflicted with the FOREIGN KEY constraint' } } });
        }
        const c = state.contents[b.classContentId];
        if (!c) return send(200, { status: false, code: 'NOT_FOUND' });
        if (c.classId !== cu.classId) {
          return send(200, { status: false, code: 'CROSS_CLASS', exception: { Message: 'content khong thuoc lop' } });
        }
        if (b.classContentId === state.lockedId) {
          return send(200, { status: false, code: 'EXAM_REQUIRED', exception: { Message: 'bai thi phai lam bai truoc' } });
        }
        const store = (state.learnings[cu.id] = state.learnings[cu.id] || {});
        const old = store[b.classContentId] || {};
        store[b.classContentId] = Object.assign({}, old, b, {
          id: old.id || `id-${state.nextId++}`,
          isFinish: b.isFinish === true || b.isFinish === 1,
        });
        return send(200, { status: true, data: store[b.classContentId] });
      }
      if (req.method === 'PUT' && p === '/LmsClassContent/ConfirmContent') {
        return send(200, { status: false, data: null });
      }
      send(404, { status: false, message: 'not found ' + p });
    });
  });
}

module.exports = { createServer, buildState, GUID };
