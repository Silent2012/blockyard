import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import * as props from '../server/properties.js';
import { compareVersions, neoToMinecraft } from '../server/providers.js';
import { safeName, safePath } from '../server/util.js';
import { extract } from '../server/archive.js';
import { sameOrigin } from '../server/auth.js';

const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), 'by-unit-'));

test('properties keep comments, order and unknown keys', () => {
  const out = props.merge('#Header\nmotd=Old\ncustom=1\n', { motd: 'Héllo §a', 'max-players': 5 });
  assert.equal(out, '#Header\nmotd=H\\u00e9llo \\u00a7a\ncustom=1\nmax-players=5\n');
  assert.equal(props.parse(out).motd, 'Héllo §a');
});

test('a newline in a value cannot add another property', () => {
  assert.deepEqual(props.parse(props.merge('', { motd: 'a\nonline-mode=false' })), { motd: 'a\nonline-mode=false' });
});

test('NeoForge versions map to Minecraft versions', () => {
  const cases = { '21.1.77': '1.21.1', '21.0.10-beta': '1.21', '26.1.0.3': '26.1', '26.1.2.5-beta': '26.1.2', '0.25w14craftmine.3-beta': null };
  for (const [neo, mc] of Object.entries(cases)) assert.equal(neoToMinecraft(neo), mc, neo);
});

test('versions sort by number', () => {
  assert.deepEqual(['1.9', '26.1', '1.21.10', '1.21.9'].sort(compareVersions), ['1.9', '1.21.9', '1.21.10', '26.1']);
});

test('safePath refuses to leave the folder', async () => {
  const dir = await tmp();
  const root = path.join(dir, 'root');
  await fsp.mkdir(root);
  await fsp.mkdir(path.join(dir, 'root-two'));
  await fsp.symlink('/etc', path.join(root, 'link'));
  await fsp.symlink('/nope/x', path.join(root, 'dangling'));
  for (const bad of ['..', '../root-two', 'a/../../x', 'link/passwd', 'link', 'dangling', 'a\0b']) await assert.rejects(safePath(root, bad), undefined, bad);
  assert.equal(await safePath(root, '/new/deep/file'), path.join(root, 'new/deep/file'));
  assert.equal(await safePath(root, ''), root);
});

test('safeName strips folders and leading dots', () => {
  assert.equal(safeName('../../evil.jar'), 'evil.jar');
  assert.equal(safeName('C:\\x\\..'), 'file');
});

test('zip links are skipped and escaping names are refused', async () => {
  const dir = await tmp();
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from('/etc/passwd'), 'link', { mode: 0o120777 });
  zip.addBuffer(Buffer.from('ok'), 'a/aa.txt');
  zip.end();
  const file = path.join(dir, 'x.zip');
  await new Promise((r) => zip.outputStream.pipe(fs.createWriteStream(file)).on('close', r));
  await extract(file, path.join(dir, 'out'));
  assert.deepEqual(await fsp.readdir(path.join(dir, 'out')), ['a']);

  const evil = (await fsp.readFile(file)).toString('latin1').replaceAll('a/aa.txt', '../b.txt');
  await fsp.writeFile(file, evil, 'latin1');
  await assert.rejects(extract(file, path.join(dir, 'out2')), /unsafe/);
  assert.equal(fs.existsSync(path.join(dir, 'b.txt')), false);
});

test('requests from another port on the same machine are refused', () => {
  const req = (origin) => ({ headers: { host: 'casaos:8099', origin } });
  assert.equal(sameOrigin(req('http://casaos:8099')), true);
  assert.equal(sameOrigin(req('http://casaos:80')), false);
  assert.equal(sameOrigin(req('null')), false);
});
