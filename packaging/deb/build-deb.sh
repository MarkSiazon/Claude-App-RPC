#!/usr/bin/env bash
# Build an Architecture: all Debian (.deb) package for claude-rpc.
#
# Deliberately ships ZERO Debian maintainer scripts (no preinst/postinst/prerm/
# postrm) to match the repository's zero-install-script trust posture. Users
# run `claude-rpc setup` explicitly after installing.
#
# Usage:
#   bash packaging/deb/build-deb.sh [--out <dir>] [--dry-run]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${ROOT_DIR}/dist"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out)
      OUT_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

VERSION="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version" "${ROOT_DIR}/package.json")"
PKG_NAME="claude-rpc"
DEB_FILE="${OUT_DIR}/${PKG_NAME}_${VERSION}_all.deb"

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT

APP_DIR="${STAGE_DIR}/usr/lib/${PKG_NAME}"
BIN_DIR="${STAGE_DIR}/usr/bin"
DOC_DIR="${STAGE_DIR}/usr/share/doc/${PKG_NAME}"
DEBIAN_DIR="${STAGE_DIR}/DEBIAN"

mkdir -p "${APP_DIR}" "${BIN_DIR}" "${DOC_DIR}" "${DEBIAN_DIR}"

cp -R "${ROOT_DIR}/bin" "${APP_DIR}/bin"
cp -R "${ROOT_DIR}/src" "${APP_DIR}/src"
cp "${ROOT_DIR}/package.json" "${APP_DIR}/package.json"
cp "${ROOT_DIR}/config.example.json" "${APP_DIR}/config.example.json"
cp "${ROOT_DIR}/LICENSE" "${DOC_DIR}/copyright"
cp "${ROOT_DIR}/README.md" "${DOC_DIR}/README.md"
cp "${ROOT_DIR}/SECURITY.md" "${DOC_DIR}/SECURITY.md"

chmod 0755 "${APP_DIR}/bin/claude-rpc.js"
ln -s "../lib/${PKG_NAME}/bin/claude-rpc.js" "${BIN_DIR}/${PKG_NAME}"

INSTALLED_SIZE="$(du -sk "${STAGE_DIR}/usr" | awk '{print $1}')"

cat > "${DEBIAN_DIR}/control" <<EOF
Package: ${PKG_NAME}
Version: ${VERSION}
Section: devel
Priority: optional
Architecture: all
Depends: nodejs (>= 18)
Installed-Size: ${INSTALLED_SIZE}
Maintainer: Archer Simmons <c.archer.simmons@gmail.com>
Homepage: https://claude-rpc.com
Description: Discord Rich Presence for Claude Code
 Live model, project, tokens, and lifetime stats driven by Claude Code's
 hook system. Zero runtime dependencies and no maintainer install scripts.
 Run 'claude-rpc setup' after installing to wire hooks and start the daemon.
EOF

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "dry-run ok: staged ${PKG_NAME} ${VERSION} (${INSTALLED_SIZE} KiB)"
  echo "target: ${DEB_FILE}"
  exit 0
fi

if ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "dpkg-deb is required to build .deb packages (re-run with --dry-run to validate staging)." >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
dpkg-deb --root-owner-group --build "${STAGE_DIR}" "${DEB_FILE}"
echo "built ${DEB_FILE}"
