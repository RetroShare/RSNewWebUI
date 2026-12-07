const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const HASH = '0123456789012345678901234567890123456789';
const nativeInfo = (name = 'file.bin', size = 1) => ({ fname: name, hash: HASH, size: { xstr64: String(size) }, path: '/private/node/path' });

function uploader(respond) {
  const calls = [];
  const loginKey = { generation: 1 };
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../app/files/file_upload'), 'utf8'), {
    module, console, btoa, DOMException,
    require: () => ({ loginKey, rsJsonApiRequest: async (path, body) => { calls.push({ path, body }); return respond(path, body); } }),
  });
  return { ...module.exports, calls, loginKey };
}

test('binary uploads send bounded, ordered bytes and return native attachment metadata', async () => {
  const original = Buffer.alloc(256 * 1024 + 17);
  for (let i = 0; i < original.length; i++) original[i] = i % 256;
  const chunks = [], progress = [];
  let received = 0;
  const fixture = uploader(async (path, body) => {
    assert.equal(path, '/rsFiles/uploadFileChunk');
    const request = body.request;
    assert.equal(request.anonymous, true);
    assert.equal(Number(request.fileSize.xstr64), original.length);
    assert.equal(Number(request.offset.xstr64), received);
    const bytes = Buffer.from(request.base64Data, 'base64');
    assert.ok(bytes.length <= 256 * 1024);
    chunks.push(bytes); received += bytes.length;
    const complete = received === original.length;
    return { status: 200, body: { retval: true, result: {
      uploadId: 'upload-token', received: { xstr64: String(received) }, complete,
      info: { ...nativeInfo('binary.bin', received), hash: createHash('sha1').update(Buffer.concat(chunks)).digest('hex') },
    } } };
  });
  const info = await fixture.uploadFile(new File([original], 'binary.bin'), { onProgress: (bytes) => progress.push(bytes) });
  assert.deepEqual(Buffer.concat(chunks), original);
  assert.deepEqual(progress, [256 * 1024, original.length]);
  assert.equal(fixture.calls[1].body.request.uploadId, 'upload-token');
  assert.equal(info.hash, createHash('sha1').update(original).digest('hex'));
  assert.equal(info.size.xstr64, String(original.length));
  assert.equal('path' in info, false);
});

test('empty files upload once with an empty chunk', async () => {
  const fixture = uploader(async (path, body) => {
    assert.equal(body.request.base64Data, '');
    return { status: 200, body: { retval: true, result: { uploadId: 'empty-token', received: 0, complete: true, info: nativeInfo('empty', 0) } } };
  });
  assert.equal((await fixture.uploadFile(new File([], 'empty'))).size.xstr64, '0');
  assert.equal(fixture.calls.length, 1);
});

test('failed chunks cancel staging, preserve the error and are not automatically retried', async () => {
  let count = 0;
  const fixture = uploader(async (path) => {
    if (path === '/rsFiles/cancelFileUpload') return { status: 200, body: { retval: true } };
    if (++count === 1) return { status: 200, body: { retval: true, result: { uploadId: 'token', received: 256 * 1024, complete: false } } };
    return { status: 200, body: { retval: false, errorMessage: 'Disk full' } };
  });
  await assert.rejects(fixture.uploadFile(new File([new Uint8Array(256 * 1024 + 1)], 'large')), /Disk full/);
  assert.equal(count, 2);
  assert.equal(fixture.calls.at(-1).path, '/rsFiles/cancelFileUpload');
  assert.equal(fixture.calls.at(-1).body.uploadId, 'token');
});

test('cancellation stops queued chunks and discards the unfinished upload', async () => {
  const controller = new AbortController();
  const fixture = uploader(async (path) => path === '/rsFiles/cancelFileUpload'
    ? { status: 200, body: { retval: true } }
    : { status: 200, body: { retval: true, result: { uploadId: 'token', received: 256 * 1024, complete: false } } });
  await assert.rejects(fixture.uploadFile(new File([new Uint8Array(256 * 1024 + 1)], 'large'), {
    signal: controller.signal, onProgress: () => controller.abort(),
  }), { name: 'AbortError' });
  assert.deepEqual(fixture.calls.map((call) => call.path), ['/rsFiles/uploadFileChunk', '/rsFiles/cancelFileUpload']);
});

test('login changes during a file read cannot send bytes to the new node', async () => {
  const fixture = uploader(() => assert.fail('Private file sent after login changed'));
  const pending = fixture.uploadFile(new File(['private'], 'private.bin'));
  fixture.loginKey.generation++;
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fixture.calls.length, 0);
});

test('old Core and malformed acknowledgments cannot produce ready attachments', async () => {
  const old = uploader(async () => ({ status: 404, body: {} }));
  await assert.rejects(old.uploadFile(new File(['x'], 'file.bin')), /libretroshare file-upload update/);
  const malformed = uploader(async () => ({ status: 200, body: { retval: true, result: { uploadId: 'token', received: 0, complete: false } } }));
  await assert.rejects(malformed.uploadFile(new File(['x'], 'file.bin')), /acknowledge/);
  const oversized = uploader(() => assert.fail('Oversized file sent'));
  await assert.rejects(oversized.uploadFile({ size: 1024 * 1024 * 1024 + 1 }), /1 GiB/);
});

test('attachment references preserve exact uint64 sizes and reject invalid metadata', () => {
  const { fileInfo } = uploader(() => {});
  const info = fileInfo(nativeInfo('huge', '9007199254740993'));
  assert.equal(info.size.xstr64, '9007199254740993');
  for (const value of [nativeInfo('', 1), { ...nativeInfo(), hash: 'bad' }, { ...nativeInfo(), hash: '0'.repeat(40) }, nativeInfo('bad', -1)]) {
    assert.throws(() => fileInfo(value), /invalid attachment/);
  }
});

function attachmentStore(uploadFile) {
  let changes = 0;
  const module = { exports: {} };
  const { fileInfo } = uploader(() => {});
  vm.runInNewContext(readFileSync(require.resolve('../app/mail/mail_attachments'), 'utf8'), {
    module, AbortController, require: () => ({ uploadFile, fileInfo }),
  });
  return { store: module.exports(() => { changes++; }), changes: () => changes };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('failed attachments block sending and saving until explicitly retried or removed', async () => {
  let attempts = 0;
  const { store } = attachmentStore(async () => { if (++attempts === 1) throw Error('Offline'); return nativeInfo(); });
  store.add([new File(['x'], 'file.bin')]);
  assert.equal(store.busy, true);
  assert.throws(() => store.serialize(), /Wait/);
  await settle();
  assert.equal(store.hasErrors, true);
  assert.throws(() => store.serialize(), /Retry or remove/);
  store.retry(store.items[0]);
  await settle();
  assert.equal(store.items[0].status, 'ready');
  assert.equal(store.serialize().length, 1);
});

test('removing or disposing an upload cannot resurrect it after a late response', async () => {
  let finish, signal;
  const fixture = attachmentStore((file, options) => { signal = options.signal; return new Promise((resolve) => { finish = resolve; }); });
  fixture.store.add([new File(['x'], 'file.bin')]);
  fixture.store.remove(fixture.store.items[0]);
  assert.equal(signal.aborted, true);
  const changes = fixture.changes();
  fixture.store.dispose();
  finish(nativeInfo());
  await settle();
  assert.equal(fixture.store.items.length, 0);
  assert.equal(fixture.changes(), changes);
});

test('draft and forwarded attachments are ready without uploading again', () => {
  const { store } = attachmentStore(() => assert.fail('Existing file uploaded again'));
  store.restore([nativeInfo('original', 123)]);
  assert.equal(store.busy, false);
  assert.equal(store.items[0].status, 'ready');
  assert.equal(store.serialize()[0].size.xstr64, '123');
});
