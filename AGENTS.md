# AGENTS.md

Repository-local guidance for `Claude-App-RPC` (`MarkSiazon/Claude-App-RPC`, fork of `rar-file/claude-rpc`).

## Overview and layout

Node.js (`>=18` in `engines.node`; CI tests `18`, `20`, `22`, `24`, `26` on Ubuntu plus Node `22` on Windows, verified locally on Node `26.x`) ESM (`"type": "module"`) daemon, CLI, and Claude Code hook handler for Discord Rich Presence, with zero runtime dependencies in the root `package.json`.

- `bin/claude-rpc.js` and `src/` — CLI (`cli.js`), Discord IPC daemon (`daemon.js`, `discord-ipc.js`), Claude Code hook entrypoint (`hook.js`), transcript scanner (`scanner.js`), defaults (`default-config.js`), and pricing tables (`pricing.js`).
- `dashboard/` — Electron desktop settings GUI (`claude-rpc-dashboard`) with its own `dashboard/package.json`, `dashboard/package-lock.json`, and security `overrides` (`glob`, `minimatch`, `plist`, `semver@7`, `tar`).
- `worker/` — Cloudflare Worker (`claude-rpc-totals-worker`, Wrangler) with its own `worker/package.json` and `worker/package-lock.json`, serving opt-in community totals and public profile badges/cards.
- `site/` — static web site, blog, docs, and install scripts (`site/install.sh` pins `VERSION` and `MACOS_BINARY_SHA256`).
- `vscode-extension/` — zero-dependency CommonJS VS Code extension (`claude-rpc-presence`, linted via root `npm run lint`).
- `test/` and `scripts/` — cross-platform test runner (`run-tests.mjs`), SEA executable build (`build-exe.js`), smoke check (`smoke-exe.mjs`), and dashboard bundling (`prep-dashboard.js`).

## Key commands

| Task | Command |
|---|---|
| Run root tests | `npm test` (`node ./scripts/run-tests.mjs`) |
| Lint JS sources | `npm run lint` (`eslint src test vscode-extension`) |
| Typecheck (JSDoc/JS) | `npm run typecheck` (`tsc -p jsconfig.json`) |
| Check formatting (non-gated) | `npm run format:check` (`prettier --check "src/**/*.js" "test/**/*.js"`) |
| Run worker tests | `npm --prefix worker test` (`node --test test/*.test.js`) |
| Dashboard deps & prod audit | `npm --prefix dashboard ci` and `npm --prefix dashboard audit --omit=dev` |
| Launch / package Electron GUI | `npm run dashboard` (`npm --prefix dashboard start`); build via `npm run build:exe && npm run prep:dashboard` then `npm --prefix dashboard run dist:win` or `dist:mac` |

## Dashboard & dependency hygiene

- `dashboard/` and `worker/` maintain independent lockfiles; run `npm --prefix dashboard ci` (or `npm --prefix worker ci`) instead of assuming root `npm ci` installs them.
- For `dashboard/` advisories, check `npm --prefix dashboard audit --omit=dev` (zero prod vulnerabilities) and `npm --prefix dashboard audit`. Never run `npm audit fix --force` in `dashboard/` (it downgrades `electron-builder` to a breaking version); apply targeted `overrides` in `dashboard/package.json` instead.

## Operational boundaries and commit hygiene

- Never read, commit, or print user runtime state or credentials (`~/.claude-rpc/*`, `~/.claude/settings.json`, `%APPDATA%\claude-rpc\config.json`, or local `config.json`).
- Keep installer integrity verification and pinned artifact checks intact (`SECURITY.md`); preserve the minimal anonymous telemetry schema in `worker/src/index.js` (`sessionsDelta`, `tokensDelta`, version, OS family, anonymous UUID v4).
- Author all commits strictly as the repository maintainer with zero AI attribution and zero `Co-authored-by` trailers.
- When the main checkout has concurrent working-tree edits, use an isolated worktree for scoped changes instead of staging across dirty files.
