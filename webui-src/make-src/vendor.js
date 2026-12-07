const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const source = require.resolve('dompurify/purify.min.js');
const output = path.join(__dirname, '../app/dompurify.js');
const { version } = JSON.parse(readFileSync(path.join(path.dirname(source), '../package.json'), 'utf8'));
const notice = `/*! DOMPurify is distributed under MPL-2.0: https://mozilla.org/MPL/2.0/\n * Source: https://github.com/cure53/DOMPurify/tree/${version}/src\n */\n`;
const contents = notice + readFileSync(source, 'utf8').replace(/\/\/# sourceMappingURL=.*\n?$/, '');

if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== contents) {
    throw new Error('DOMPurify vendor copy is stale. Run npm run vendor.');
  }
} else {
  writeFileSync(output, contents);
}
