#!/bin/bash
# Builds THOR Agent and installs it on this Mac mini and on the MacBook Pro (ssh alias mbp).
#
#   scripts/arys/thor-ship.sh <N> [--skip-build] [--only mini|mbp]
#
# <N> is the arys build number: version = <apps/desktop version>-arys.<N>.
# mini: the install waits up to 10 min for you to quit the app (Cmd+Q).
# mbp:  the install quits the app itself, then reinstalls and reopens it.
# Each host keeps only the latest ~/Backups/t3-before-arys<N>-<date>/ backup.
set -euo pipefail

usage() { echo "usage: $0 <N> [--skip-build] [--only mini|mbp]" >&2; exit 2; }
[ $# -ge 1 ] || usage
N="$1"; shift
[[ "$N" =~ ^[0-9]+$ ]] || usage
BUILD=1
HOSTS="mbp mini"
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) BUILD=0 ;;
    --only) [ $# -ge 2 ] || usage; HOSTS="$2"; shift ;;
    *) usage ;;
  esac
  shift
done

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
INSTALLER="$REPO/scripts/arys/thor-install.sh"
BASE="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$REPO/apps/desktop/package.json")"
VERSION="$BASE-arys.$N"
ZIP_NAME="T3-Code-$VERSION-arm64.zip"
ZIP="$REPO/release/$ZIP_NAME"

if [ "$BUILD" = 1 ]; then
  echo "==> build $VERSION"
  cd "$REPO"
  export PATH="$REPO/node_modules/.bin:$PATH"
  for var in $(env | sed -n 's/^\(T3CODE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$var"; done
  unset GITHUB_REPOSITORY
  fnm exec --using=26.14.0 -- node scripts/build-desktop-artifact.ts \
    --platform mac --target dmg --arch arm64 --build-version "$VERSION"
  git checkout -- '*AnnotationStyles.generated.ts'
fi
[ -f "$ZIP" ] || { echo "missing $ZIP" >&2; exit 1; }

SIGN_NAME="THOR Agent Local Signing"
IDENTITY="$(security find-certificate -c "$SIGN_NAME" -Z "$HOME/Library/Keychains/login.keychain-db" 2>/dev/null | sed -n 's/^SHA-1 hash: //p' | head -1)"
if [ -n "$IDENTITY" ]; then
  echo "==> sign with \"$SIGN_NAME\""
  SIGN_DIR="$(mktemp -d)"
  ditto -x -k "$ZIP" "$SIGN_DIR"
  APP="$(find "$SIGN_DIR" -maxdepth 1 -name '*.app' | head -1)"
  (cd "$REPO" && fnm exec --using=26.14.0 -- node "$REPO/scripts/arys/thor-sign.mjs" "$APP" "$IDENTITY")
  codesign --verify --deep --strict "$APP"
  codesign -d -r- "$APP" 2>&1 | grep -q "certificate leaf" || { echo "signature has no certificate leaf" >&2; exit 1; }
  rm -f "$ZIP"
  ditto -c -k --keepParent "$APP" "$ZIP"
  rm -rf "$SIGN_DIR"
else
  echo "==> no \"$SIGN_NAME\" certificate: keeping the ad-hoc signature" >&2
fi

for host in $HOSTS; do
  case "$host" in
    mini)
      echo "==> mini: stage and start install (quit the app with Cmd+Q within 10 min)"
      cp "$INSTALLER" "$HOME/Backups/thor-install.sh"
      bash "$HOME/Backups/thor-install.sh" launch "$ZIP" "$VERSION" wait
      ;;
    mbp)
      echo "==> mbp: copy, stage, and start install (the app quits itself)"
      scp -q "$ZIP" "$INSTALLER" mbp:Backups/
      ssh mbp "bash ~/Backups/thor-install.sh launch ~/Backups/$ZIP_NAME $VERSION quit && rm -f ~/Backups/$ZIP_NAME"
      ;;
    *) echo "unknown host: $host" >&2; exit 2 ;;
  esac
done
echo "==> done. Follow progress: tail -f ~/Backups/thor-install.log (and: ssh mbp tail -f Backups/thor-install.log)"
