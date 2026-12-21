const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { verifyMacSignature, verifyModule } = require('../src/unity-mac-signature.cjs');

const binary = '/Unity.app/Contents/MacOS/Unity';
const version = '6000.3.21f1';
const invalid = {
  code: 1, stderr: binary + ': a sealed resource is missing or invalid\n',
  stdout: 'file added: /Unity.app/Contents/PlaybackEngines/MacStandaloneSupport/unknown\n'
};

test('module handling only applies to a complete resource failure for a known editor', async () => {
  for (const [v, changes] of [
    ['6000.3.30f1', {}], [version, { code: 2 }], [version, { killed: true }],
    [version, { stderr: 'invalid signature' }], [version, { stderr: invalid.stderr + 'extra error\n' }]
  ]) {
    const error = Object.assign(new Error('rejected'), invalid, changes);
    const exec = test.mock.fn(async () => { throw error; });
    await assert.rejects(verifyMacSignature(binary, v, exec, {}), e => e === error);
    assert.equal(exec.mock.callCount(), 1);
  }
});

test('resource failures require the signed Unity editor build AND the exact module', async () => {
  for (const validEditor of [false, true]) {
    const calls = [];
    const exec = async (file, args) => {
      calls.push(args);
      assert.equal(file, '/usr/bin/codesign');
      assert.equal(args.at(-1), binary);
      assert.match(args.join(' '), /anchor apple generic.*9QW8UQUTAA.*com\.unity3d\.UnityEditor5\.x/);
      if (calls.length === 1) throw Object.assign(new Error('resources'), invalid);
      if (!validEditor) throw new Error('wrong publisher');
    };
    await assert.rejects(verifyMacSignature(binary, version, exec, {}),
      validEditor ? /Unknown Unity module layout/ : /wrong publisher/);
    assert.equal(calls.length, 2);
    assert(!calls[0].includes('--ignore-resources'));
    assert.match(calls[1].join(' '), /and cdhash H"[a-f0-9]{40}"/);
  }
});

test('only original module bytes and paths pass, including after approval', { skip: process.platform !== 'darwin' }, async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'Unity module '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const added = path.join(root, 'player'), modified = path.join(root, 'mono');
  fs.writeFileSync(added, 'one');
  fs.writeFileSync(modified, 'two');
  const hash = data => createHash('sha256').update(data).digest();
  const expected = {
    changes: hash('file added: player\nfile modified: mono\n').toString('hex'),
    payload: hash(Buffer.concat([hash('one'), hash('two')])).toString('hex')
  };
  const report = 'file modified: ' + modified + '\nfile added: ' + added + '\n';
  const check = () => verifyModule(root, report, expected);
  const recheck = await check();
  recheck();
  for (const bad of [report.slice(0,-1), report + report, report.replace('modified','added'),
    report.replace('player','../player'), report + 'file added: /other/file\n', 'file missing: ' + added + '\n']) {
    await assert.rejects(verifyModule(root, bad, expected));
  }
  fs.writeFileSync(modified, 'TWO');
  assert.throws(recheck, /Изменились/);
  await assert.rejects(check(), /content mismatch/);
  fs.renameSync(modified, modified + '-original');
  fs.symlinkSync(modified + '-original', modified);
  await assert.rejects(check(), /Invalid Unity module file/);
});
