import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getJson, download, exists, UserError } from './util.js';

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const PAPER = 'https://fill.papermc.io/v3/projects/paper';
const PURPUR = 'https://api.purpurmc.org/v2/purpur';
const FABRIC = 'https://meta.fabricmc.net/v2/versions';
const NEO = 'https://maven.neoforged.net';
const FORGE = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';

const cache = new Map();
async function cached(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  const data = await getJson(url);
  cache.set(url, { at: Date.now(), data });
  return data;
}
export const clearCache = () => cache.clear();

const isRelease = (v) => /^\d+(\.\d+)+$/.test(v);
export function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
const newestFirst = (list) => [...new Set(list)].filter(isRelease).sort((a, b) => compareVersions(b, a));

async function mojangVersion(version) {
  const entry = (await cached(MANIFEST)).versions.find((v) => v.id === version);
  if (!entry) throw new UserError(`Minecraft ${version} does not exist.`);
  return cached(entry.url);
}

/** Java release Mojang says this Minecraft version needs, rounded up to a long-term one. */
export async function requiredJava(version) {
  const major = (await mojangVersion(version)).javaVersion?.majorVersion ?? 8;
  return [8, 17, 21, 25].find((v) => v >= major) ?? major;
}

/** NeoForge numbers follow Minecraft's: 21.1.77 is for 1.21.1, 26.1.2.5 is for 26.1.2. */
export function neoToMinecraft(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(-beta)?$/.exec(v);
  if (!m) return null;
  const [, a, b, c] = m;
  if (Number(a) >= 26) return m[4] === undefined ? null : `${a}.${b}${c === '0' ? '' : '.' + c}`;
  return `1.${a}${b === '0' ? '' : '.' + b}`;
}

async function runInstaller({ dir, java, log }, jar, find) {
  log('Running the installer. This can take a few minutes.');
  await new Promise((resolve, reject) => {
    const p = spawn(java, ['-jar', jar, '--installServer'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => log(l));
    p.stdout.on('data', out);
    p.stderr.on('data', out);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new UserError('The installer failed. The console shows why.', 502))));
  });
  await fsp.rm(path.join(dir, jar), { force: true });
  await fsp.rm(path.join(dir, jar + '.log'), { force: true });
  for (const c of find) if (await exists(path.join(dir, c.path))) return c;
  throw new UserError('The installer finished but left no server to run.', 502);
}

/**
 * Each provider lists the Minecraft versions it supports and installs one,
 * returning how to launch it: { kind: 'jar' | 'args', path }.
 */
export const providers = {
  vanilla: {
    label: 'Vanilla',
    versions: async () => (await cached(MANIFEST)).versions.filter((v) => v.type === 'release').map((v) => v.id)
      // Server downloads only exist from 1.2.5 on.
      .filter((v) => isRelease(v) && compareVersions(v, '1.2.5') >= 0),
    async install({ dir, version, progress }) {
      const { downloads } = await mojangVersion(version);
      if (!downloads.server) throw new UserError(`Mojang has no server download for ${version}.`);
      await download(downloads.server.url, path.join(dir, 'server.jar'), { hash: downloads.server.sha1, algo: 'sha1', onProgress: progress });
      return { kind: 'jar', path: 'server.jar', build: version };
    },
  },
  paper: {
    label: 'Paper',
    addons: { folder: 'plugins', noun: 'plugin', loaders: ['paper', 'spigot', 'bukkit'] },
    versions: async () => newestFirst(Object.values((await cached(PAPER)).versions).flat()),
    async install({ dir, version, progress }) {
      const builds = await getJson(`${PAPER}/versions/${version}/builds`);
      const build = builds.find((b) => b.channel === 'STABLE') ?? builds[0];
      const file = build?.downloads?.['server:default'];
      if (!file) throw new UserError(`Paper has no build for ${version} yet.`);
      await download(file.url, path.join(dir, 'server.jar'), { hash: file.checksums.sha256, onProgress: progress });
      return { kind: 'jar', path: 'server.jar', build: `build ${build.id}` };
    },
  },
  purpur: {
    label: 'Purpur',
    addons: { folder: 'plugins', noun: 'plugin', loaders: ['purpur', 'paper', 'spigot', 'bukkit'] },
    versions: async () => newestFirst((await cached(PURPUR)).versions),
    async install({ dir, version, progress }) {
      const info = await getJson(`${PURPUR}/${version}/latest`);
      await download(`${PURPUR}/${version}/${info.build}/download`, path.join(dir, 'server.jar'), { hash: info.md5, algo: 'md5', onProgress: progress });
      return { kind: 'jar', path: 'server.jar', build: `build ${info.build}` };
    },
  },
  fabric: {
    label: 'Fabric',
    addons: { folder: 'mods', noun: 'mod', loaders: ['fabric'] },
    versions: async () => (await cached(`${FABRIC}/game`)).filter((v) => v.stable).map((v) => v.version),
    async install({ dir, version, progress }) {
      const pick = (l) => (l.find((x) => x.stable) ?? l[0]).version;
      const [loaders, installers] = await Promise.all([cached(`${FABRIC}/loader`), cached(`${FABRIC}/installer`)]);
      const loader = pick(loaders);
      await download(`${FABRIC}/loader/${version}/${loader}/${pick(installers)}/server/jar`, path.join(dir, 'server.jar'), { onProgress: progress });
      return { kind: 'jar', path: 'server.jar', build: `loader ${loader}` };
    },
  },
  neoforge: {
    label: 'NeoForge',
    addons: { folder: 'mods', noun: 'mod', loaders: ['neoforge'] },
    list: async () => (await cached(`${NEO}/api/maven/versions/releases/net/neoforged/neoforge`)).versions,
    async versions() {
      return newestFirst((await this.list()).map(neoToMinecraft).filter(Boolean));
    },
    async install(ctx) {
      const all = (await this.list()).filter((v) => neoToMinecraft(v) === ctx.version);
      const v = all.findLast((x) => !x.endsWith('-beta')) ?? all.at(-1);
      if (!v) throw new UserError(`NeoForge does not support ${ctx.version}.`);
      const jar = `neoforge-${v}-installer.jar`;
      await download(`${NEO}/releases/net/neoforged/neoforge/${v}/${jar}`, path.join(ctx.dir, jar), { onProgress: ctx.progress });
      const found = await runInstaller(ctx, jar, [{ kind: 'args', path: `libraries/net/neoforged/neoforge/${v}/unix_args.txt` }]);
      return { ...found, build: v };
    },
  },
  forge: {
    label: 'Forge',
    addons: { folder: 'mods', noun: 'mod', loaders: ['forge'] },
    promos: async () => (await cached(FORGE_PROMOS)).promos,
    async versions() {
      const all = Object.keys(await this.promos()).map((k) => k.replace(/-(latest|recommended)$/, ''));
      // Before 1.12.2 Forge used different file names and needs manual work.
      return newestFirst(all).filter((v) => compareVersions(v, '1.12.2') >= 0);
    },
    async install(ctx) {
      const promos = await this.promos();
      const f = promos[`${ctx.version}-recommended`] ?? promos[`${ctx.version}-latest`];
      if (!f) throw new UserError(`Forge does not support ${ctx.version}.`);
      const v = `${ctx.version}-${f}`;
      const jar = `forge-${v}-installer.jar`;
      await download(`${FORGE}/${v}/${jar}`, path.join(ctx.dir, jar), { onProgress: ctx.progress });
      const found = await runInstaller(ctx, jar, [
        { kind: 'args', path: `libraries/net/minecraftforge/forge/${v}/unix_args.txt` },
        { kind: 'jar', path: `forge-${v}.jar` },
        { kind: 'jar', path: `forge-${v}-universal.jar` },
      ]);
      return { ...found, build: f };
    },
  },
};

export function provider(type) {
  if (!Object.hasOwn(providers, type)) throw new UserError('Choose one of the listed server types.');
  return providers[type];
}
