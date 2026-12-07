const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const mithril = require('../app/mithril');

function setup(search = '') {
  const timers = new Map();
  const routes = [];
  const requests = [];
  let cancelled = 0;
  let nextTimer = 0;
  const rs = {
    loginKey: { isVerified: false },
    setKeys(username, passwd, url, isVerified = true) { rs.loginKey = { username, passwd, url, isVerified }; },
    logon(headers, authError, error, success) {
      requests.push({ headers, authError, error, success });
      return () => { cancelled++; };
    },
  };
  const m = Object.assign((...args) => mithril(...args), {
    redraw() {}, route: { set: (route) => routes.push(route) },
  });
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/login'), 'utf8'), {
    module, URL, URLSearchParams, btoa,
    window: { location: { search, protocol: 'https:', host: 'node.example', pathname: '/index.html', hash: '' }, history: { replaceState() {} } },
    setTimeout: (callback) => { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: (id) => timers.delete(id),
    require: (name) => ({ mithril: m, rswebui: rs, icon: () => null, brand_logo: '' })[name],
  });
  const component = module.exports();
  component.oninit();
  const find = (predicate, node = component.view()) => {
    if (!node) return undefined;
    if (Array.isArray(node)) return node.map((child) => find(predicate, child)).find(Boolean);
    if (predicate(node)) return node;
    return find(predicate, node.children || []);
  };
  const submit = () => component.view().attrs.onsubmit({ preventDefault() {} });
  const pending = () => component.view().attrs['aria-busy'] === 'true';
  const error = () => find((node) => node.tag === 'p' && node.attrs?.id === 'error').children[0]?.children;
  return { component, submit, pending, error, rs, timers, routes, requests, cancelled: () => cancelled };
}

test('duplicate login submits are ignored until the handshake settles', () => {
  const fixture = setup();
  fixture.submit();
  fixture.submit();
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.pending(), true);
  fixture.requests[0].success();
  assert.equal(fixture.pending(), false);
  assert.equal(fixture.rs.loginKey.isVerified, true);
  assert.equal(fixture.timers.size, 0);
  assert.deepEqual(fixture.routes, ['/home']);
  fixture.component.onremove();
  assert.equal(fixture.cancelled(), 0);
});

test('authentication and network errors settle visibly and allow manual retry', () => {
  for (const kind of ['authError', 'error']) {
    const fixture = setup();
    fixture.submit();
    fixture.requests[0][kind]('Could not connect');
    assert.equal(fixture.pending(), false);
    assert.equal(fixture.error(), 'Could not connect');
    assert.equal(fixture.cancelled(), 1);
    assert.equal(fixture.timers.size, 0);
    fixture.submit();
    assert.equal(fixture.requests.length, 2);
    assert.equal(fixture.pending(), true);
    fixture.component.onremove();
  }
});

test('a stalled login times out and cancels its stream', () => {
  const fixture = setup();
  fixture.submit();
  [...fixture.timers.values()][0]();
  assert.equal(fixture.pending(), false);
  assert.match(fixture.error(), /did not respond/);
  assert.equal(fixture.cancelled(), 1);
});

test('removed login forms cannot authenticate or route after a late response', () => {
  const fixture = setup();
  fixture.submit();
  fixture.component.onremove();
  fixture.requests[0].success();
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.rs.loginKey.isVerified, false);
  assert.equal(fixture.routes.length, 0);
  assert.equal(fixture.timers.size, 0);
});

test('invalid node URLs fail before credentials are sent', () => {
  for (const url of ['file:///private', 'javascript:alert(1)', 'https://user:password@node.example', 'https://node.example?secret=1']) {
    const fixture = setup('?Url=' + encodeURIComponent(url));
    fixture.submit();
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.pending(), false);
    assert.match(fixture.error(), /HTTP or HTTPS/);
  }
});
