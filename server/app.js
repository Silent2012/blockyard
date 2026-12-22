import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Auth, sameOrigin } from './auth.js';
import { Manager, cores } from './manager.js';
import { providers, provider } from './providers.js';
import { extract, isArchive, zipTo } from './archive.js';
import { readProps, writeProps } from './properties.js';
import * as modrinth from './modrinth.js';
import * as worlds from './worlds.js';
import { exists, readJson, safeName, safePath, UserError } from './util.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
const CSP = "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";
const EDIT_LIMIT = 2 * 1024 * 1024;

const PROPS = {
  motd: 'text', difficulty: ['peaceful', 'easy', 'normal', 'hard'], gamemode: ['survival', 'creative', 'adventure', 'spectator'],
  'max-players': [1, 1000], 'view-distance': [2, 32], 'simulation-distance': [2, 32], 'spawn-protection': [0, 1000],
  'online-mode': 'bool', 'white-list': 'bool', hardcore: 'bool', 'allow-flight': 'bool', 'enable-command-block': 'bool',
};

function checkProps(input) {
  const out = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const rule = Object.hasOwn(PROPS, k) ? PROPS[k] : null;
    if (!rule) throw new UserError(`${k} cannot be changed here.`);
    if (rule === 'bool') out[k] = v === true || v === 'true';
    else if (rule === 'text') out[k] = String(v).slice(0, 500);
    else if (typeof rule[0] === 'number') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < rule[0] || n > rule[1]) throw new UserError(`${k} must be between ${rule[0]} and ${rule[1]}.`);
      out[k] = n;
    } else {
      if (!rule.includes(v)) throw new UserError(`${k} must be one of: ${rule.join(', ')}.`);
      out[k] = v;
    }
  }
  return out;
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > EDIT_LIMIT * 2) throw new UserError('That is too large to send.', 413);
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (v && typeof v === 'object') return v;
  } catch { /* handled below */ }
  throw new UserError('The request was not valid JSON.');
}

const attachment = (name) => `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export async function createApp({ dataDir, portMin, portMax }) {
  await fsp.mkdir(dataDir, { recursive: true });
  const auth = new Auth(dataDir);
  await auth.load();
  const manager = new Manager(dataDir, { portMin, portMax });
  await manager.load();

  const routes = [];
  const on = (method, pattern, fn) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
    routes.push({ method, re, keys, fn });
  };
  /** Route on one server: fn gets the instance first. */
  const onServer = (method, sub, fn) => on(method, `/api/servers/:id${sub}`, (c) => fn(manager.get(c.params.id), c));

  async function receive(req) {
    const tmp = path.join(manager.paths.tmp, crypto.randomBytes(8).toString('hex'));
    try {
      await pipeline(req, fs.createWriteStream(tmp));
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw e;
    }
    return tmp;
  }

  on('GET', '/api/versions/:type', async ({ params }) => provider(params.type).versions());
  on('GET', '/api/system', async () => {
    const d = await fsp.statfs(dataDir);
    return {
      cores, memory: os.totalmem(), freeMemory: os.freemem(), load: os.loadavg()[0],
      disk: d.blocks * d.bsize, freeDisk: d.bavail * d.bsize, ports: manager.ports,
      types: Object.entries(providers).map(([id, p]) => ({ id, label: p.label, addon: p.addons?.noun ?? null })),
    };
  });
  on('GET', '/api/servers', async () => manager.list());
  on('POST', '/api/servers', async ({ req }) => (await manager.create(await body(req))).view());
  on('POST', '/api/imports', async ({ req, query }) => {
    const name = safeName(query.get('name'), 'server.zip');
    if (!isArchive(name)) throw new UserError('Use a .zip, .tar, .tar.gz or .tgz file.');
    const tmp = await receive(req);
    try {
      return await manager.imports.add(tmp, name);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  });
  on('DELETE', '/api/imports/:id', ({ params }) => manager.imports.drop(params.id));

  onServer('GET', '', async (s) => s.view());
  onServer('PATCH', '', async (s, { req }) => {
    const input = await body(req);
    const next = manager.check(input, s);
    if (next.port !== undefined && next.port !== s.meta.port && s.child) throw new UserError('Stop the server before changing its port.', 409);
    Object.assign(s.meta, next);
    await manager.save();
    s.changed();
    return s.view();
  });
  onServer('DELETE', '', async (s, { query }) => manager.remove(s.meta.id, query.get('keepBackups') === '1'));
  onServer('POST', '/start', (s) => s.start());
  onServer('POST', '/stop', async (s) => void s.stop());
  onServer('POST', '/restart', async (s) => void s.restart().catch(() => {}));
  onServer('POST', '/kill', async (s) => s.kill());
  onServer('POST', '/command', async (s, { req }) => s.command((await body(req)).command));
  onServer('POST', '/install', async (s, { req }) => {
    const { type = s.meta.type, version = s.meta.version } = await body(req);
    if (s.child) throw new UserError('Stop the server first.', 409);
    if (type !== s.meta.type || version !== s.meta.version) {
      // A newer version upgrades the world for good, so keep a copy to go back to.
      if (await exists(path.join(s.dir, await worlds.activeWorld(s.dir), 'level.dat'))) await s.backup();
    }
    await s.install(type, version);
  });
  onServer('GET', '/usage', (s) => s.usage());

  onServer('GET', '/properties', async (s) => {
    const all = await readProps(s.dir);
    return Object.fromEntries(Object.keys(PROPS).filter((k) => k in all).map((k) => [k, all[k]]));
  });
  onServer('PUT', '/properties', async (s, { req }) => writeProps(s.dir, checkProps(await body(req))));

  onServer('GET', '/people', async (s) => {
    const names = async (f) => {
      const list = await readJson(path.join(s.dir, f), []).catch(() => []);
      return Array.isArray(list) ? list.map((x) => x.name).filter(Boolean) : [];
    };
    return { whitelist: await names('whitelist.json'), ops: await names('ops.json'), banned: await names('banned-players.json') };
  });

  // Files
  onServer('GET', '/files', async (s, { query }) => {
    const dir = await safePath(s.dir, query.get('path') ?? '');
    const out = [];
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const st = await fsp.lstat(path.join(dir, e.name)).catch(() => null);
      if (st) out.push({ name: e.name, dir: e.isDirectory(), size: st.size, at: st.mtimeMs, archive: e.isFile() && isArchive(e.name) });
    }
    return out.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
  });
  onServer('GET', '/files/text', async (s, { query }) => {
    const file = await safePath(s.dir, query.get('path'));
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new UserError('That is not a file.');
    if (st.size > EDIT_LIMIT) throw new UserError('That file is too large to edit here. Download it instead.');
    const buf = await fsp.readFile(file);
    if (buf.includes(0)) throw new UserError('That is not a text file. Download it instead.');
    return { text: buf.toString('utf8') };
  });
  onServer('PUT', '/files/text', async (s, { req, query }) => {
    const { text } = await body(req);
    if (typeof text !== 'string') throw new UserError('There is nothing to save.');
    await fsp.writeFile(await safePath(s.dir, query.get('path')), text);
  });
  onServer('PUT', '/files/upload', async (s, { req, query }) => {
    const dest = await safePath(s.dir, query.get('path'));
    if (dest === path.resolve(s.dir)) throw new UserError('The upload has no file name.');
    const tmp = await receive(req);
    try {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.rename(tmp, dest);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  });
  onServer('GET', '/files/download', async (s, { query, res }) => {
    const file = await safePath(s.dir, query.get('path'));
    const st = await fsp.stat(file);
    if (st.isDirectory()) {
      const name = path.basename(file);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': attachment(`${name}.zip`) });
      await zipTo(res, path.dirname(file), [name]);
    } else await sendFile(res, file);
  });
  onServer('POST', '/files/folder', async (s, { req }) => {
    const { path: rel } = await body(req);
    await fsp.mkdir(await safePath(s.dir, rel), { recursive: true });
  });
  onServer('POST', '/files/rename', async (s, { req }) => {
    const { path: rel, name } = await body(req);
    const from = await safePath(s.dir, rel);
    if (from === path.resolve(s.dir)) throw new UserError('That folder cannot be renamed.');
    if (!name || safeName(name, '') !== name) throw new UserError('That name is not valid.');
    const to = path.join(path.dirname(from), name);
    if (await exists(to)) throw new UserError('Something with that name is already there.', 409);
    await fsp.rename(from, to);
  });
  onServer('POST', '/files/extract', async (s, { req }) => {
    const { path: rel } = await body(req);
    const file = await safePath(s.dir, rel);
    await s.exclusive('Unpacking the archive', () => extract(file, path.dirname(file), path.basename(file)), { offline: true });
  });
  onServer('DELETE', '/files', async (s, { query }) => {
    const target = await safePath(s.dir, query.get('path'));
    if (target === path.resolve(s.dir)) throw new UserError('The server folder itself cannot be deleted here.');
    await fsp.rm(target, { recursive: true });
  });

  // Mods and plugins
  onServer('GET', '/addons', (s) => modrinth.listInstalled(s.meta, s.dir));
  onServer('GET', '/addons/search', (s, { query }) => modrinth.search(s.meta, Object.fromEntries(query)));
  onServer('GET', '/addons/updates', (s) => modrinth.checkUpdates(s.meta, s.dir));
  onServer('POST', '/addons/install', async (s, { req }) => {
    const { projectId } = await body(req);
    if (!projectId) throw new UserError('Choose something to install.');
    return s.exclusive('Installing from Modrinth', () => modrinth.install(s.meta, s.dir, String(projectId)));
  });
  for (const act of ['update', 'toggle', 'remove']) {
    onServer('POST', `/addons/${act}`, async (s, { req }) => {
      const { file } = await body(req);
      return s.exclusive('Changing installed files', () => modrinth[act](s.meta, s.dir, String(file)));
    });
  }

  // Worlds and backups
  onServer('GET', '/worlds', (s) => worlds.listWorlds(s.dir));
  onServer('POST', '/worlds/import', async (s, { req, query }) => {
    const name = safeName(query.get('name'), 'world.zip');
    if (!isArchive(name)) throw new UserError('Use a .zip, .tar, .tar.gz or .tgz file.');
    if (s.child) throw new UserError('Stop the server before importing a world.', 409);
    const tmp = await receive(req);
    try {
      return await s.exclusive('Importing the world', () => worlds.importWorld(s.dir, manager.paths.tmp, tmp, name), { offline: true });
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  });
  onServer('POST', '/worlds/create', async (s, { req }) => {
    const input = await body(req);
    return s.exclusive('Setting up the new world', () => worlds.createWorld(s.dir, input), { offline: true });
  });
  onServer('POST', '/worlds/activate', async (s, { req }) => {
    const { name } = await body(req);
    await s.exclusive('Switching worlds', () => worlds.activateWorld(s.dir, name), { offline: true });
  });
  onServer('POST', '/worlds/delete', async (s, { req }) => {
    const { name } = await body(req);
    await s.exclusive('Deleting the world', () => worlds.deleteWorld(s.dir, name), { offline: true });
  });
  onServer('GET', '/worlds/download', async (s, { query, res }) => {
    const name = query.get('name');
    if (!(await worlds.listWorlds(s.dir)).some((w) => w.name === name && !w.pending)) throw new UserError('That world is no longer there.', 404);
    await s.exclusive('Zipping the world', () => s.quiesced(() => {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': attachment(`${name}.zip`) });
      return worlds.zipWorld(s.dir, name, res);
    }));
  });
  onServer('GET', '/backups', (s) => worlds.listBackups(s.backups));
  onServer('POST', '/backups', (s) => s.backup());
  onServer('POST', '/backups/restore', async (s, { req }) => {
    const { file } = await body(req);
    const full = await worlds.backupPath(s.backups, file);
    return s.exclusive('Restoring the backup', () => worlds.importWorld(s.dir, manager.paths.tmp, full, file), { offline: true });
  });
  onServer('POST', '/backups/delete', async (s, { req }) => fsp.rm(await worlds.backupPath(s.backups, (await body(req)).file)));
  onServer('GET', '/backups/download', async (s, { query, res }) => sendFile(res, await worlds.backupPath(s.backups, query.get('file'))));

  async function sendFile(res, file) {
    const st = await fsp.stat(file);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Content-Disposition': attachment(path.basename(file)) });
    // A log can grow while it is being sent, so stop at the size we promised.
    if (!st.size) return void res.end();
    await pipeline(fs.createReadStream(file, { end: st.size - 1 }), res);
  }

  function json(res, status, data, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(data ?? { ok: true }));
  }

  async function publicFile(url, res) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.join(PUBLIC, path.normalize(rel));
    const st = file.startsWith(PUBLIC + path.sep) ? await fsp.stat(file).catch(() => null) : null;
    if (!st?.isFile()) throw new UserError('Not found.', 404);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': st.size,
      'Cache-Control': file.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache',
    });
    await pipeline(fs.createReadStream(file), res);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', CSP);
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new UserError('Not found.', 404);
      return publicFile(url, res);
    }
    if (req.method !== 'GET' && !sameOrigin(req)) throw new UserError('That request came from another site.', 403);

    const key = `${req.method} ${url.pathname}`;
    if (key === 'GET /api/session') return json(res, 200, { ready: auth.ready, signedIn: auth.check(req) });
    if (key === 'POST /api/setup') return json(res, 200, null, { 'Set-Cookie': await auth.setup((await body(req)).password) });
    if (key === 'POST /api/login') return json(res, 200, null, { 'Set-Cookie': await auth.login((await body(req)).password, req.socket.remoteAddress) });
    if (!auth.check(req)) throw new UserError('Sign in first.', 401);
    if (key === 'POST /api/logout') return json(res, 200, null, { 'Set-Cookie': await auth.logout(req) });

    for (const r of routes) {
      const m = r.method === req.method && r.re.exec(url.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const out = await r.fn({ req, res, params, query: url.searchParams });
      if (!res.headersSent) json(res, 200, out);
      return;
    }
    throw new UserError('Not found.', 404);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const gone = e.code === 'ERR_STREAM_PREMATURE_CLOSE' || e.code === 'ECONNRESET';
      if (res.headersSent || gone) return void res.destroy();
      if (e instanceof UserError) return json(res, e.status, { error: e.message }, { Connection: 'close' });
      if (e.code === 'ENOENT') return json(res, 404, { error: 'That is no longer there.' });
      if (e.code === 'ENOSPC') return json(res, 507, { error: 'The disk is full.' }, { Connection: 'close' });
      if (['ENOTDIR', 'EISDIR', 'EEXIST', 'ENOTEMPTY'].includes(e.code)) return json(res, 409, { error: 'A file or folder with that name is in the way.' });
      if (e instanceof URIError) return json(res, 400, { error: 'That address is not valid.' });
      console.error(e);
      json(res, 500, { error: 'Something broke in the panel. Its container log has the details.' }, { Connection: 'close' });
    });
  });
  server.requestTimeout = 0; // world uploads can take longer than Node's five-minute default

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws' || !sameOrigin(req) || !auth.check(req)) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => subscribe(ws, url.searchParams.get('server')));
  });

  function subscribe(ws, id) {
    ws.on('error', () => {});
    const send = (type, data) => ws.readyState === 1 && ws.send(JSON.stringify({ type, data }));
    send('servers', manager.list());
    const change = (i) => send('server', i.view());
    const removed = (x) => send('removed', x);
    manager.on('change', change).on('removed', removed);
    const inst = manager.map.get(id);
    const line = (l) => send('line', l);
    const sample = (s) => send('sample', { ...s, peaks: inst.peaks });
    if (inst) {
      send('history', { log: inst.log, samples: inst.samples, peaks: inst.peaks });
      inst.on('line', line).on('sample', sample);
    }
    ws.on('close', () => {
      manager.off('change', change).off('removed', removed);
      inst?.off('line', line).off('sample', sample);
    });
  }

  const ping = setInterval(() => wss.clients.forEach((c) => c.ping()), 30_000);
  ping.unref();

  return {
    server, manager, auth,
    async close() {
      clearInterval(ping);
      wss.clients.forEach((c) => c.terminate());
      server.close();
      server.closeAllConnections();
      await manager.stopAll();
    },
  };
}
