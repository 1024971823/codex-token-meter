import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const readVersion = (url) => JSON.parse(fs.readFileSync(url, 'utf8')).version;

test('root, desktop, and plugin versions match', () => {
  const versions = [
    readVersion(new URL('../package.json', import.meta.url)),
    readVersion(new URL('../desktop/package.json', import.meta.url)),
    readVersion(new URL('../plugins/codex-token-meter/.codex-plugin/plugin.json', import.meta.url)),
  ];
  assert.equal(new Set(versions).size, 1, `Found mismatched versions: ${versions.join(', ')}`);
});
