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
codex=0.172.0
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/app" "$stage/codex"
cp -R src package.json "$stage/app/"
node scripts/build-computer-mac.cjs "$stage/app/src/computer-mac.node"
sips -s format icns src/office.png --out "$stage/office.icns" >/dev/null

archive=$(npm pack --silent --prefer-offline --pack-destination "$stage" "@openai/codex@$codex-darwin-$arch")
tar -xzf "$stage/$archive" -C "$stage/codex" --strip-components 3 "package/vendor/$vendor"
test -x "$stage/codex/bin/codex"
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
  --out="$root/dist" --overwrite "$@"

name="MinionHub-darwin-$arch"
app="$root/dist/$name/MinionHub.app"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
echo "$app"
