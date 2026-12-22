import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import yazl from 'yazl';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { broken, calls, mockUpstream } from './upstream.js';

mockUpstream();
const here = path.dirname(fileURLToPath(import.meta.url));
let app, base, cookie, data;

const call = async (method, url, body, headers = {}) => {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(`${base}/api${url}`, { method, headers: { cookie, ...headers }, body: body === undefined || raw ? body : JSON.stringify(body) });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};
const ok = async (...a) => {
  const r = await call(...a);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const until = async (fn, what = 'condition') => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const status = (id, want) => until(async () => (await ok('GET', `/servers/${id}`)).status === want, want);
const make = async (type, version = '1.21.1', name = type) => {
  const s = await ok('POST', '/servers', { name, type, version, memoryMb: 1024, eula: true });
  await until(async () => (await ok('GET', `/servers/${s.id}`)).installed, 'install');
  await status(s.id, 'offline');
  return s;
};
const dirOf = (s) => path.join(data, 'servers', s.id);
const command = (s, c) => ok('POST', `/servers/${s.id}/command`, { command: c });

function level(version) {
  const str = (s) => Buffer.concat([Buffer.from([0, s.length]), Buffer.from(s)]);
  const tag = (t, n, ...p) => Buffer.concat([Buffer.from([t]), str(n), ...p]);
  const end = Buffer.from([0]);
  return zlib.gzipSync(tag(10, '', tag(10, 'Data', tag(8, 'LevelName', str('Old')), tag(12, 'x', Buffer.from([0, 0, 0, 1]), Buffer.alloc(8)), tag(10, 'Version', tag(8, 'Name', str(version)), end), end), end));
}
const zipOf = async (files) => {
  const z = new yazl.ZipFile();
  for (const [n, b] of Object.entries(files)) z.addBuffer(Buffer.from(b), n);
  z.end();
  return Buffer.concat(await z.outputStream.toArray());
};

before(async () => {
  data = await fsp.mkdtemp(path.join(os.tmpdir(), 'by-app-'));
  for (const v of [8, 21, 25]) {
    await fsp.mkdir(path.join(data, 'java', String(v), 'bin'), { recursive: true });
    await fsp.copyFile(path.join(here, 'fake-java.js'), path.join(data, 'java', String(v), 'bin', 'java'));
    await fsp.chmod(path.join(data, 'java', String(v), 'bin', 'java'), 0o755);
  }
  // The copied script has no .js name, so make sure it is treated as CommonJS.
  await fsp.writeFile(path.join(data, 'package.json'), '{"type":"commonjs"}');
  app = await createApp({ dataDir: data, portMin: 25565, portMax: 25580 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => {
  await app.close();
  await fsp.rm(data, { recursive: true, force: true });
});

test('nothing works before signing in, and setup runs once', async () => {
  cookie = '';
  assert.equal((await call('GET', '/servers')).status, 401);
  assert.equal((await call('POST', '/setup', { password: 'short' })).status, 400);
  const r = await call('POST', '/setup', { password: 'correct horse' });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('POST', '/setup', { password: 'another one' })).status, 409);
  assert.equal((await call('POST', '/login', { password: 'nope' })).status, 401);
  assert.equal((await call('POST', '/login', { password: 'correct horse' })).status, 200);
  assert.equal((await call('POST', '/servers', {}, { origin: 'http://evil.example' })).status, 403);
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  await assert.rejects(new Promise((res, rej) => ws.on('open', res).on('error', rej)));
});

test('the page and its files are served, and nothing outside them', async () => {
  assert.match(await (await fetch(base)).text(), /<div id="app">/);
  assert.equal((await fetch(`${base}/vendor/preact.js`)).status, 200);
  assert.equal((await fetch(`${base}/..%2fserver%2fapp.js`)).status, 404);
});

test('Paper: install, run, commands, players, stop', async () => {
  assert.equal((await call('POST', '/servers', { name: 'x', type: 'paper', version: '1.21.1' })).status, 400, 'EULA is required');
  assert.deepEqual(await ok('GET', '/versions/paper'), ['1.21.1', '1.16.5']);
  const s = await make('paper');
  assert.equal((await ok('GET', `/servers/${s.id}`)).build, 'build 11', 'prefers the stable build');
  assert.equal(await fsp.readFile(path.join(dirOf(s), 'server.jar'), 'utf8'), 'jar:11');

  const events = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?server=${s.id}`, { headers: { cookie } });
  ws.on('message', (m) => events.push(JSON.parse(m)));
  await new Promise((r) => ws.on('open', r));

  await ok('POST', `/servers/${s.id}/start`);
  await status(s.id, 'running');
  assert.equal((await call('POST', `/servers/${s.id}/start`)).status, 409);
  const args = JSON.parse(await fsp.readFile(path.join(dirOf(s), 'args.json')));
  assert.deepEqual(args, ['-Xms1024M', '-Xmx1024M', '-jar', 'server.jar', 'nogui']);

  await command(s, '/say hi\nstop');
  await until(() => events.some((e) => e.type === 'line' && e.data.text.endsWith('ran say hi stop')), 'one-line command');

  await command(s, 'raw Alex joined the game');
  await command(s, 'raw <Alex> Fake joined the game');
  await until(async () => (await ok('GET', `/servers/${s.id}`)).players.length, 'join');
  assert.deepEqual((await ok('GET', `/servers/${s.id}`)).players, ['Alex']);
  await until(() => events.some((e) => e.type === 'sample' && e.data.memory > 0), 'stats');

  await command(s, 'stop');
  await status(s.id, 'offline');
  assert.deepEqual((await ok('GET', `/servers/${s.id}`)).players, []);
  ws.close();
});

test('a crash is reported', async () => {
  const s = await make('vanilla');
  await ok('PATCH', `/servers/${s.id}`, { autoRestart: false });
  await ok('POST', `/servers/${s.id}/start`);
  await status(s.id, 'running');
  await command(s, 'crash');
  await status(s.id, 'crashed');
  assert.equal((await call('GET', `/servers/${s.id}/addons`)).status, 400, 'vanilla has no mods');
});

test('a backup fails, rather than copying a half-saved world, when the server dies while saving', async () => {
  const s = await make('vanilla', '1.21.1', 'dies');
  const at = `/servers/${s.id}`;
  await ok('PATCH', at, { autoRestart: false });
  await ok('POST', `${at}/worlds/import?name=w.zip`, await zipOf({ 'w/level.dat': level('1.21.1') }));
  await ok('POST', `${at}/start`);
  await status(s.id, 'running');
  await command(s, 'crash on save');
  const r = await call('POST', `${at}/backups`);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /before it finished saving/);
  assert.deepEqual(await ok('GET', `${at}/backups`), []);
});

test('NeoForge runs its installer and starts from the args file', async () => {
  const s = await make('neoforge');
  await ok('POST', `/servers/${s.id}/start`);
  await status(s.id, 'running');
  const args = JSON.parse(await fsp.readFile(path.join(dirOf(s), 'args.json')));
  assert.equal(args[2], '@libraries/net/neoforged/neoforge/21.1.77/unix_args.txt');
  assert.equal(fs.existsSync(path.join(dirOf(s), 'neoforge-21.1.77-installer.jar')), false);
  await ok('POST', `/servers/${s.id}/stop`);
  await status(s.id, 'offline');
});

test('Modrinth: search, install with dependencies, update, turn off, remove', async () => {
  const s = await make('fabric');
  const at = `/servers/${s.id}/addons`;
  await ok('GET', `${at}/search?query=sodium`);
  const facets = JSON.parse(new URL(calls.findLast((c) => c.includes('/search'))).searchParams.get('facets'));
  assert.deepEqual(facets.slice(0, 3), [['categories:fabric'], ['versions:1.21.1'], ['project_type:mod']]);

  assert.deepEqual((await ok('POST', `${at}/install`, { projectId: 'AAA' })).added, ['sodium-extra-1.1.jar', 'fabric-api-2.0.jar']);
  assert.equal((await call('POST', `${at}/install`, { projectId: 'AAA' })).status, 409);

  assert.deepEqual((await ok('POST', `${at}/install`, { projectId: 'CCC' })).missing, ['Gone'], 'says what it could not find');
  await ok('POST', `${at}/remove`, { file: 'needs-gone-1.0.jar' });

  // An old jar uploaded by hand is recognised and can be updated.
  await ok('POST', `${at}/remove`, { file: 'sodium-extra-1.1.jar' });
  await ok('PUT', `/servers/${s.id}/files/upload?path=mods/my-old.jar`, Buffer.from('jar:AAA-1.0'));
  const list = await ok('GET', at);
  assert.deepEqual(list.items.map((i) => i.title), ['Fabric API', 'Sodium Extra']);
  assert.deepEqual(Object.keys(await ok('GET', `${at}/updates`)), ['my-old.jar']);
  await ok('POST', `${at}/update`, { file: 'my-old.jar' });
  await ok('POST', `${at}/toggle`, { file: 'fabric-api-2.0.jar' });
  assert.deepEqual((await fsp.readdir(path.join(dirOf(s), 'mods'))).sort(), ['fabric-api-2.0.jar.disabled', 'sodium-extra-1.1.jar']);
  assert.equal((await call('POST', `${at}/remove`, { file: '../server.jar' })).status, 400);

  await ok('PUT', `/servers/${s.id}/files/upload?path=mods/other.jar`, Buffer.from('new'));
  broken.add('modrinth');
  assert.equal((await ok('GET', at)).offline, true);
  assert.equal((await call('GET', `${at}/search`)).status, 502);
  broken.clear();
});

test('worlds: import, never overwrite, switch, back up, restore', async () => {
  const s = await make('paper', '1.21.1', 'worlds');
  const at = `/servers/${s.id}`;
  const zip = await zipOf({ 'server/myworld/level.dat': level('1.20.4'), 'server/myworld/region/r.mca': 'R', 'server/myworld_nether/level.dat': level('1.20.4'), 'server/myworld_nether/DIM-1/r.mca': 'N', 'server/server.properties': 'x=1' });
  const got = await ok('POST', `${at}/worlds/import?name=old.zip`, zip);
  assert.deepEqual(got, { name: 'myworld', version: '1.20.4', title: 'Old' });
  assert.equal((await ok('POST', `${at}/worlds/import?name=old.zip`, zip)).name, 'myworld-2');
  assert.ok(fs.existsSync(path.join(dirOf(s), 'myworld-2_nether/DIM-1/r.mca')));

  // A zip of a world's contents with no folder around them.
  assert.equal((await ok('POST', `${at}/worlds/import?name=${encodeURIComponent('Flat One.zip')}`, await zipOf({ 'level.dat': level('1.21.1') }))).name, 'Flat One');
  const list = await ok('GET', `${at}/worlds`);
  assert.deepEqual(list.map((w) => [w.name, w.active]), [['Flat One', true], ['myworld', false], ['myworld-2', false]]);

  await ok('POST', `${at}/worlds/activate`, { name: 'myworld' });
  assert.equal((await call('POST', `${at}/worlds/delete`, { name: 'myworld' })).status, 400);
  await ok('POST', `${at}/worlds/delete`, { name: 'myworld-2' });
  assert.equal(fs.existsSync(path.join(dirOf(s), 'myworld-2_nether')), false);

  await ok('POST', `${at}/start`);
  await status(s.id, 'running');
  assert.equal((await call('POST', `${at}/worlds/activate`, { name: 'Flat One' })).status, 409);
  const { file } = await ok('POST', `${at}/backups`);
  const log = app.manager.get(s.id).log.map((l) => l.text).join('\n');
  assert.match(log, /ran save-off[\s\S]*Saved the game/);
  await until(() => app.manager.get(s.id).log.some((l) => l.text.endsWith('ran save-on')), 'saving back on');
  await ok('POST', `${at}/stop`);
  await status(s.id, 'offline');

  await ok('POST', `${at}/backups/restore`, { file });
  const after = await ok('GET', `${at}/worlds`);
  assert.equal(after[0].name, 'myworld-2');
  assert.equal(await fsp.readFile(path.join(dirOf(s), 'myworld-2_nether/DIM-1/r.mca'), 'utf8'), 'N');
  assert.equal((await call('GET', `${at}/worlds/download?name=myworld`)).data.subarray(0, 2).toString(), 'PK');

  assert.match((await call('POST', `${at}/worlds/import?name=a.zip`, await zipOf({ 'a.txt': 'hi' }))).data.error, /no Minecraft world/);
  assert.match((await call('POST', `${at}/worlds/import?name=a.zip`, await zipOf({ 'w/level.dat': 'x', 'w/db/CURRENT': 'x' }))).data.error, /Bedrock/);
  assert.match((await call('POST', `${at}/worlds/import?name=a.zip`, Buffer.from('not a zip'))).data.error, /damaged/);
  assert.deepEqual(await fsp.readdir(path.join(data, 'tmp')), []);
});

test('new worlds: superflat on a new server and on an existing one', async () => {
  const props = async (s) => fsp.readFile(path.join(dirOf(s), 'server.properties'), 'utf8');
  assert.equal((await call('POST', '/servers', { name: 'x', type: 'paper', version: '1.21.1', eula: true, worldType: 'cube' })).status, 400);
  const s = await ok('POST', '/servers', { name: 'flat', type: 'paper', version: '1.21.1', memoryMb: 1024, eula: true, worldType: 'flat', seed: '42' });
  await status(s.id, 'offline');
  await until(async () => (await ok('GET', `/servers/${s.id}`)).installed, 'install');
  assert.match(await props(s), /level-type=flat\nlevel-seed=42/);
  const at = `/servers/${s.id}`;
  assert.deepEqual((await ok('GET', `${at}/worlds`)).map((w) => [w.name, w.pending]), [['world', true]]);
  await ok('POST', `${at}/worlds/import?name=w.zip`, await zipOf({ 'old/level.dat': level('1.21.1') }));
  assert.equal((await call('POST', `${at}/worlds/create`, { name: 'old' })).status, 409);
  assert.equal((await call('POST', `${at}/worlds/create`, { name: '../x' })).status, 400);
  await ok('POST', `${at}/worlds/create`, { name: 'Build land', worldType: 'flat' });
  assert.match(await props(s), /generate-structures=true/);
  await ok('POST', `${at}/worlds/create`, { name: 'Empty land', worldType: 'flat', structures: false });
  assert.match(await props(s), /generate-structures=false/);
  await ok('POST', `${at}/worlds/create`, { name: 'Build land', worldType: 'flat' });
  assert.match(await props(s), /generate-structures=true/);
  assert.match(await props(s), /level-type=flat\nlevel-seed=\n/);
  assert.deepEqual((await ok('GET', `${at}/worlds`)).map((w) => [w.name, w.active, Boolean(w.pending)]), [['Build land', true, true], ['old', false, false]]);
  assert.equal((await call('GET', `${at}/worlds/download?name=Build%20land`)).status, 404);
});

test('import a whole server: detects it, keeps its files and settings', async () => {
  const send = async (files, name = 'my old.zip') => call('POST', `/imports?name=${encodeURIComponent(name)}`, await zipOf(files));
  const got = await send({
    'My Server/server.properties': 'motd=Hello\nserver-port=25999\nserver-ip=10.0.0.5\nlevel-name=land\n', 'My Server/eula.txt': 'eula=false',
    'My Server/land/level.dat': level('1.21.1'), 'My Server/.fabric/x': '', 'My Server/mods/a.jar': 'A', 'My Server/server.jar': 'old', 'My Server/ops.json': '[{"name":"Alex"}]',
  });
  assert.equal(got.status, 200, JSON.stringify(got.data));
  const { id, ...found } = got.data;
  assert.deepEqual(found, { motd: 'Hello', type: 'fabric', version: '1.21.1', world: 'land', mods: 1, plugins: 0 });

  const input = { name: 'back', type: 'fabric', version: '1.21.1', memoryMb: 1024, eula: true, importId: id };
  assert.equal((await call('POST', '/servers', { ...input, memoryMb: 1 })).status, 400, 'a refused form keeps the upload');
  const s = await ok('POST', '/servers', input);
  await until(async () => (await ok('GET', `/servers/${s.id}`)).installed, 'install');
  const props = await fsp.readFile(path.join(dirOf(s), 'server.properties'), 'utf8');
  assert.match(props, /motd=Hello/);
  assert.match(props, new RegExp(`server-port=${s.port}\\n`));
  assert.match(props, /server-ip=\n/);
  assert.doesNotMatch(props, /level-type/);
  assert.equal(await fsp.readFile(path.join(dirOf(s), 'server.jar'), 'utf8'), 'jar:fabric');
  assert.equal(await fsp.readFile(path.join(dirOf(s), 'eula.txt'), 'utf8'), 'eula=true\n');
  assert.equal((await ok('GET', `/servers/${s.id}/worlds`))[0].name, 'land');
  assert.deepEqual((await ok('GET', `/servers/${s.id}/people`)).ops, ['Alex']);
  assert.equal((await call('POST', '/servers', input)).status, 404, 'an upload is used once');

  // No folder around the files, and older or other kinds of servers.
  const kinds = [
    [{ 'server.properties': '', 'paper.yml': '', 'version_history.json': '{"currentVersion":"git-Paper-794 (MC: 1.16.5)"}' }, 'paper', '1.16.5'],
    [{ 'server.properties': '', 'libraries/net/neoforged/neoforge/21.1.77/x': '' }, 'neoforge', '1.21.1'],
    [{ 'server.properties': '', 'forge-1.12.2-14.23.5.2859.jar': '' }, 'forge', '1.12.2'],
    [{ 'server.properties': '', 'versions/1.21.1/x': '', 'versions/1.9.4/x': '' }, 'vanilla', '1.21.1'],
    [{ 'server.properties': '', 'mods/a.jar': '' }, null, null],
  ];
  for (const [files, type, version] of kinds) {
    const { data: d } = await send(files);
    assert.deepEqual([d.type, d.version], [type, version]);
    await ok('DELETE', `/imports/${d.id}`);
  }
  assert.match((await send({ 'w/level.dat': level('1.21.1') })).data.error, /Worlds tab/);
  assert.deepEqual(await fsp.readdir(path.join(data, 'tmp')), []);
});

test('files: upload, list, edit, rename, unpack, download, delete', async () => {
  const s = await make('vanilla', '1.21.1', 'files');
  const at = `/servers/${s.id}/files`;
  const big = Buffer.alloc(5 * 1024 * 1024, 7);
  await ok('PUT', `${at}/upload?path=deep/dir/big.bin`, big);
  assert.ok((await call('GET', `${at}/download?path=deep/dir/big.bin`)).data.equals(big));
  await ok('PUT', `${at}/text?path=a.txt`, { text: 'hé' });
  assert.equal((await ok('GET', `${at}/text?path=a.txt`)).text, 'hé');
  await ok('POST', `${at}/rename`, { path: 'a.txt', name: 'b.txt' });
  assert.equal((await call('POST', `${at}/rename`, { path: 'b.txt', name: '../c' })).status, 400);
  await ok('PUT', `${at}/upload?path=pack.zip`, await zipOf({ 'cfg/x.txt': '1' }));
  await ok('POST', `${at}/extract`, { path: 'pack.zip' });
  assert.deepEqual((await ok('GET', `${at}?path=cfg`)).map((f) => f.name), ['x.txt']);
  await ok('DELETE', `${at}?path=deep`);
  assert.equal((await call('DELETE', `${at}?path=`)).status, 400);
  for (const p of ['../../auth.json', '/../../servers.json']) {
    assert.equal((await call('GET', `${at}/text?path=${encodeURIComponent(p)}`)).status, 403);
    assert.equal((await call('PUT', `${at}/upload?path=${encodeURIComponent(p)}`, Buffer.from('x'))).status, 403);
  }
});

test('settings: ports are unique, game settings are checked, versions can change', async () => {
  const s = await make('paper', '1.16.5', 'settings');
  const at = `/servers/${s.id}`;
  assert.equal((await ok('GET', at)).java, 8);
  const other = (await ok('GET', '/servers')).find((x) => x.id !== s.id);
  assert.equal((await call('PATCH', at, { port: other.port })).status, 400);
  assert.equal((await call('PATCH', at, { memoryMb: 'abc' })).status, 400);
  await ok('PUT', `${at}/properties`, { motd: 'Hi', 'max-players': '30', hardcore: true });
  assert.equal((await ok('GET', `${at}/properties`))['max-players'], '30');
  assert.equal((await call('PUT', `${at}/properties`, { 'rcon.password': 'x' })).status, 400);
  assert.equal((await call('PUT', `${at}/properties`, { constructor: 'x' })).status, 400);

  await ok('POST', `${at}/worlds/import?name=w.zip`, await zipOf({ 'w/level.dat': level('1.16.5') }));
  await ok('POST', `${at}/install`, { type: 'fabric', version: '1.21.1' });
  const now = await ok('GET', at);
  assert.deepEqual([now.type, now.version, now.java, now.build], ['fabric', '1.21.1', 21, 'loader 0.16.9']);
  assert.equal((await ok('GET', `${at}/backups`)).length, 1, 'the world is backed up before a version change');

  await ok('DELETE', `${at}?keepBackups=1`);
  assert.equal(fs.existsSync(dirOf(s)), false);
  assert.equal(fs.existsSync(path.join(data, 'backups', s.id)), true);
  assert.equal((await call('GET', at)).status, 404);
});

test('servers survive a restart of the panel', async () => {
  const again = await createApp({ dataDir: data, portMin: 25565, portMax: 25580 });
  assert.deepEqual(again.manager.list().map((s) => s.id).sort(), app.manager.list().map((s) => s.id).sort());
  assert.equal(again.auth.ready, true);
  await again.close();
});
