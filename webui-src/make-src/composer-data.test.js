const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolveRecipients, draftInfo } = require('../app/mail/composer_data');

function fields() {
  return Object.fromEntries(['to', 'cc', 'bcc'].map((kind) => [kind, { inputVal: '', sendList: [] }]));
}

test('typed recipients resolve by name or id without duplicates or input mutation', () => {
  const input = fields();
  const alice = { mGroupId: 'alice-id', mGroupName: 'Alice' };
  input.to.sendList = [alice]; input.to.inputVal = ' ALICE ';
  input.cc.inputVal = 'alice-id'; input.bcc.inputVal = 'manual-id';
  const result = resolveRecipients(input, [alice]);
  assert.deepEqual(result.to, [alice]);
  assert.deepEqual(result.cc, [alice]);
  assert.equal(result.bcc[0].mGroupId, 'manual-id');
  assert.equal(input.to.inputVal, ' ALICE ');
});

test('recipient limits include typed values, not just selected chips', () => {
  const input = fields();
  input.to.sendList = Array.from({ length: 20 }, (_, i) => ({ mGroupId: 'id-' + i }));
  input.cc.inputVal = 'manual-id';
  assert.throws(() => resolveRecipients(input, []), /no more than 20/);
  assert.equal(input.cc.inputVal, 'manual-id');
});

test('unfinished short recipient text is not silently discarded', () => {
  const input = fields(); input.to.inputVal = 'Al';
  assert.throws(() => resolveRecipients(input, []), /Choose a recipient/);
});

test('draft payloads retain To, Cc, Bcc and HTML with explicit address modes', () => {
  const input = fields();
  input.to.inputVal = 'to-id-1'; input.cc.inputVal = 'cc-id-2'; input.bcc.inputVal = 'bcc-id-3';
  const draft = draftInfo({ identity: 'sender', subject: 'Subject', html: '<b>Draft</b>', recipients: resolveRecipients(input, []), timestamp: 123 });
  assert.deepEqual(draft.destinations.map((item) => item._mode), [1, 2, 3]);
  assert.deepEqual(draft.destinations.map((item) => item._addr_string), ['to-id-1', 'cc-id-2', 'bcc-id-3']);
  assert.equal(draft.from._addr_string, 'sender');
  assert.equal(draft.msg, '<b>Draft</b>');
  assert.equal(draft.ts, 123);
  assert.deepEqual(draft.files, []);
});

test('native attachment references are retained in saved drafts', () => {
  const input = fields();
  const attachments = [{ fname: 'document.pdf', hash: 'a'.repeat(40), size: { xstr64: '123' } }];
  const draft = draftInfo({ identity: 'sender', html: 'Body', recipients: resolveRecipients(input, []), attachments });
  assert.deepEqual(draft.files, attachments);
  assert.equal(draft.count, 1);
});
