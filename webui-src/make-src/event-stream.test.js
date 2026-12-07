const assert = require('node:assert/strict');
const { test } = require('node:test');
const createEventStream = require('../app/event_stream');

test('event framing preserves every character at every packet boundary', () => {
  const input = 'data: {"retval":{"errorNumber":0}}\n\ndata: {"event":{"text":"Hi 🌍"}}\n\n';
  const expected = ['{"retval":{"errorNumber":0}}', '{"event":{"text":"Hi 🌍"}}'];
  for (let boundary = 0; boundary <= input.length; boundary++) {
    const received = [];
    const stream = createEventStream((data) => received.push(data));
    stream.push(input.slice(0, boundary));
    stream.push(input.slice(boundary));
    assert.deepEqual(received, expected, `Boundary ${boundary}`);
    assert.equal(stream.hasPending, false);
  }
});

test('comments, CRLF and multiline data survive one-character chunks', () => {
  const input = ': heartbeat\r\n\r\nid: 3\r\ndata: {"event":\r\ndata:{"mType":15}}\r\n\r\n';
  const received = [];
  const stream = createEventStream((data) => received.push(JSON.parse(data)));
  for (const character of input) stream.push(character);
  assert.deepEqual(received, [{ event: { mType: 15 } }]);
  assert.equal(stream.hasPending, false);
});

test('unfinished messages are retained, not delivered or discarded', () => {
  const received = [];
  const stream = createEventStream((data) => received.push(data));
  stream.push('data: {"event":');
  assert.equal(stream.hasPending, true);
  assert.deepEqual(received, []);
  stream.push('true}\n\n');
  assert.deepEqual(received, ['{"event":true}']);
});

test('empty data is delivered but unrelated SSE fields are ignored', () => {
  const received = [];
  const stream = createEventStream((data) => received.push(data));
  stream.push('retry: 5000\n\ndata\n\ndata:\n\n');
  assert.deepEqual(received, ['', '']);
});

test('oversized partial and complete frames fail explicitly and release the buffer', () => {
  for (const ending of ['', '\n\n']) {
    const stream = createEventStream(() => assert.fail('Oversized frame delivered'), 32);
    assert.throws(() => stream.push('data: ' + 'x'.repeat(33) + ending), RangeError);
    assert.equal(stream.hasPending, false);
  }
});
