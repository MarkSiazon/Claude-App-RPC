import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildScoopManifest,
  buildWingetManifests,
  validatePackagingRepo,
} from '../scripts/generate-manifests.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('packaging manifests pass repository validation (version, schema, zero install scripts)', () => {
  const res = validatePackagingRepo(ROOT);
  assert.equal(res.ok, true, `packaging validation errors: ${res.errors.join('; ')}`);
});

test('buildScoopManifest emits valid JSON with pinned version and no install hooks', () => {
  const sha = 'a'.repeat(64);
  const m = buildScoopManifest({ version: '1.9.0', sha256: sha });
  assert.equal(m.version, '1.9.0');
  assert.equal(m.architecture['64bit'].hash, sha);
  assert.match(m.architecture['64bit'].url, /v1\.9\.0\/claude-rpc\.exe$/);
  assert.equal('post_install' in m, false);
  assert.equal('pre_install' in m, false);
});

test('buildWingetManifests emits consistent 3-file WinGet 1.6.0 manifests', () => {
  const sha = 'b'.repeat(64);
  const { versionYaml, localeYaml, installerYaml } = buildWingetManifests({ version: '1.9.0', sha256: sha });
  assert.match(versionYaml, /PackageVersion: 1\.9\.0/);
  assert.match(localeYaml, /ReleaseNotesUrl: .*\/v1\.9\.0/);
  assert.match(installerYaml, new RegExp(`InstallerSha256: ${sha.toUpperCase()}`));
  assert.match(installerYaml, /InstallerType: portable/);
});

test('root package.json preserves zero runtime dependencies and zero npm install scripts', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies || {}, {}, 'dependencies must remain empty');
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(hook in (pkg.scripts || {}), false, `package.json must not define ${hook}`);
  }
});
