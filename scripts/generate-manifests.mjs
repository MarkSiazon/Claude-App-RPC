#!/usr/bin/env node
// Generate or validate Scoop and WinGet manifests from package.json's version
// (and an optional release SHA-256 for claude-rpc.exe).
//
// Usage:
//   node scripts/generate-manifests.mjs --check
//   node scripts/generate-manifests.mjs --sha256 <64-hex> [--version <semver>] [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCOOP_PATH = join(ROOT, 'packaging', 'scoop', 'claude-rpc.json');
const WINGET_VERSION_PATH = join(ROOT, 'packaging', 'winget', 'rar-file.claude-rpc.yaml');
const WINGET_LOCALE_PATH = join(ROOT, 'packaging', 'winget', 'rar-file.claude-rpc.locale.en-US.yaml');
const WINGET_INSTALLER_PATH = join(ROOT, 'packaging', 'winget', 'rar-file.claude-rpc.installer.yaml');

const ZERO_SHA = '0'.repeat(64);
const SHA_RE = /^[a-f0-9]{64}$/i;

export function buildScoopManifest({ version, sha256 = ZERO_SHA }) {
  return {
    version,
    description: 'Discord Rich Presence for Claude Code — live model, project, tokens, and lifetime stats.',
    homepage: 'https://claude-rpc.com',
    license: 'MIT',
    architecture: {
      '64bit': {
        url: `https://github.com/rar-file/claude-rpc/releases/download/v${version}/claude-rpc.exe`,
        hash: sha256.toLowerCase(),
      },
    },
    bin: 'claude-rpc.exe',
    checkver: {
      github: 'https://github.com/rar-file/claude-rpc',
    },
    autoupdate: {
      architecture: {
        '64bit': {
          url: 'https://github.com/rar-file/claude-rpc/releases/download/v$version/claude-rpc.exe',
        },
      },
    },
    notes: [
      'No install scripts are executed during Scoop installation.',
      "Run 'claude-rpc setup' to register Claude Code hooks and start the daemon.",
    ],
  };
}

export function buildWingetManifests({ version, sha256 = ZERO_SHA }) {
  const versionYaml = `# Created for claude-rpc — regenerate via: node scripts/generate-manifests.mjs
# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.1.6.0.schema.json

PackageIdentifier: rar-file.claude-rpc
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.6.0
`;

  const localeYaml = `# Created for claude-rpc — regenerate via: node scripts/generate-manifests.mjs
# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultLocale.1.6.0.schema.json

PackageIdentifier: rar-file.claude-rpc
PackageVersion: ${version}
PackageLocale: en-US
Publisher: Archer Simmons
PublisherUrl: https://claude-rpc.com
PublisherSupportUrl: https://github.com/rar-file/claude-rpc/issues
Author: Archer Simmons
PackageName: claude-rpc
PackageUrl: https://github.com/rar-file/claude-rpc
License: MIT
LicenseUrl: https://github.com/rar-file/claude-rpc/blob/main/LICENSE
ShortDescription: Discord Rich Presence for Claude Code — live model, project, tokens, and lifetime stats.
Description: >-
  A zero-dependency daemon that reads Claude Code lifecycle hooks and displays
  live model, project, token usage, and lifetime coding stats on Discord Rich
  Presence. Run 'claude-rpc setup' after installing.
Moniker: claude-rpc
Tags:
  - claude
  - claude-code
  - discord
  - discord-rpc
  - rich-presence
  - cli
ReleaseNotesUrl: https://github.com/rar-file/claude-rpc/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: 1.6.0
`;

  const installerYaml = `# Created for claude-rpc — regenerate via: node scripts/generate-manifests.mjs
# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.1.6.0.schema.json

PackageIdentifier: rar-file.claude-rpc
PackageVersion: ${version}
Platform:
  - Windows.Desktop
MinimumOSVersion: 10.0.17763.0
InstallerType: portable
Commands:
  - claude-rpc
Installers:
  - Architecture: x64
    InstallerUrl: https://github.com/rar-file/claude-rpc/releases/download/v${version}/claude-rpc.exe
    InstallerSha256: ${sha256.toUpperCase()}
    NestedInstallerFiles:
      - RelativeFilePath: claude-rpc.exe
        PortableCommandAlias: claude-rpc
ManifestType: installer
ManifestVersion: 1.6.0
`;

  return { versionYaml, localeYaml, installerYaml };
}

export function validatePackagingRepo(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const expectedVersion = pkg.version;
  const errors = [];

  // Scoop JSON validation.
  const scoop = JSON.parse(readFileSync(join(root, 'packaging', 'scoop', 'claude-rpc.json'), 'utf8'));
  if (scoop.version !== expectedVersion) {
    errors.push(`scoop version (${scoop.version}) !== package.json (${expectedVersion})`);
  }
  for (const forbidden of ['pre_install', 'installer', 'post_install', 'pre_uninstall', 'uninstaller', 'post_uninstall']) {
    if (forbidden in scoop) errors.push(`scoop manifest must not define ${forbidden}`);
  }
  if (!SHA_RE.test(String(scoop.architecture?.['64bit']?.hash || ''))) {
    errors.push('scoop 64bit hash must be a 64-char hex sha256');
  }
  if (!String(scoop.architecture?.['64bit']?.url || '').includes(`v${expectedVersion}/claude-rpc.exe`)) {
    errors.push('scoop 64bit url does not match expected release version');
  }

  // WinGet YAML validation.
  const files = [
    ['version', join(root, 'packaging', 'winget', 'rar-file.claude-rpc.yaml'), 'version'],
    ['locale', join(root, 'packaging', 'winget', 'rar-file.claude-rpc.locale.en-US.yaml'), 'defaultLocale'],
    ['installer', join(root, 'packaging', 'winget', 'rar-file.claude-rpc.installer.yaml'), 'installer'],
  ];
  for (const [label, filePath, expectedType] of files) {
    const text = readFileSync(filePath, 'utf8');
    if (!new RegExp(`^PackageIdentifier:\\s*rar-file\\.claude-rpc\\s*$`, 'm').test(text)) {
      errors.push(`winget ${label}: missing PackageIdentifier`);
    }
    if (!new RegExp(`^PackageVersion:\\s*${expectedVersion.replace(/\./g, '\\.')}\\s*$`, 'm').test(text)) {
      errors.push(`winget ${label}: PackageVersion does not match ${expectedVersion}`);
    }
    if (!new RegExp(`^ManifestType:\\s*${expectedType}\\s*$`, 'm').test(text)) {
      errors.push(`winget ${label}: ManifestType is not ${expectedType}`);
    }
    if (label === 'installer') {
      if (!/^InstallerType:\s*portable\s*$/m.test(text)) {
        errors.push('winget installer: InstallerType must be portable');
      }
      if (!/InstallerSha256:\s*[A-Fa-f0-9]{64}\s*$/m.test(text)) {
        errors.push('winget installer: InstallerSha256 must be a 64-char hex sha256');
      }
    }
  }

  // .deb build script validation: zero Debian maintainer install scripts.
  const debScript = readFileSync(join(root, 'packaging', 'deb', 'build-deb.sh'), 'utf8');
  if (!debScript.startsWith('#!/usr/bin/env bash')) {
    errors.push('deb script missing bash shebang');
  }
  if (/DEBIAN\/(preinst|postinst|prerm|postrm)/.test(debScript)) {
    errors.push('deb script must not create Debian maintainer install scripts');
  }

  return { ok: errors.length === 0, version: expectedVersion, errors };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--check')) {
    const res = validatePackagingRepo();
    if (!res.ok) {
      console.error('Packaging manifest check failed:\n  - ' + res.errors.join('\n  - '));
      process.exit(1);
    }
    console.log(`Packaging manifests valid for v${res.version} (scoop, winget, deb).`);
    return;
  }

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const vIdx = args.indexOf('--version');
  const sIdx = args.indexOf('--sha256');
  const version = vIdx !== -1 && args[vIdx + 1] ? args[vIdx + 1] : pkg.version;
  const sha256 = sIdx !== -1 && args[sIdx + 1] ? args[sIdx + 1] : ZERO_SHA;
  const dryRun = args.includes('--dry-run');

  if (!SHA_RE.test(sha256)) {
    console.error('--sha256 must be a 64-character hexadecimal SHA-256 digest');
    process.exit(1);
  }

  const scoop = buildScoopManifest({ version, sha256 });
  const winget = buildWingetManifests({ version, sha256 });

  if (dryRun) {
    console.log(`dry-run ok: would update Scoop + WinGet manifests for v${version} (sha256=${sha256.slice(0, 12)}…)`);
    return;
  }

  writeFileSync(SCOOP_PATH, JSON.stringify(scoop, null, 2) + '\n', 'utf8');
  writeFileSync(WINGET_VERSION_PATH, winget.versionYaml, 'utf8');
  writeFileSync(WINGET_LOCALE_PATH, winget.localeYaml, 'utf8');
  writeFileSync(WINGET_INSTALLER_PATH, winget.installerYaml, 'utf8');
  console.log(`Updated Scoop + WinGet manifests for v${version}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
