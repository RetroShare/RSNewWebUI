const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

function setup({ blocked = false } = {}) {
  const storage = new Map();
  const routes = [];
  const errors = [];
  let reloads = 0;
  let request;
  let clock = 0;
  const sessionStorage = {
    getItem(key) { if (blocked) throw Error('Blocked'); return storage.get(key) ?? null; },
    setItem(key, value) { if (blocked) throw Error('Blocked'); storage.set(key, value); },
    removeItem(key) { if (blocked) throw Error('Blocked'); storage.delete(key); },
  };
  const modules = {
    mithril: { request: (options) => request(options), route: { set: (...args) => routes.push(args) } },
    event_stream: require('../app/event_stream'),
    background_task: require('../app/background_task'),
  };
  const context = vm.createContext({
    console: { error: (...args) => errors.push(args), warn() {} },
    sessionStorage, performance: { now: () => clock },
    setTimeout, clearTimeout, btoa, window: { location: { reload: () => { reloads++; } } },
    require: (name) => modules[name],
  });
  const load = (name) => {
    context.module = { exports: {} };
    vm.runInContext(`(function() { ${readFileSync(require.resolve('../app/' + name), 'utf8')} })()`, context);
    return context.module.exports;
  };
  modules.session_storage = load('session_storage');
  const rs = load('rswebui');
  return {
    rs, storage, routes, errors, window: context.window,
    request: (handler) => { request = handler; },
    advance: (ms) => { clock += ms; },
    reloads: () => reloads,
  };
}

test('blocked storage cannot prevent startup, login or logout', () => {
  const { rs, routes } = setup({ blocked: true });
  assert.equal(rs.loginKey.isVerified, false);
  rs.setKeys('webui', 'secret');
  assert.equal(rs.loginKey.isVerified, true);
  rs.logout();
  assert.equal(rs.loginKey.passwd, '');
  assert.equal(routes[0][0], '/');
});

test('logout erases credentials and shared data, then reloads to drop feature caches', () => {
  const { rs, storage, reloads } = setup();
  rs.setKeys('webui', 'secret');
  rs.userList.userMap.private = { name: 'Private' };
  rs.userList.users.push('private');
  rs.events[15].messages.private = ['Secret'];
  assert.equal(storage.get('rs_passwd'), 'secret');
  rs.logout();
  for (const key of ['rs_passwd', 'rs_username', 'rs_isVerified']) assert.equal(storage.has(key), false);
  assert.equal(Object.keys(rs.userList.userMap).length, 0);
  assert.equal(rs.userList.users.length, 0);
  assert.equal(Object.keys(rs.events[15].messages).length, 0);
  assert.equal(reloads(), 1);
});

test('stale successes cannot expose an old body to callbacks or promise consumers', async () => {
  const fixture = setup();
  let resolve;
  fixture.request(() => new Promise((done) => { resolve = done; }));
  fixture.rs.setKeys('first', 'secret');
  const callbacks = [];
  const pending = fixture.rs.rsJsonApiRequest('/private', {}, (...args) => callbacks.push(args));
  fixture.rs.logout();
  fixture.rs.setKeys('second', 'other');
  resolve({ status: 200, body: { private: 'First session' } });
  const result = await pending;
  assert.equal(result.stale, true);
  assert.equal(Object.keys(result.body).length, 0);
  assert.equal(callbacks.length, 1);
  assert.equal(callbacks[0][1], false);
  assert.equal(callbacks[0][0], result);
  assert.equal(fixture.rs.apiStats.pending, 0);
});

test('old auth failures cannot expire a new session or change connection health', async () => {
  const fixture = setup();
  let resolve;
  fixture.request(() => new Promise((done) => { resolve = done; }));
  fixture.rs.setKeys('first', 'secret');
  const pending = fixture.rs.rsJsonApiRequest('/private');
  fixture.rs.setKeys('second', 'other');
  resolve({ status: 401, body: {} });
  assert.equal((await pending).stale, true);
  assert.equal(fixture.rs.loginKey.isVerified, true);
  assert.equal(fixture.rs.connectionState.status, true);
});

test('malformed JSON settles once, preserves HTTP health and reports a failure', async () => {
  const fixture = setup();
  fixture.request((options) => {
    try { options.extract({ status: 200, responseText: '{broken' }); }
    catch (error) { return Promise.reject(error); }
  });
  let count = 0;
  const result = await fixture.rs.rsJsonApiRequest('/broken', {}, (value, success) => {
    count++;
    assert.equal(value.status, 200);
    assert.equal(success, false);
  });
  assert.equal(result.status, 200);
  assert.equal(count, 1);
  assert.equal(fixture.rs.connectionState.status, true);
  assert.equal(fixture.rs.apiStats.pending, 0);
  assert.equal(fixture.errors.length, 1);
});

test('timeouts preserve connection state while genuine network errors mark it down', async () => {
  const fixture = setup();
  fixture.request(() => { fixture.advance(100); return Promise.reject(Error('Timeout')); });
  const result = await fixture.rs.rsJsonApiRequest('/slow', {}, () => {}, true, {}, JSON.parse, JSON.stringify, null, { timeout: 100 });
  assert.equal(result.timedOut, true);
  assert.equal(fixture.rs.connectionState.status, true);
  fixture.request(() => Promise.reject(Error('Disconnected')));
  await fixture.rs.rsJsonApiRequest('/offline');
  assert.equal(fixture.rs.connectionState.status, false);
});

test('a non-JSON auth rejection expires and clears the current credentials', async () => {
  const fixture = setup();
  fixture.rs.setKeys('webui', 'secret');
  fixture.request((options) => Promise.resolve(options.extract({ status: 403, responseText: '<h1>Forbidden</h1>' })));
  await fixture.rs.rsJsonApiRequest('/protected');
  assert.equal(fixture.rs.loginKey.isVerified, false);
  assert.equal(fixture.storage.has('rs_passwd'), false);
  assert.equal(fixture.rs.loginKey.passwd, '');
  assert.equal(fixture.routes[0][0], '/');
  assert.equal(fixture.reloads(), 1);
});

test('callbacks run once, callback errors are reported and caller headers are not mutated', async () => {
  const fixture = setup();
  const headers = Object.freeze({ 'X-Test': 'test' });
  fixture.rs.setKeys('webui', 'secret');
  fixture.request((options) => {
    assert.ok(options.headers.Authorization.startsWith('Basic '));
    return Promise.resolve({ status: 200, body: { retval: true } });
  });
  let count = 0;
  const result = await fixture.rs.rsJsonApiRequest('/ok', {}, () => { count++; throw Error('Callback failed'); }, true, headers);
  assert.equal(result.status, 200);
  assert.equal(count, 1);
  assert.equal(fixture.errors.length, 1);
  assert.equal(fixture.rs.apiStats.pending, 0);
});

test('cancelling an older logon cannot abort the current event stream', () => {
  const fixture = setup();
  const streams = [];
  fixture.window.XMLHttpRequest = class {
    constructor() { this.aborted = 0; streams.push(this); }
    open() {}
    setRequestHeader() {}
    send() {}
    abort() { this.aborted++; }
  };
  const noop = () => {};
  const cancelFirst = fixture.rs.logon({}, noop, noop, noop);
  const cancelSecond = fixture.rs.logon({}, noop, noop, noop);
  assert.equal(streams[0].aborted, 1);
  cancelFirst();
  assert.equal(streams[1].aborted, 0);
  cancelSecond();
  assert.equal(streams[1].aborted, 1);
});
