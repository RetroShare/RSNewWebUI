const { readFileSync } = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const sizes = {};
for (const name of ['app.js', 'styles.css']) {
  const contents = readFileSync(path.join(__dirname, '../../webui', name));
  sizes[name] = { bytes: contents.length, gzip: gzipSync(contents, { level: 9 }).length };
}
console.log(JSON.stringify(sizes, null, 2));
