import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { extract } from './archive.js';
import { compareVersions, neoToMinecraft } from './providers.js';
import { readProps } from './properties.js';
import { listWorlds } from './worlds.js';
import { exists, readJson, UserError } from './util.js';

const KEEP_MS = 60 * 60_000;

const list = (dir) => fsp.readdir(dir).catch(() => []);
const isRelease = (v) => /^\d+(\.\d+)+$/.test(v ?? '');
const newest = (all) => all.filter(isRelease).sort(compareVersions).at(-1) ?? null;

/** The folder nearest the top that a Minecraft server has run in. */
async function findServer(root) {
  let level = [root];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next = [];
    for (const dir of level) {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      if (entries.some((e) => e.isFile() && (e.name === 'server.properties' || e.name === 'eula.txt'))) return dir;
      next.push(...entries.filter((e) => e.isDirectory() && e.name !== '__MACOSX').map((e) => path.join(dir, e.name)));
    }
    level = next;
  }
  return null;
}

/** Work out what kind of server this was. type or version is null when the files do not say. */
export async function detect(dir) {
  const has = (p) => exists(path.join(dir, p));
  const files = await list(dir);
  const world = (await listWorlds(dir)).find((w) => w.active && !w.pending);
  const jars = async (folder) => (await list(path.join(dir, folder))).filter((f) => f.endsWith('.jar')).length;
  const found = { type: null, version: null, world: world?.name ?? null, mods: await jars('mods'), plugins: await jars('plugins') };

  const neo = (await list(path.join(dir, 'libraries/net/neoforged/neoforge'))).map(neoToMinecraft).filter(Boolean);
  const forge = [
    ...(await list(path.join(dir, 'libraries/net/minecraftforge/forge'))),
    ...files.filter((f) => /^forge-.+\.jar$/.test(f)).map((f) => f.slice(6)),
  ].map((v) => v.split('-')[0]);
  if (neo.length) Object.assign(found, { type: 'neoforge', version: newest(neo) });
  else if (forge.length) Object.assign(found, { type: 'forge', version: newest(forge) });
  else if ((await has('.fabric')) || files.some((f) => /^fabric-server/.test(f))) found.type = 'fabric';
  else if (await has('purpur.yml')) found.type = 'purpur';
  // Paper runs Spigot and Bukkit servers' files as they are.
  else if ((await has('paper.yml')) || (await has('config/paper-global.yml')) || (await has('spigot.yml')) || (await has('bukkit.yml'))) found.type = 'paper';
  else if (!found.mods && !found.plugins) found.type = 'vanilla';

  if (!found.version) {
    const history = await readJson(path.join(dir, 'version_history.json'), {}).catch(() => ({}));
    const paper = /\(MC: ([\d.]+)\)/.exec(history?.currentVersion ?? '')?.[1];
    found.version = [world?.version, paper].find(isRelease) ?? newest(await list(path.join(dir, 'versions')));
  }
  return found;
}

/** Unpacked server uploads that are waiting for the person to press Create. */
export class Imports {
  constructor(tmp) {
    this.tmp = tmp;
    this.map = new Map();
  }

  async add(archive, name) {
    const id = crypto.randomBytes(8).toString('hex');
    const work = path.join(this.tmp, `import-${id}`);
    try {
      await extract(archive, work, name);
      const dir = await findServer(work);
      if (!dir) throw new UserError('There is no Minecraft server in that file. It needs the folder with server.properties inside. If it is only a world, create a server first and import it on the Worlds tab.');
      const found = await detect(dir);
      const { motd } = await readProps(dir);
      const timer = setTimeout(() => this.drop(id), KEEP_MS);
      timer.unref();
      this.map.set(id, { work, dir, timer });
      return { id, motd: motd ?? null, ...found };
    } catch (e) {
      await fsp.rm(work, { recursive: true, force: true });
      throw e;
    }
  }

  check(id) {
    if (!this.map.has(id)) throw new UserError('Those server files are no longer here. Upload them again.', 404);
  }

  async moveTo(id, dest) {
    this.check(id);
    const { dir } = this.map.get(id);
    await fsp.rename(dir, dest);
    // The upload can have no folder around it, and then dir was the work folder itself.
    await this.drop(id);
  }

  async drop(id) {
    const item = this.map.get(id);
    if (!item) return;
    this.map.delete(id);
    clearTimeout(item.timer);
    await fsp.rm(item.work, { recursive: true, force: true });
  }
}
