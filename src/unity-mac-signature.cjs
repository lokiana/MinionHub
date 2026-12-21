'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { editorStamp } = require('./unity.cjs');

const requirement = 'anchor apple generic and certificate leaf[subject.OU] = "9QW8UQUTAA" and identifier "com.unity3d.UnityEditor5.x"';

// Unity Hub installs this signed package *inside* the sealed arm64 editor.
// c02631ffc030/MacEditorTargetInstaller/UnitySetup-Mac-IL2CPP-Support-for-Editor-6000.3.21f1.pkg
// Installer SHA-256: 16dbe4ef3373f751b3e9cf11b542c6bb4399df1905f02b273b44f96127db6e29
// Pin the editor and the exact delta. Derive content hashes from the verified
// installer payload, never from modules.json or a user's installed files.
const modulesByVersion = new Map([
  ['6000.3.21f1', {
    cdhash: 'e23f3ce50d2053f1d26eb58ef3a052d45823a530',
    directory: 'PlaybackEngines/MacStandaloneSupport',
    changes: '8a4c1b4dc175695e3dff21b0b0e9da4e708aa284e1ba34c69259a4b94674260e',
    payload: 'a8340fa1e764d5c1f623f836ff482ba90fbaaed2c85a81378689087eaf90d5ad'
  }]
]);

async function verifyModule(root, report, expected, signal) {
  // codesign writes individual resource failures to stdout in arbitrary order.
  // Authenticate the complete list (including change types) before opening paths.
  const entries = report.split('\n');
  if (entries.pop() !== '') throw new Error('Incomplete codesign report');
  const changes = entries.map(line => {
    const match = /^(file added|file modified): (.+)$/.exec(line);
    if (!match || !match[2].startsWith(root + '/')) throw new Error('Unexpected resource change');
    return match[1] + ': ' + match[2].slice(root.length + 1);
  }).sort();
  const hash = () => createHash('sha256');
  if (hash().update(changes.join('\n') + '\n').digest('hex') !== expected.changes)
    throw new Error('Unknown Unity module layout');

  const payload = hash();
  const stamps = new Map();
  for (const change of changes) {
    signal?.throwIfAborted();
    const file = path.join(root, change.slice(change.indexOf(': ') + 2));
    if (await fs.promises.realpath(file) !== file || !(await fs.promises.lstat(file)).isFile())
      throw new Error('Invalid Unity module file');
    stamps.set(file, editorStamp(file));
    const digest = hash();
    const stream = fs.createReadStream(file, {
      flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW, highWaterMark: 1024 * 1024, signal
    });
    for await (const chunk of stream) digest.update(chunk);
    payload.update(digest.digest());
  }
  if (payload.digest('hex') !== expected.payload) throw new Error('Unity module content mismatch');
  return () => {
    for (const [file, stamp] of stamps) {
      if (fs.realpathSync.native(file) !== file || editorStamp(file) !== stamp)
        throw new Error('Изменились файлы модуля Unity.');
    }
  };
}

async function verifyMacSignature(binary, version, exec, opts) {
  try {
    await exec('/usr/bin/codesign', ['--verify', '--verbose', '-R=' + requirement, binary], opts);
  } catch (error) {
    opts.signal?.throwIfAborted();
    const expected = modulesByVersion.get(version);
    if (!expected || error.code !== 1 || error.killed || error.signal ||
        error.stderr !== binary + ': a sealed resource is missing or invalid\n') throw error;

    // Resource failure can mask a failed publisher requirement. Independently
    // verify the executable, including its exact signed CodeDirectory.
    await exec('/usr/bin/codesign', ['--verify', '--ignore-resources',
      '-R=' + requirement + ' and cdhash H"' + expected.cdhash + '"', binary], opts);
    const root = path.resolve(binary, '../..', expected.directory);
    return verifyModule(root, error.stdout, expected, opts.signal);
  }
}

module.exports = { verifyMacSignature, verifyModule };
