const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

function setup() {
  const timers = new Map();
  const errors = [];
  let sequence = 0;
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/background_task'), 'utf8'), {
    module,
    setTimeout: (callback, delay) => { timers.set(++sequence, { callback, delay }); return sequence; },
    clearTimeout: (id) => timers.delete(id),
    console: { error: (...args) => errors.push(args) },
  });
  const tick = async () => {
    assert.equal(timers.size, 1);
    const [id, { callback }] = [...timers][0];
    timers.delete(id);
    await callback();
  };
  return { start: module.exports, timers, errors, tick };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('polling runs immediately, waits for completion, then waits the full interval', async () => {
  const fixture = setup();
  let finish;
  let calls = 0;
  const stop = fixture.start(() => { calls++; return new Promise((resolve) => { finish = resolve; }); }, 1000, () => true);
  assert.equal(calls, 1);
  assert.equal(fixture.timers.size, 0);
  finish();
  await flush();
  assert.equal([...fixture.timers.values()][0].delay, 1000);
  stop();
  assert.equal(fixture.timers.size, 0);
});

test('removing a component cancels its pending timer permanently', async () => {
  const fixture = setup();
  let calls = 0;
  const stop = fixture.start(() => calls++, 1000, () => true);
  await flush();
  stop();
  stop();
  assert.equal(fixture.timers.size, 0);
  assert.equal(calls, 1);
});

test('removing a component during a request cannot restart its poll', async () => {
  const fixture = setup();
  let finish;
  const stop = fixture.start(() => new Promise((resolve) => { finish = resolve; }), 1000, () => true);
  stop();
  finish();
  await flush();
  assert.equal(fixture.timers.size, 0);
});

test('out-of-scope tasks never run and leaving the scope stops future work', async () => {
  const fixture = setup();
  let calls = 0;
  fixture.start(() => calls++, 1000, () => false);
  await flush();
  assert.equal(calls, 0);
  let active = true;
  fixture.start(() => calls++, 1000, () => active);
  await flush();
  active = false;
  await fixture.tick();
  assert.equal(calls, 1);
  assert.equal(fixture.timers.size, 0);
});

test('sync and async failures are reported and polling can recover', async () => {
  for (const fail of [() => { throw Error('Sync'); }, () => Promise.reject(Error('Async'))]) {
    const fixture = setup();
    const stop = fixture.start(fail, 1000, () => true);
    await flush();
    assert.equal(fixture.errors.length, 1);
    await fixture.tick();
    assert.equal(fixture.errors.length, 2);
    stop();
    assert.equal(fixture.timers.size, 0);
  }
});
