'use strict';
/* npm test - kiem tra logic tick voi mock API */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer, buildState, GUID } = require('./mock');
const tick = require('../tick');

let pass = 0, fail = 0;
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { pass++; console.log('  PASS  ' + name); })
    .catch((e) => { fail++; console.log('  FAIL  ' + name + '\n        ' + (e && e.message)); });
}

const fakeToken = 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, email: 'test@vnu.edu.vn' })).toString('base64').replace(/=/g, '') + '.s';

(async () => {
  const state = buildState();
  const server = createServer(state);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const mk = (o) => tick.makeCtx(Object.assign({ base, token: fakeToken }, o));

  console.log('\n== 1. doc danh sach lop');
  let classes;
  await t('lay duoc 2 lop tu LmsClass/search', async () => {
    classes = await tick.listClasses(mk());
    assert.strictEqual(classes.length, 2);
    assert.strictEqual(classes[0].code, 'ANT1100');
  });
  await t('khong trung lap khi ca 2 endpoint deu co du lieu', async () => {
    const cs = await tick.listClasses(mk());
    assert.strictEqual(new Set(cs.map((c) => c.id)).size, cs.length);
  });

  console.log('\n== 2. doc cau truc noi dung + tien do');
  let scanned;
  await t('lay classUserId dung lop', async () => {
    const d = await tick.classDetail(mk(), GUID(1));
    assert.strictEqual(d.classUserId, GUID(101));
    assert.strictEqual(d.byContent.size, 1);
  });
  await t('cay noi dung: folder long item, bo folder rong, dung 4 item lop 1', async () => {
    const items = await tick.fetchContents(mk(), GUID(1));
    const leaves = items.filter((x) => x.isLeaf);
    assert.strictEqual(leaves.length, 4, 'phai co 4 item la (2 item trong folder + 2 item le)');
    const nested = leaves.find((x) => x.node.id === GUID(13));
    assert.ok(nested.path.includes('Chuong 1'), 'path phai co ten folder cha: ' + nested.path);
    assert.ok(!items.some((x) => x.node.id === GUID(16)), 'folder rong khong phai item de tick');
  });
  await t('LOC THEO classId: khong lay noi dung cua lop khac', async () => {
    const items = await tick.fetchContents(mk(), GUID(1));
    const ids = new Set(items.map((x) => x.node.id));
    assert.ok(!ids.has(GUID(21)), 'khong duoc thay item cua lop 2');
    assert.strictEqual(ids.size, 4, 'lop 1 co 4 item la');
  });

  console.log('\n== 3. dry-run khong duoc ghi gi');
  await t('dry-run: bao 3 item can tick, server khong nhan lenh ghi nao', async () => {
    state.calls.length = 0;
    const rpt = await tick.run({ base, token: fakeToken, class: GUID(1), dryRun: true, time: 60 });
    const writes = state.calls.filter((c) => c.method === 'POST' && c.path === '/LmsClassUserLearning');
    assert.strictEqual(writes.length, 0, 'dry-run khong duoc POST');
    assert.strictEqual(rpt.skipped, 3);
  });

  console.log('\n== 4. chay that');
  let rpt;
  await t('tick duoc 3 item lop 1, item da xong khong tick lai', async () => {
    state.calls.length = 0;
    rpt = await tick.run({ base, token: fakeToken, class: GUID(1), time: 60, concurrency: 2 });
    assert.strictEqual(rpt.ok, 3, 'phai tick 3 item: ' + JSON.stringify(rpt.classes[0].errors));
    assert.strictEqual(rpt.fail, 0);
    const writes = state.calls.filter((c) => c.method === 'POST' && c.path === '/LmsClassUserLearning');
    assert.strictEqual(writes.length, 3, 'chi 3 lan ghi, khong ghi lai item da xong');
  });
  await t('server that su ghi nhan (kiem tra lai tu API)', async () => {
    const d = await tick.classDetail(mk(), GUID(1));
    const doneIds = [...d.byContent.values()].filter((r) => tick.isDone(r)).map((r) => r.classContentId);
    assert.strictEqual(doneIds.length, 4, '4/4 item lop 1 phai xong');
  });
  await t('lan 2 chay lai: khong con gi de tick', async () => {
    const r2 = await tick.run({ base, token: fakeToken, class: GUID(1) });
    assert.strictEqual(r2.ok, 0);
    assert.strictEqual(r2.classes[0].alreadyDone, 4);
  });
  await t('learnTime duoc gui len va khong lam giam tien do cu', async () => {
    const rec = state.learnings[GUID(101)][GUID(13)];
    assert.strictEqual(rec.learnTime, 120, 'item cu 120s khong bi ghi de xuong thap hon');
    const rec2 = state.learnings[GUID(101)][GUID(11)];
    assert.strictEqual(rec2.learnTime, 60);
    assert.strictEqual(rec2.isPassed, true);
  });
  await t('force=true cho phep ghi de learnTime cho ca item da xong', async () => {
    const rForce = await tick.run({ base, token: fakeToken, class: GUID(1), time: 300, force: true });
    assert.strictEqual(rForce.ok, 4, 'phai ghi de ca 4/4 item da xong');
    assert.strictEqual(state.learnings[GUID(101)][GUID(11)].learnTime, 300);
    assert.strictEqual(state.learnings[GUID(101)][GUID(13)].learnTime, 300);
  });
  await t('random learnTime trong khoang min-max (time string va timeMin/timeMax)', async () => {
    assert.deepStrictEqual(tick.parseTimeRange({ time: 60 }), { min: 60, max: 60, isRange: false });
    assert.deepStrictEqual(tick.parseTimeRange({ time: '180-60' }), { min: 60, max: 180, isRange: true });
    assert.deepStrictEqual(tick.parseTimeRange({ timeMin: 90, timeMax: 150 }), { min: 90, max: 150, isRange: true });
    for (let i = 0; i < 20; i++) {
      const v = tick.pickLearnTime({ time: '120-240' });
      assert.ok(Number.isInteger(v) && v >= 120 && v <= 240, 'out of range: ' + v);
    }
    const rRand = await tick.run({ base, token: fakeToken, class: GUID(1), time: '400-500', force: true });
    assert.strictEqual(rRand.ok, 4);
    for (const it of rRand.classes[0].items) {
      assert.ok(it.learnTime >= 400 && it.learnTime <= 500, 'item learnTime out of range: ' + it.learnTime);
    }
  });

  console.log('\n== 5. truong hop server tu choi');
  await t('bai thi bi tu choi -> bao loi, khong bao thanh cong', async () => {
    const r = await tick.run({ base, token: fakeToken, class: GUID(2), concurrency: 2 });
    assert.strictEqual(r.classes[0].total, 3);
    assert.strictEqual(r.ok, 2, '2 item thuong phai tick duoc');
    assert.strictEqual(r.fail, 1, 'bai thi phai tinh la loi');
    const bad = r.classes[0].items.find((i) => i.result === 'fail');
    assert.ok(bad.path.includes('Bai thi'), 'dung item bi tu choi');
    assert.ok(/EXAM_REQUIRED|lam bai truoc/.test(bad.error), 'phai co ly do: ' + bad.error);
    assert.strictEqual(rpt.fail, 0);
  });
  await t('khong tick nham item lop khac', async () => {
    const d2 = await tick.classDetail(mk(), GUID(2));
    assert.strictEqual([...d2.byContent.values()].filter((r2) => tick.isDone(r2)).length, 2);
  });

  console.log('\n== 6. loi token / lop sai');
  const emptyAccounts = path.join(os.tmpdir(), `lms-autotick-empty-${process.pid}.json`);
  await t('token het han -> bao ro rang', async () => {
    let msg = '';
    try { await tick.run({ base, token: 'expired', accountsFile: emptyAccounts, class: 'all' }); } catch (e) { msg = e.message; }
    assert.ok(/401|het han/.test(msg), 'thong bao phai de hieu: ' + msg);
  });
  await t('thieu token -> bao ro rang', async () => {
    let msg = '';
    try { await tick.run({ base, token: '', accountsFile: emptyAccounts, class: 'all' }); } catch (e) { msg = e.message; }
    assert.ok(/token/i.test(msg), msg);
  });
  await t('classId dan thang van chay duoc', async () => {
    const r = await tick.run({ base, token: fakeToken, class: GUID(2) });
    assert.ok(Array.isArray(r.classes) && r.classes.length === 1);
  });
  await t('--only loc theo tu khoa', async () => {
    state.learnings[GUID(102)][GUID('21')] = undefined; delete state.learnings[GUID(102)][GUID(21)];
    const r = await tick.run({ base, token: fakeToken, class: GUID(2), only: 'slide' });
    assert.strictEqual(r.ok, 1, 'chi tick item co chu slide');
  });
  await t('classId tu URL cua portal', async () => {
    assert.strictEqual(tick.classIdFromUrl('https://lms.vnu.edu.vn/learn/lop-hoc-chi-tiet/' + GUID(1) + '?x=1'), GUID(1));
  });

  console.log('\n== 7. build record');
  await t('record giu id cu khi cap nhat (upsert)', async () => {
    const rec = tick.buildRecord(GUID(101), { id: GUID(11) }, { id: 'old-id', learnTime: 30, isFinish: false }, 60);
    assert.strictEqual(rec.id, 'old-id');
    assert.strictEqual(rec.isFinish, true);
    assert.strictEqual(rec.learnTime, 60);
    assert.strictEqual(rec.classContentId, GUID(11));
  });
  await t('isDone nhan ca true/1/"true"', async () => {
    assert.ok(tick.isDone({ isFinish: true }));
    assert.ok(tick.isDone({ isFinish: 1 }));
    assert.ok(!tick.isDone({ isFinish: false }));
    assert.ok(!tick.isDone(null));
  });

  console.log('\n== 8. dang nhap tai khoan & accounts.json');
  const tmpAccounts = path.join(os.tmpdir(), `lms-autotick-test-${process.pid}.json`);
  try { fs.unlinkSync(tmpAccounts); } catch (e) {}
  await t('loginWithPassword thanh cong voi tai khoan dung', async () => {
    const tok = await tick.loginWithPassword('sv001', 'pass123', { base });
    assert.ok(tok.accessToken);
    assert.strictEqual(tok.refreshToken, 'rt-valid-1');
  });
  await t('loginWithPassword bao loi khi sai mat khau', async () => {
    let msg = '';
    try { await tick.loginWithPassword('sv001', 'wrong', { base }); } catch (e) { msg = e.message; }
    assert.ok(/AUTHENTICATION_COMMON_ACCOUNTNOTFOUND1|that bai/.test(msg), msg);
  });
  await t('addOrUpdateAccount luu tai khoan va run() tu dong dung token tu accounts.json', async () => {
    const acc = await tick.addOrUpdateAccount({ username: 'sv001', password: 'pass123' }, { base, accountsFile: tmpAccounts });
    assert.strictEqual(acc.username, 'sv001');
    assert.strictEqual(acc.active, true);
    const r = await tick.run({ base, accountsFile: tmpAccounts, class: GUID(1), dryRun: true });
    assert.strictEqual(r.classes.length, 1);
  });
  await t('token het han trong accounts.json -> tu dong refresh/relogin khi goi resolveAuth', async () => {
    const store = tick.loadAccounts({ accountsFile: tmpAccounts });
    store.accounts[0].accessToken = 'expired';
    store.accounts[0].expiresAt = Date.now() - 10000;
    store.accounts[0].refreshToken = 'rt-bad'; // ep fallback sang relogin bang password
    tick.saveAccounts(store, { accountsFile: tmpAccounts });
    const before = state.issuedCount;
    const auth = await tick.resolveAuth({ base, accountsFile: tmpAccounts });
    assert.ok(auth.token && auth.token !== 'expired');
    assert.strictEqual(state.issuedCount, before + 1);
  });
  await t('Web API /api/accounts khong lam lo password va /api/scan nhan URL day du', async () => {
    const web = tick.serve({ port: 0, base, accountsFile: tmpAccounts });
    await new Promise((r) => web.on('listening', r));
    const webBase = `http://127.0.0.1:${web.address().port}`;
    try {
      const resAcc = await fetch(`${webBase}/api/accounts`);
      const jAcc = await resAcc.json();
      assert.strictEqual(jAcc.status, true);
      assert.strictEqual(jAcc.data.length, 1);
      assert.strictEqual(jAcc.data[0].password, undefined, 'khong duoc tra ve password');

      const resScan = await fetch(`${webBase}/api/scan`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ class: `https://lms.vnu.edu.vn/learn/lop-hoc-chi-tiet/${GUID(1)}` }),
      });
      const jScan = await resScan.json();
      assert.strictEqual(jScan.status, true);
      assert.strictEqual(jScan.data.length, 1);
      assert.strictEqual(jScan.data[0].id, GUID(1));
      assert.ok(Array.isArray(jScan.data[0].items), '/api/scan phai tra ve danh sach items chi tiet');
      assert.strictEqual(jScan.data[0].items.length, 4);
      const doneItem = jScan.data[0].items.find((x) => x.id === GUID(13));
      assert.ok(doneItem && doneItem.done === true && doneItem.learnedSeconds >= 400 && doneItem.learnedSeconds <= 500, 'item da xong phai co learnedSeconds trong [400..500]');
      const ti = tick.extractTimeInfo({ id: GUID(99), timeRequest: 900 }, { learnTime: 180 });
      assert.deepStrictEqual(ti.requiredTime, { value: 900, field: 'timeRequest' });
      assert.strictEqual(ti.learnedSeconds, 180);
    } finally {
      web.close();
    }
  });
  await t('removeAccount xoa tai khoan khoi accounts.json', async () => {
    tick.removeAccount('sv001', { accountsFile: tmpAccounts });
    const store = tick.loadAccounts({ accountsFile: tmpAccounts });
    assert.strictEqual(store.accounts.length, 0);
  });
  try { fs.unlinkSync(tmpAccounts); } catch (e) {}

  server.close();
  console.log(`\n== KET QUA: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
