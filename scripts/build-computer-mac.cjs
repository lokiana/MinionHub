const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (process.platform !== 'darwin') process.exit(0);
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'native/computer-mac.m');
const target = process.argv[2] || path.join(root, 'dist/native/computer-mac.node');
const include = path.resolve(path.dirname(fs.realpathSync(process.execPath)), '../include/node');
fs.mkdirSync(path.dirname(target), { recursive:true });
execFileSync('xcrun', ['clang', '-fobjc-arc', '-O2', '-Wall', '-Werror', '-DNAPI_VERSION=8',
  '-arch', process.arch === 'arm64' ? 'arm64' : 'x86_64', '-bundle', '-undefined', 'dynamic_lookup',
  '-I', include, '-framework', 'ApplicationServices', '-framework', 'AppKit', source, '-o', target], {stdio:'inherit'});

// Unity's macOS build can be universal even when the host app is native.
execFileSync('xcrun', ['clang','-fobjc-arc','-O2','-Wall','-Werror','-dynamiclib',
  '-arch','arm64','-arch','x86_64','-mmacosx-version-min=11.0','-framework','Foundation','-framework','Metal',
  path.join(root,'native/metal-capture.m'),'-o',path.join(path.dirname(target),'libMinionHubCapture.dylib')], {stdio:'inherit'});
