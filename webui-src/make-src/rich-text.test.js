const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

function setup() {
  const calls = [];
  const module = { exports: {} };
  const purifier = {
    addHook() {},
    sanitize: (source) => { calls.push(source); return `safe:${source}`; },
  };
  vm.runInNewContext(readFileSync(require.resolve('../app/rich_text'), 'utf8'), {
    module, window: {},
    require: (name) => ({
      mithril: { trust: (html) => ({ html }) },
      dompurify: () => purifier,
    })[name],
  });
  return { ...module.exports, calls };
}

test('unchanged rich text is sanitized once across unrelated Mithril redraws', () => {
  const fixture = setup();
  const component = fixture.RichText();
  for (let i = 0; i < 1000; i++) {
    assert.equal(component.view({ attrs: { html: '<b>Content</b>' } }).html, 'safe:<b>Content</b>');
  }
  assert.equal(fixture.calls.length, 1);
  component.view({ attrs: { html: '<b>Updated</b>' } });
  assert.equal(fixture.calls.length, 2);
});

test('rich-text caches belong to component instances, not a global content store', () => {
  const fixture = setup();
  fixture.RichText().view({ attrs: { html: 'First' } });
  fixture.RichText().view({ attrs: { html: 'Second' } });
  assert.deepEqual(fixture.calls, ['First', 'Second']);
});

test('empty and absent rich-text content have predictable output', () => {
  const fixture = setup();
  const component = fixture.RichText();
  assert.equal(component.view({ attrs: {} }).html, 'safe:');
  assert.deepEqual(fixture.calls, ['']);
});

test('metadata is escaped as literal text before it enters HTML templates', () => {
  const { escapeText } = setup();
  assert.equal(escapeText('<img src="x" onerror=\'bad\'>&'), '&lt;img src=&quot;x&quot; onerror=&#39;bad&#39;&gt;&amp;');
  assert.equal(escapeText(null), '');
  assert.equal(escapeText('Plain text'), 'Plain text');
});
