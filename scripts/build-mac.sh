#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
root=$PWD
case "$(uname -sm)" in
  'Darwin arm64') arch=arm64; vendor=aarch64-apple-darwin ;;
  'Darwin x86_64') arch=x64; vendor=x86_64-apple-darwin ;;
  *) echo 'Run this build on macOS.' >&2; exit 1 ;;
esac
electron=$(node -p "require('./package.json').devDependencies.electron")
codex=$(node -p "require('./package.json').codexVersion")
identity=${MINIONHUB_SIGN_IDENTITY:-$(git config --local --get minionhub.signingIdentity || true)}
if [[ -z "$identity" ]]; then
  echo 'Choose a signing identity from security find-identity -v -p codesigning and set git config --local minionhub.signingIdentity <SHA-1>. For a one-off ad hoc build set MINIONHUB_SIGN_IDENTITY=-.' >&2
  exit 1
fi
mkdir -p "$root/dist"
stage=$(mktemp -d "$root/dist/.build-mac.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/app" "$stage/codex"
cp -R src package.json "$stage/app/"
node scripts/build-computer-mac.cjs "$stage/app/src/computer-mac.node"
sips -s format icns src/office.png --out "$stage/office.icns" >/dev/null

archive=$(npm pack --silent --prefer-offline --pack-destination "$stage" "@openai/codex@$codex-darwin-$arch")
tar -xzf "$stage/$archive" -C "$stage/codex" --strip-components 3 "package/vendor/$vendor"
test -x "$stage/codex/bin/codex"
if [[ $("$stage/codex/bin/codex" --version) != "codex-cli $codex" ]]; then
  echo "Expected Codex $codex in the macOS bundle" >&2
  exit 1
fi
for file in LICENSE NOTICE; do
  curl -fsSL --retry 2 "https://raw.githubusercontent.com/openai/codex/rust-v$codex/$file" -o "$stage/codex/$file"
done

set --
if [[ -n ${ELECTRON_ZIP_DIR:-} ]]; then
  set -- "--electron-zip-dir=$ELECTRON_ZIP_DIR"
fi
npx --yes --package=@electron/packager@20.3.1 electron-packager "$stage/app" MinionHub \
  --platform=darwin --arch="$arch" --electron-version="$electron" \
  --app-bundle-id=local.minionhub.desktop --icon="$stage/office.icns" \
  --extra-resource="$stage/codex" --no-prune --no-asar \
  --out="$stage/out" "$@"

name="MinionHub-darwin-$arch"
release="$stage/out/$name"
app="$release/MinionHub.app"
codesign --force --deep --sign "$identity" "$app"
codesign --verify --deep --strict "$app"

# Publish only the verified build, keeping the installed path stable even during replacement.
python3 - "$release" "$root/dist/$name" <<'PYINSTALL'
import ctypes
import os
import sys

source, target = sys.argv[1:]
if os.path.exists(target):
    libc = ctypes.CDLL(None, use_errno=True)
    rename_swap = 2  # RENAME_SWAP on macOS
    if libc.renamex_np(os.fsencode(source), os.fsencode(target), rename_swap):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), target)
else:
    os.rename(source, target)
PYINSTALL
bundle="$root/dist/$name/MinionHub.app"
install_path=$(git config --local --get minionhub.installPath || true)
if [[ -n "$install_path" ]]; then
  python3 scripts/install-mac.py "$bundle" "$install_path"
else
  echo "$bundle"
fi
