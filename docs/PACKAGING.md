# Packaging (`scoop`, `winget`, `.deb`, Homebrew)

All package manifests in `claude-rpc` follow the project's **zero-install-script** trust posture (`ROADMAP.md` / `SECURITY.md`): installing a package only places the binary or files on disk. Users explicitly run `claude-rpc setup` afterward to wire Claude Code hooks and start the daemon.

## Scoop (Windows)

Manifest: [`packaging/scoop/claude-rpc.json`](../packaging/scoop/claude-rpc.json)

```powershell
scoop install https://raw.githubusercontent.com/rar-file/claude-rpc/main/packaging/scoop/claude-rpc.json
claude-rpc setup
```

## WinGet (Windows)

Multi-file WinGet 1.6.0 manifests:

- [`packaging/winget/rar-file.claude-rpc.yaml`](../packaging/winget/rar-file.claude-rpc.yaml)
- [`packaging/winget/rar-file.claude-rpc.locale.en-US.yaml`](../packaging/winget/rar-file.claude-rpc.locale.en-US.yaml)
- [`packaging/winget/rar-file.claude-rpc.installer.yaml`](../packaging/winget/rar-file.claude-rpc.installer.yaml)

Submit the three files to `microsoft/winget-pkgs` under `manifests/r/rar-file/claude-rpc/<version>/`. Once published:

```powershell
winget install rar-file.claude-rpc
claude-rpc setup
```

## Debian / Ubuntu (`.deb`)

Build script: [`packaging/deb/build-deb.sh`](../packaging/deb/build-deb.sh)

```sh
bash packaging/deb/build-deb.sh --out dist
sudo apt install ./dist/claude-rpc_<version>_all.deb
claude-rpc setup
```

Use `--dry-run` to validate staging without `dpkg-deb`. The package depends on `nodejs (>= 18)` and intentionally ships no `preinst`/`postinst`/`prerm`/`postrm` scripts.

## Release automation

After publishing a GitHub Release with `claude-rpc.exe`, update the pinned SHA-256 in the Scoop and WinGet manifests:

```sh
node scripts/generate-manifests.mjs --sha256 <SHA256_OF_CLAUDE_RPC_EXE>
node scripts/generate-manifests.mjs --check
```
