const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

function setup(respond) {
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/mail/mail_api'), 'utf8'), {
    module,
    require: () => ({ rsJsonApiRequest: async (path, data) => { calls.push({ path, data }); return respond(path, data); } }),
  });
  return { api: module.exports, calls };
}

test('mail reads reject unsuccessful and malformed responses', async () => {
  for (const response of [{ status: 0, body: {} }, { status: 200, body: { retval: false } }, { status: 200, body: { retval: true } }, { status: 200, body: { retval: true, msg: [] } }]) {
    await assert.rejects(setup(() => response).api.readMessage('id'), /Could not load/);
  }
  const message = { msgId: 'id', msg: 'Body' };
  assert.equal(await setup(() => ({ status: 200, body: { retval: true, msg: message } })).api.readMessage('id'), message);
});

test('mail mutations require an actual acknowledgment', async () => {
  for (const response of [{ status: 0, body: { retval: true } }, { status: 200, body: { retval: false } }, { status: 200, body: {} }]) {
    const { api } = setup(() => response);
    assert.equal(await api.setStar('id', true), false);
    assert.equal(await api.setSpam('id', true), false);
    assert.equal(await api.markUnread('id', true), false);
    assert.equal(await api.saveDraft({}), false);
    assert.equal(await api.sendMessage({}), false);
  }
});

test('sending accepts Core boolean, count and tracking-id responses', async () => {
  for (const body of [{ retval: true }, { retval: 1 }, { trackingIds: ['id'] }]) {
    assert.equal(await setup(() => ({ status: 200, body })).api.sendMessage({}), true);
  }
});

test('delete stops after transport failure, but supports a message already in trash', async () => {
  const failed = setup(() => ({ status: 0, body: {} }));
  assert.equal(await failed.api.deleteMessage('id'), false);
  assert.equal(failed.calls.length, 1);
  const alreadyTrashed = setup((path) => ({ status: 200, body: { retval: path.endsWith('MessageDelete') } }));
  assert.equal(await alreadyTrashed.api.deleteMessage('id'), true);
  assert.equal(alreadyTrashed.calls.length, 2);
  assert.equal(alreadyTrashed.calls[1].data.msgId, 'id');
});
