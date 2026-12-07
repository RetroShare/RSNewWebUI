const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const info = (hash) => ({ hash, size: { xint64: 1 }, transfered: { xint64: 0 }, peers: [] });

function setup() {
  const calls = [];
  let response = async (path, data) => ({ status: 200, body: path === '/list' ? { hashs: ['new'] } : { retval: true, info: info(data.hash) } });
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/files/transfer_state'), 'utf8'), {
    module,
    require: (name) => name === 'mithril' ? { redraw() {} } : {
      rsJsonApiRequest: async (path, data) => { calls.push({ path, data }); return response(path, data); },
    },
  });
  return { create: module.exports.createTransferState, calls, respond: (handler) => { response = handler; } };
}

test('same-length transfer replacements reconcile membership and remove metadata', async () => {
  const fixture = setup();
  const removed = [];
  const state = fixture.create({ listPath: '/list', hintFlags: 16, removeExtra: (hash) => removed.push(hash) });
  const reference = state.statusMap;
  state.hashes = ['old']; state.statusMap.old = {};
  assert.equal(await state.loadStatus(), true);
  assert.deepEqual(Object.keys(state.statusMap), ['new']);
  assert.equal(state.statusMap, reference);
  assert.deepEqual(removed, ['old']);
  assert.equal(fixture.calls[1].data.hash, 'new');
});

test('failed and invalid transfer lists retain last good rows and allow retry', async () => {
  const fixture = setup();
  const state = fixture.create({ listPath: '/list', hintFlags: 32 });
  await state.loadStatus();
  for (const result of [{ status: 0, body: {} }, { status: 200, body: {} }, { status: 200, body: { hashs: [null] } }]) {
    fixture.respond(async () => result);
    assert.equal(await state.loadStatus(), false);
    assert.deepEqual(Object.keys(state.statusMap), ['new']);
    assert.ok(state.error);
    assert.equal(state.loading, false);
  }
  fixture.respond(async () => ({ status: 200, body: { hashs: [] } }));
  assert.equal(await state.loadStatus(), true);
  assert.equal(state.error, '');
  assert.deepEqual(Object.keys(state.statusMap), []);
});

test('refreshes coalesce and remain pending until extra metadata finishes', async () => {
  const fixture = setup();
  let finish;
  const extra = new Promise((resolve) => { finish = resolve; });
  const state = fixture.create({ listPath: '/list', hintFlags: 16, loadExtra: () => extra });
  const first = state.loadStatus();
  assert.equal(state.loadStatus(), first);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.loading, true);
  assert.equal(fixture.calls.filter(({ path }) => path === '/list').length, 1);
  finish(); await first;
  assert.equal(state.loading, false);
});

test('file refresh concurrency is bounded and filters survive refresh', async () => {
  const fixture = setup();
  let active = 0; let peak = 0;
  fixture.respond(async (path, data) => {
    if (path === '/list') return { status: 200, body: { hashs: Array.from({ length: 20 }, (_, i) => String(i)) } };
    active++; peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve)); active--;
    return { status: 200, body: { retval: true, info: info(data.hash) } };
  });
  const state = fixture.create({ listPath: '/list', hintFlags: 16 });
  state.statusMap['0'] = { isSearched: false };
  await state.loadStatus();
  assert.equal(peak, 3);
  assert.equal(state.statusMap['0'].isSearched, false);
  assert.equal(Object.keys(state.statusMap).length, 20);
});

test('one failed detail keeps cached data while other files still refresh', async () => {
  const fixture = setup();
  fixture.respond(async (path, data) => path === '/list'
    ? { status: 200, body: { hashs: ['old', 'new'] } }
    : data.hash === 'old' ? { status: 500, body: {} } : { status: 200, body: { retval: true, info: info(data.hash) } });
  const state = fixture.create({ listPath: '/list', hintFlags: 32 });
  const cached = state.statusMap.old = { isSearched: false };
  assert.equal(await state.loadStatus(), false);
  assert.equal(state.statusMap.old, cached);
  assert.ok(state.statusMap.new);
  assert.ok(state.error);
});

test('malformed details never replace a usable cached transfer', async () => {
  const fixture = setup();
  const state = fixture.create({ listPath: '/list', hintFlags: 16 });
  await state.loadStatus();
  const cached = state.statusMap.new;
  fixture.respond(async (path) => ({ status: 200, body: path === '/list' ? { hashs: ['new'] } : { retval: true, info: {} } }));
  assert.equal(await state.loadStatus(), false);
  assert.equal(state.statusMap.new, cached);
});

test('wrapped string byte counts normalize for the existing file renderer', async () => {
  const fixture = setup();
  fixture.respond(async (path) => ({ status: 200, body: path === '/list' ? { hashs: ['new'] }
    : { retval: true, info: { size: { xstr64: '1234' }, transfered: { xstr64: '12' }, peers: [] } } }));
  const state = fixture.create({ listPath: '/list', hintFlags: 16 });
  assert.equal(await state.loadStatus(), true);
  assert.equal(state.statusMap.new.size.xint64, 1234);
  assert.equal(state.statusMap.new.transfered.xint64, 12);
});

function downloadRequests(respond) {
  const calls = [], notices = [];
  let closed = 0;
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/files/files_downloads'), 'utf8'), {
    module, URL, console,
    require: (name) => ({
      mithril: { redraw() {} },
      rswebui: { rsJsonApiRequest: (path, body) => { calls.push({ path, body }); return respond(path, body); } },
      'files/files_util': { RS_FILE_REQ_ANONYMOUS_ROUTING: 64 },
      'files/transfer_state': { createTransferState: () => ({ statusMap: {} }), requestTransfer() {} },
      widgets: { closePopupMessage: () => { closed++; } }, icon() {},
      toast: Object.fromEntries(['info', 'success', 'error'].map((kind) => [kind, (message) => notices.push({ kind, message })])),
    })[name],
  });
  return { add: module.exports.addFile, calls, notices, closed: () => closed };
}

const FILE_LINK = 'retroshare://file?name=file.txt&size=12&hash=0123456789012345678901234567890123456789';

test('failed file requests never close the dialog or announce success', async () => {
  for (const response of [{ status: 0, body: {} }, { status: 200, body: { retval: false } }]) {
    const fixture = downloadRequests(async () => response);
    assert.equal(await fixture.add(FILE_LINK), false);
    assert.equal(fixture.closed(), 0);
    assert.equal(fixture.notices.some((notice) => notice.kind === 'success'), false);
    assert.equal(fixture.notices[0].kind, 'error');
  }
});

test('duplicate pending file requests are blocked by hash and finish only on acknowledgment', async () => {
  let finish;
  const fixture = downloadRequests(() => new Promise((resolve) => { finish = resolve; }));
  const first = fixture.add(FILE_LINK);
  assert.equal(await fixture.add(FILE_LINK), false);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.closed(), 0);
  finish({ status: 200, body: { retval: true } });
  assert.equal(await first, true);
  assert.equal(fixture.closed(), 1);
  assert.equal(fixture.notices[0].kind, 'success');
});

test('invalid file links fail before any API write', async () => {
  const fixture = downloadRequests(() => assert.fail('Invalid link sent'));
  for (const link of ['javascript:alert(1)', FILE_LINK.replace('://file?', '://message?'), FILE_LINK.replace('size=12', 'size=-1'), FILE_LINK.replace('hash=0123', 'hash=invalid')]) {
    assert.equal(await fixture.add(link), false);
  }
  assert.equal(fixture.calls.length, 0);
});
