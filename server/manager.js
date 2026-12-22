import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Imports } from './imports.js';
import { ensureJava } from './java.js';
import { provider, requiredJava } from './providers.js';
import { writeProps } from './properties.js';
import * as worlds from './worlds.js';
import { dirSize, readJson, writeJson, UserError } from './util.js';

const LOG_LINES = 1000;
const SAMPLE_MS = 2000;
const SAMPLES = 180; // six minutes
const PEAK_MS = 5 * 60_000;
const STOP_TIMEOUT = 90_000;
const SAVE_TIMEOUT = 5 * 60_000; // a large world on a small machine can be slow
const TICKS = 100; // USER_HZ, fixed at 100 on every Linux build Node supports

// "[12:00:00] [Server thread/INFO]: Bob joined the game". Chat has "<Bob>" after the colon.
const PREFIX = String.raw`^\[[^\]]*\](?: ?\[[^\]]*\])*: `;
const JOINED = new RegExp(`${PREFIX}(\\S{1,24}) joined the game$`);
const LEFT = new RegExp(`${PREFIX}(\\S{1,24}) left the game$`);
const READY = new RegExp(`${PREFIX}Done \\([\\d.,]+s\\)!`);
const SAVED = new RegExp(`${PREFIX}Saved the (?:game|world)`);
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export const cores = os.availableParallelism();

export class Instance extends EventEmitter {
  constructor(meta, paths, save) {
    super();
    this.setMaxListeners(0);
    this.meta = meta;
    this.paths = paths;
    this.dir = path.join(paths.servers, meta.id);
    this.backups = path.join(paths.backups, meta.id);
    this.save = save;
    this.status = 'offline';
    this.task = null;
    this.log = [];
    this.lineId = 0;
    this.players = new Set();
    this.samples = [];
    this.peaks = [];
    this.crashes = [];
    this.busy = null;
  }

  view() {
    const { launch, ...meta } = this.meta;
    return {
      ...meta, status: this.status, task: this.task, installed: Boolean(launch), build: launch?.build ?? null,
      players: [...this.players], startedAt: this.startedAt ?? null, stats: this.samples.at(-1) ?? null,
      addon: provider(meta.type).addons?.noun ?? null, typeLabel: provider(meta.type).label,
    };
  }

  changed() {
    this.emit('change');
  }

  write(text, kind = 'out') {
    const line = { id: ++this.lineId, text: text.replace(ANSI, '').slice(0, 4000), kind };
    this.log.push(line);
    if (this.log.length > LOG_LINES) this.log.shift();
    this.emit('line', line);
  }

  setStatus(status) {
    this.status = status;
    this.changed();
  }

  setTask(label, progress = null) {
    // Only tell browsers about whole-percent steps.
    const pct = progress === null ? null : Math.floor(progress * 100);
    if (this.task?.label === label && this.task?.progress === pct) return;
    this.task = label ? { label, progress: pct } : null;
    this.changed();
  }

  /** Run one file-changing job at a time. */
  async exclusive(label, fn, { offline = false } = {}) {
    if (this.deleted) throw new UserError('That server was deleted.', 404);
    if (this.busy) throw new UserError(`Wait for this to finish first: ${this.busy}.`, 409);
    if (offline && this.child) throw new UserError('Stop the server first.', 409);
    this.busy = label;
    this.setTask(label);
    try {
      return await fn();
    } finally {
      this.busy = null;
      this.setTask(null);
    }
  }

  async install(type, version) {
    const p = provider(type);
    if (!(await p.versions()).includes(version)) throw new UserError(`${p.label} does not support Minecraft ${version}.`);
    return this.exclusive(`Installing ${p.label} ${version}`, async () => {
      this.setStatus('installing');
      try {
        const major = await requiredJava(version);
        const java = await ensureJava(this.paths.java, major, (f) => this.setTask(`Downloading Java ${major}`, f));
        await fsp.mkdir(this.dir, { recursive: true });
        this.write(`Installing ${p.label} ${version} with Java ${major}`, 'panel');
        const launch = await p.install({
          dir: this.dir, version, java,
          progress: (f) => this.setTask(`Downloading ${p.label} ${version}`, f),
          log: (l) => {
            this.setTask(`Running the ${p.label} installer`);
            this.write(l);
          },
        });
        Object.assign(this.meta, { type, version, java: major, launch });
        await this.save();
        this.write(`Installed ${p.label} ${version} (${launch.build})`, 'panel');
      } catch (e) {
        this.write(`Install failed: ${e.message}`, 'error');
        throw e;
      } finally {
        this.setStatus('offline');
      }
    }, { offline: true });
  }

  async start() {
    if (this.child || this.status === 'starting') throw new UserError('The server is already running.', 409);
    if (!this.meta.launch) throw new UserError('The server is not installed yet. Choose Install again.');
    clearTimeout(this.restartTimer);
    await this.exclusive('Getting ready to start', async () => {
      this.setStatus('starting');
      try {
        const { memoryMb, jvmArgs, launch, java: major, port } = this.meta;
        const java = await ensureJava(this.paths.java, major, (f) => this.setTask(`Downloading Java ${major}`, f));
        await writeProps(this.dir, { 'server-port': port });
        const args = [
          `-Xms${Math.min(memoryMb, 1024)}M`, `-Xmx${memoryMb}M`,
          ...(jvmArgs || '').split(/\s+/).filter(Boolean),
          ...(launch.kind === 'args' ? [`@${launch.path}`] : ['-jar', launch.path]),
          'nogui',
        ];
        this.spawn(java, args);
      } catch (e) {
        this.write(`Could not start: ${e.message}`, 'error');
        this.setStatus('offline');
        throw e;
      }
    });
  }

  spawn(java, args) {
    this.write('Starting the server', 'panel');
    this.stopping = false;
    const child = spawn(java, args, { cwd: this.dir, stdio: 'pipe', env: { ...process.env, TERM: 'dumb' } });
    this.child = child;
    this.startedAt = Date.now();
    this.samples = [];
    this.closed = new Promise((r) => (this.markClosed = r));
    for (const s of [child.stdout, child.stderr]) {
      s.setEncoding('utf8');
      let rest = '';
      s.on('data', (d) => {
        const lines = (rest + d).split(/\r?\n/);
        rest = lines.pop();
        lines.forEach((l) => this.onLine(l));
      });
      s.on('end', () => rest && this.onLine(rest));
    }
    child.stdin.on('error', () => {}); // the process can exit between our check and the write
    child.on('error', (e) => this.write(`Could not run Java: ${e.message}`, 'error'));
    child.on('close', (code, signal) => this.onClose(code, signal));
    this.sampler = setInterval(() => this.sample(), SAMPLE_MS);
    this.lastCpu = null;
    this.changed();
  }

  onLine(text) {
    const clean = text.replace(ANSI, '');
    if (!clean.trim()) return;
    this.write(clean);
    let m;
    if (this.status === 'starting' && READY.test(clean)) this.setStatus('running');
    else if ((m = JOINED.exec(clean))) {
      this.players.add(m[1]);
      this.notePeak();
      this.changed();
    } else if ((m = LEFT.exec(clean))) {
      this.players.delete(m[1]);
      this.changed();
    } else if (SAVED.test(clean)) this.emit('saved');
  }

  onClose(code, signal) {
    clearInterval(this.sampler);
    clearTimeout(this.killTimer);
    this.child = null;
    this.startedAt = null;
    this.players.clear();
    this.samples = [];
    const clean = this.stopping || code === 0;
    this.write(clean ? 'Server stopped' : `Server stopped unexpectedly (${signal ?? `exit code ${code}`})`, clean ? 'panel' : 'error');
    this.setStatus(clean ? 'offline' : 'crashed');
    this.markClosed();
    if (!clean && this.meta.autoRestart) this.restartAfterCrash();
  }

  restartAfterCrash() {
    const now = Date.now();
    this.crashes = this.crashes.filter((t) => now - t < 10 * 60_000);
    if (this.crashes.length >= 3) {
      this.write('It crashed too often, so it will stay off until you start it.', 'error');
      return;
    }
    this.crashes.push(now);
    this.write('Restarting in 10 seconds', 'panel');
    this.restartTimer = setTimeout(() => this.start().catch(() => {}), 10_000);
  }

  command(text) {
    if (!this.child) throw new UserError('The server is not running.', 409);
    const line = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!line) return;
    this.write(line, 'input');
    // Typing "stop" must not look like a crash or trigger a restart.
    if (/^\/?stop$/i.test(line)) return void this.stop();
    this.child.stdin.write(line.replace(/^\//, '') + '\n');
  }

  async stop() {
    clearTimeout(this.restartTimer);
    if (!this.child) return;
    if (!this.stopping) {
      this.stopping = true;
      this.setStatus('stopping');
      this.child.stdin.write('stop\n');
      const child = this.child;
      this.killTimer = setTimeout(() => {
        this.write('It did not stop in time, so it was forced to quit.', 'error');
        child.kill('SIGKILL');
      }, STOP_TIMEOUT);
    }
    await this.closed;
  }

  kill() {
    clearTimeout(this.restartTimer);
    if (!this.child) return;
    this.stopping = true;
    this.child.kill('SIGKILL');
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  notePeak() {
    const at = Math.floor(Date.now() / PEAK_MS) * PEAK_MS;
    const last = this.peaks.at(-1);
    if (last?.at === at) last.players = Math.max(last.players, this.players.size);
    else this.peaks.push({ at, players: this.players.size });
    if (this.peaks.length > 24) this.peaks.shift();
  }

  async sample() {
    const pid = this.child?.pid;
    if (!pid) return;
    try {
      const [stat, statm] = await Promise.all([fsp.readFile(`/proc/${pid}/stat`, 'utf8'), fsp.readFile(`/proc/${pid}/statm`, 'utf8')]);
      // The name in field 2 can contain spaces, so count from its closing bracket.
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const now = { at: performance.now(), ticks: Number(f[11]) + Number(f[12]) };
      const last = this.lastCpu;
      this.lastCpu = now;
      if (!last || this.child?.pid !== pid) return;
      const cpu = ((now.ticks - last.ticks) / TICKS / ((now.at - last.at) / 1000) / cores) * 100;
      const s = { at: Date.now(), cpu: Math.max(0, Math.min(100, cpu)), memory: Number(statm.split(' ')[1]) * 4096 };
      this.samples.push(s);
      if (this.samples.length > SAMPLES) this.samples.shift();
      this.notePeak();
      this.emit('sample', s);
    } catch {
      // The process ended while we were reading.
    }
  }

  /** Pause world saving while fn copies the files, so the copy is consistent. */
  async quiesced(fn) {
    if (this.status !== 'running') return fn();
    this.child.stdin.write('save-off\n');
    try {
      this.child.stdin.write('save-all flush\n');
      await this.untilSaved();
      return await fn();
    } finally {
      this.child?.stdin.write('save-on\n');
    }
  }

  untilSaved() {
    return new Promise((resolve, reject) => {
      const end = (fn, arg) => {
        clearTimeout(timer);
        this.off('saved', ok).off('change', check);
        fn(arg);
      };
      const ok = () => end(resolve);
      const check = () => this.child || end(reject, new UserError('The server stopped before it finished saving. Try again.', 409));
      const timer = setTimeout(() => end(reject, new UserError('The server took too long to save its world. Stop it and try again.', 504)), SAVE_TIMEOUT);
      this.on('saved', ok).on('change', check);
    });
  }

  backup() {
    return this.exclusive('Backing up the world', () => this.quiesced(() => worlds.createBackup(this.dir, this.backups)));
  }

  async usage() {
    if (this.usageCache && Date.now() - this.usageCache.at < 30_000) return this.usageCache.data;
    const folder = provider(this.meta.type).addons?.folder;
    const [total, backups, addons, list] = await Promise.all([
      dirSize(this.dir), dirSize(this.backups), folder ? dirSize(path.join(this.dir, folder)) : 0,
      worlds.listWorlds(this.dir),
    ]);
    const world = list.reduce((n, w) => n + w.size, 0);
    const data = { worlds: world, addons, backups, other: Math.max(0, total - world - addons), total: total + backups };
    this.usageCache = { at: Date.now(), data };
    return data;
  }
}

export class Manager extends EventEmitter {
  constructor(root, { portMin = 25565, portMax = 25575 } = {}) {
    super();
    this.setMaxListeners(0);
    this.ports = { min: portMin, max: portMax };
    this.paths = Object.fromEntries(['servers', 'backups', 'java', 'tmp'].map((n) => [n, path.join(root, n)]));
    this.file = path.join(root, 'servers.json');
    this.map = new Map();
    this.imports = new Imports(this.paths.tmp);
    this.saving = Promise.resolve();
  }

  async load() {
    await fsp.rm(this.paths.tmp, { recursive: true, force: true });
    for (const p of Object.values(this.paths)) await fsp.mkdir(p, { recursive: true });
    for (const meta of await readJson(this.file, [])) this.add(meta);
  }

  add(meta) {
    const inst = new Instance(meta, this.paths, () => this.save());
    inst.on('change', () => this.emit('change', inst));
    this.map.set(meta.id, inst);
    return inst;
  }

  save() {
    const next = this.saving.catch(() => {}).then(() => writeJson(this.file, [...this.map.values()].map((i) => i.meta)));
    this.saving = next;
    return next;
  }

  list() {
    return [...this.map.values()].map((i) => i.view());
  }

  get(id) {
    const inst = this.map.get(id);
    if (!inst) throw new UserError('That server does not exist.', 404);
    return inst;
  }

  freePort() {
    const used = new Set([...this.map.values()].map((i) => i.meta.port));
    for (let p = this.ports.min; p <= this.ports.max; p++) if (!used.has(p)) return p;
    throw new UserError(`All ports from ${this.ports.min} to ${this.ports.max} are in use. Delete a server or open more ports.`);
  }

  check(input, self) {
    const out = {};
    if (input.name !== undefined) {
      out.name = String(input.name).trim().slice(0, 60);
      if (!out.name) throw new UserError('Give the server a name.');
    }
    if (input.memoryMb !== undefined) {
      out.memoryMb = Math.round(Number(input.memoryMb));
      const max = Math.floor(os.totalmem() / 1048576);
      if (!(out.memoryMb >= 512 && out.memoryMb <= max)) throw new UserError(`Memory must be between 512 MB and ${max} MB.`);
    }
    if (input.port !== undefined) {
      out.port = Number(input.port);
      const { min, max } = this.ports;
      if (!Number.isInteger(out.port) || out.port < min || out.port > max) throw new UserError(`The port must be between ${min} and ${max}.`);
      const clash = [...this.map.values()].find((i) => i !== self && i.meta.port === out.port);
      if (clash) throw new UserError(`${clash.meta.name} already uses port ${out.port}.`);
    }
    if (input.jvmArgs !== undefined) out.jvmArgs = String(input.jvmArgs).trim().slice(0, 2000);
    for (const k of ['autoStart', 'autoRestart']) if (input[k] !== undefined) out[k] = Boolean(input[k]);
    return out;
  }

  async create(input) {
    if (input.eula !== true) throw new UserError("Accept Minecraft's EULA to create a server.");
    const p = provider(input.type);
    const version = String(input.version);
    if (!(await p.versions()).includes(version)) throw new UserError(`${p.label} does not support Minecraft ${version}.`);
    const fields = this.check({ name: input.name ?? '', memoryMb: input.memoryMb ?? 2048 });
    const world = worlds.newWorldProps(input);
    if (input.importId) this.imports.check(input.importId);
    const inst = this.add({
      id: crypto.randomBytes(5).toString('hex'), type: input.type, version, java: null, launch: null,
      port: this.freePort(), jvmArgs: '', autoStart: true, autoRestart: true, createdAt: Date.now(), ...fields,
    });
    try {
      if (input.importId) await this.imports.moveTo(input.importId, inst.dir);
      else await fsp.mkdir(inst.dir, { recursive: true });
      await fsp.writeFile(path.join(inst.dir, 'eula.txt'), 'eula=true\n');
      // Imported servers keep their settings, but an old machine's address would stop them from starting.
      await writeProps(inst.dir, { 'server-port': inst.meta.port, ...(input.importId ? { 'server-ip': '' } : { motd: fields.name, ...world }) });
    } catch (e) {
      this.map.delete(inst.meta.id);
      await fsp.rm(inst.dir, { recursive: true, force: true });
      throw e;
    }
    await this.save();
    // The page follows progress over the socket, and a failure is shown in the console.
    inst.install(inst.meta.type, version).catch(() => {});
    return inst;
  }

  async remove(id, keepBackups) {
    const inst = this.get(id);
    await inst.exclusive('Deleting the server', async () => {
      clearTimeout(inst.restartTimer);
      await fsp.rm(inst.dir, { recursive: true, force: true });
      if (!keepBackups) await fsp.rm(inst.backups, { recursive: true, force: true });
      this.map.delete(id);
      inst.deleted = true;
      await this.save();
    }, { offline: true });
    this.emit('removed', id);
  }

  autoStart() {
    for (const i of this.map.values()) if (i.meta.autoStart && i.meta.launch) i.start().catch(() => {});
  }

  stopAll() {
    return Promise.all([...this.map.values()].map((i) => i.stop()));
  }
}
