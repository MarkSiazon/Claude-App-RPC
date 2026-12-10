// Per-project presence profiles (presence.projectProfiles) and strict
// privacy-first ordering (privacy.js redaction always runs before matching).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { DEFAULT_CONFIG } = await import('../src/default-config.js');
const { loadConfig } = await import('../src/config.js');
const { applyPrivacy } = await import('../src/privacy.js');
const { pickFrames, resolveLargeImageKey, resolveProjectProfile } =
  await import('../src/presence.js');

test('DEFAULT_CONFIG includes empty projectProfiles and null locale', () => {
  assert.deepEqual(DEFAULT_CONFIG.presence.projectProfiles, {});
  assert.equal(DEFAULT_CONFIG.locale, null);
});

test('loadConfig merges projectProfiles and sanitizes invalid user types safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpc-prof-cfg-'));
  try {
    const validPath = join(dir, 'valid.json');
    writeFileSync(
      validPath,
      JSON.stringify({
        clientId: 'custom',
        presence: {
          projectProfiles: {
            'my-repo': { details: 'Building my-repo' },
          },
        },
      }),
    );
    const valid = loadConfig({ path: validPath });
    assert.deepEqual(valid.presence.projectProfiles['my-repo'], { details: 'Building my-repo' });
    assert.equal(valid.locale, null);
    assert.ok(valid.presence.byStatus.working, 'existing defaults preserved');

    const badTypesPath = join(dir, 'bad-types.json');
    writeFileSync(
      badTypesPath,
      JSON.stringify({
        locale: '   ',
        presence: { projectProfiles: ['not-an-object'] },
      }),
    );
    const bad = loadConfig({ path: badTypesPath });
    assert.equal(bad.locale, null);
    assert.deepEqual(bad.presence.projectProfiles, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveProjectProfile: returns base presence untouched when unmatched or empty', () => {
  const base = {
    largeImageKey: 'default-key',
    byStatus: { working: { details: 'Working in {project}', state: '{tokensLabel}' } },
    projectProfiles: {
      'other-repo': { details: 'Custom' },
    },
  };
  assert.equal(resolveProjectProfile(base, 'my-repo', null), base);
  assert.equal(resolveProjectProfile(base, '', { visibility: 'public' }), base);
  assert.equal(resolveProjectProfile(base, null, undefined), base);
  assert.equal(resolveProjectProfile({ largeImageKey: 'k' }, 'my-repo', null).largeImageKey, 'k');
});

test('resolveProjectProfile: exact match beats wildcard and is case-insensitive fallback', () => {
  const base = {
    largeImageKey: 'global',
    byStatus: { working: { details: 'Base', state: 'S' } },
    projectProfiles: {
      '*': { details: 'Catch-all' },
      'claude-*': { details: 'Claude family' },
      'claude-app-*': { details: 'Claude app family' },
      'Claude-App-RPC': { details: 'Exact RPC' },
    },
  };

  const exact = resolveProjectProfile(base, 'Claude-App-RPC', { visibility: 'public' });
  assert.equal(pickFrames(exact, 'working').frames[0].details, 'Exact RPC');

  const exactCi = resolveProjectProfile(base, 'claude-app-rpc', undefined);
  assert.equal(pickFrames(exactCi, 'working').frames[0].details, 'Exact RPC');

  const specificGlob = resolveProjectProfile(base, 'claude-app-web', { visibility: 'public' });
  assert.equal(pickFrames(specificGlob, 'working').frames[0].details, 'Claude app family');

  const broaderGlob = resolveProjectProfile(base, 'claude-cli', { visibility: 'public' });
  assert.equal(pickFrames(broaderGlob, 'working').frames[0].details, 'Claude family');

  const catchAll = resolveProjectProfile(base, 'other', { visibility: 'public' });
  assert.equal(pickFrames(catchAll, 'working').frames[0].details, 'Catch-all');
});

test('resolveProjectProfile: overrides byStatus, frames, assets, and buttons without mutating base', () => {
  const base = structuredClone(DEFAULT_CONFIG.presence);
  base.projectProfiles = {
    'game-engine': {
      details: 'Forging {project}',
      state: 'Shaders & physics',
      assets: {
        largeImageKey: 'https://cdn.example/game.png',
        largeImageText: 'Game Engine',
        statusAssets: { working: 'https://cdn.example/game-work.gif' },
      },
      buttons: [{ label: 'Playtest', url: 'https://example.com/play' }],
    },
    'doc-site': {
      frames: [{ details: 'Writing docs', state: '{fileName}' }],
    },
    'custom-status': {
      byStatus: {
        working: { details: 'Custom working {project}', state: 'Focused' },
      },
    },
    disabled: {
      enabled: false,
      details: 'Should not apply',
    },
  };

  const snapshot = JSON.stringify(base);
  const game = resolveProjectProfile(base, 'game-engine', null);
  assert.equal(JSON.stringify(base), snapshot, 'base presence is never mutated');

  const gameFrame = pickFrames(game, 'working').frames[0];
  assert.equal(gameFrame.details, 'Forging {project}');
  assert.equal(gameFrame.state, 'Shaders & physics');
  assert.equal(gameFrame.largeImageText, 'Game Engine');
  assert.deepEqual(game.buttons, [{ label: 'Playtest', url: 'https://example.com/play' }]);

  // Profile statusAssets and largeImageKey win over global config.statusAssets.
  assert.equal(
    resolveLargeImageKey(DEFAULT_CONFIG, game, 'working', 'claude-opus-4-7'),
    'https://cdn.example/game-work.gif',
  );
  assert.equal(
    resolveLargeImageKey(DEFAULT_CONFIG, game, 'idle', 'claude-opus-4-7'),
    'https://cdn.example/game.png',
  );

  // Profile `frames` replaces byStatus for frame selection.
  const docs = resolveProjectProfile(base, 'doc-site', null);
  assert.deepEqual(pickFrames(docs, 'working').frames, [
    { details: 'Writing docs', state: '{fileName}' },
  ]);

  // Profile `byStatus` deep-merges while keeping sibling statuses intact.
  const cs = resolveProjectProfile(base, 'custom-status', null);
  assert.equal(pickFrames(cs, 'working').frames[0].details, 'Custom working {project}');
  assert.equal(
    pickFrames(cs, 'thinking').frames[0].details,
    DEFAULT_CONFIG.presence.byStatus.thinking.details,
  );

  // Disabled profile is ignored.
  assert.equal(resolveProjectProfile(base, 'disabled', null), base);
});

test('resolveProjectProfile: strictly preserves privacy redaction (hidden / name-only / private)', () => {
  const base = {
    largeImageKey: 'default-key',
    byStatus: { working: { details: 'Working in {project}', state: '{tokensLabel}' } },
    projectProfiles: {
      '*': { details: 'SECRET CUSTOM LABEL', largeImageKey: 'secret-asset' },
      'secret-repo': { details: 'Top Secret Project' },
    },
  };

  assert.equal(
    resolveProjectProfile(base, 'secret-repo', { visibility: 'hidden', alias: false }),
    base,
  );
  assert.equal(
    resolveProjectProfile(base, 'secret-repo', { visibility: 'name-only', alias: false }),
    base,
  );
  assert.equal(resolveProjectProfile(base, 'secret-repo', { private: true }), base);
  assert.equal(resolveProjectProfile(base, 'secret-repo', { redacted: true }), base);
  assert.equal(resolveProjectProfile(base, 'secret-repo', 'hidden'), base);
});

test('privacy.js + resolveProjectProfile end-to-end: private repo never leaks profile labels', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpc-prof-priv-'));
  try {
    const repoDir = join(dir, 'secret-client');
    const cfg = {
      privacy: { patterns: ['secret-*'], mode: 'hidden', autoDetectGithubPrivate: false },
      presence: {
        ...structuredClone(DEFAULT_CONFIG.presence),
        projectProfiles: {
          'secret-client': { details: 'Leaked Client Name', largeImageKey: 'leaked-logo' },
          '*': { details: 'Wildcard Leak' },
        },
      },
    };

    const hiddenState = applyPrivacy({ status: 'working', cwd: repoDir }, cfg);
    assert.equal(hiddenState.cwd, '');
    assert.equal(hiddenState._privacy.visibility, 'hidden');
    const hiddenResolved = resolveProjectProfile(
      cfg.presence,
      'secret-client',
      hiddenState._privacy,
    );
    assert.equal(hiddenResolved, cfg.presence, 'hidden repo never activates project profile');

    // Also test .claude-rpc.json name-only and public alias.
    const aliasDir = join(dir, 'internal-codename');
    mkdirSync(aliasDir);
    writeFileSync(join(aliasDir, '.claude-rpc.json'), JSON.stringify({ visibility: 'name-only' }));
    const nameOnlyState = applyPrivacy({ status: 'working', cwd: aliasDir }, cfg);
    assert.equal(nameOnlyState._privacy.visibility, 'name-only');
    assert.equal(
      resolveProjectProfile(cfg.presence, 'internal-codename', nameOnlyState._privacy),
      cfg.presence,
      'name-only repo never activates project profile',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
