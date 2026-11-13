import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('LG appinfo.json has the fields webOS requires and its files exist', () => {
  const info = JSON.parse(readFileSync(join(root, 'appinfo.json'), 'utf8'));
  for (const key of ['id', 'version', 'vendor', 'type', 'main', 'title', 'icon']) {
    assert.ok(info[key], `appinfo.json is missing ${key}`);
  }
  assert.match(info.version, /^\d+\.\d+\.\d+$/);
  for (const f of [info.main, info.icon, info.largeIcon]) assert.ok(existsSync(join(root, f)), `${f} missing`);
});

test('package.json has no dependencies (AGENTS.md rule)', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
