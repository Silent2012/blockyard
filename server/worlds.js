import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { extract, zipTo } from './archive.js';
import { parseNbt } from './nbt.js';
import { readProps, writeProps } from './properties.js';
import { dirSize, exists, safeName, UserError } from './util.js';

// Paper and Purpur keep these dimensions in folders beside the main world.
const SIDE = ['_nether', '_the_end'];

const sideOf = (name, names) => {
  const s = SIDE.find((x) => name.endsWith(x));
  return s && names.includes(name.slice(0, -s.length));
};

async function levelInfo(dir) {
  try {
    const { Data } = parseNbt(await fsp.readFile(path.join(dir, 'level.dat')));
    return { version: Data?.Version?.Name ?? null, title: Data?.LevelName ?? null };
  } catch {
    return { version: null, title: null };
  }
}

export const activeWorld = async (dir) => (await readProps(dir))['level-name'] || 'world';

// These spellings work in every version: new ones still accept the old names.
const TYPES = ['default', 'flat', 'largebiomes', 'amplified'];

export function newWorldProps({ worldType = 'default', seed = '', structures = true }) {
  if (!TYPES.includes(worldType)) throw new UserError('Choose one of the listed world types.');
  // Clear any custom layers, so superflat always means the classic one.
  return { 'level-type': worldType, 'level-seed': String(seed).trim().slice(0, 200), 'generator-settings': '{}', 'generate-structures': structures !== false };
}

async function worldFolders(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory() && (await exists(path.join(dir, e.name, 'level.dat')))) out.push(e.name);
  }
  return out;
}

const withSides = async (dir, name) => {
  const out = [name];
  for (const s of SIDE) if (await exists(path.join(dir, name + s))) out.push(name + s);
  return out;
};

export async function listWorlds(dir) {
  const names = await worldFolders(dir);
  const active = await activeWorld(dir);
  const out = [];
  for (const name of names.filter((n) => !sideOf(n, names))) {
    const folders = await withSides(dir, name);
    let size = 0;
    for (const f of folders) size += await dirSize(path.join(dir, f));
    const st = await fsp.stat(path.join(dir, name, 'level.dat'));
    out.push({ name, active: name === active, size, lastPlayed: st.mtimeMs, ...(await levelInfo(path.join(dir, name))) });
  }
  if (!names.includes(active)) out.push({ name: active, active: true, pending: true, size: 0, lastPlayed: null, version: null, title: null });
  return out.sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
}

async function findLevels(root, depth = 0) {
  if (await exists(path.join(root, 'level.dat'))) return [root];
  if (depth >= 5) return [];
  const out = [];
  for (const e of await fsp.readdir(root, { withFileTypes: true })) {
    if (e.isDirectory() && e.name !== '__MACOSX') out.push(...(await findLevels(path.join(root, e.name), depth + 1)));
  }
  return out;
}

async function taken(dir, name) {
  for (const n of [name, ...SIDE.map((s) => name + s)]) if (await exists(path.join(dir, n))) return true;
  return false;
}

/** Point the server at a world that does not exist yet. Minecraft makes it on the next start. */
export async function createWorld(dir, { name, ...options }) {
  const clean = String(name ?? '').trim();
  if (!clean || safeName(clean, '') !== clean) throw new UserError('Give the world a name without slashes or special characters.');
  if (await taken(dir, clean)) throw new UserError('A world or folder with that name is already there.', 409);
  await writeProps(dir, { ...newWorldProps(options), 'level-name': clean });
  return { name: clean };
}

/** Unpack an uploaded world next to the existing ones. Never overwrites a world. */
export async function importWorld(dir, tmpRoot, archive, originalName) {
  const work = path.join(tmpRoot, `world-${crypto.randomBytes(6).toString('hex')}`);
  try {
    await extract(archive, work, originalName);
    const found = await findLevels(work);
    if (!found.length) throw new UserError('There is no Minecraft world in that file. It needs a folder with level.dat inside.');
    const main = found.filter((f) => !SIDE.some((s) => f.endsWith(s)));
    const pick = main.length ? main : found;
    if (pick.length > 1) {
      throw new UserError(`That file has ${pick.length} worlds in it (${pick.map((p) => path.basename(p)).join(', ')}). Upload one at a time.`);
    }
    const src = pick[0];
    if (await exists(path.join(src, 'db', 'CURRENT'))) {
      throw new UserError('That is a Bedrock world. These servers need a Java Edition world.');
    }
    const base = safeName(src === work ? originalName.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '') : path.basename(src), 'world');
    let name = base;
    for (let i = 2; await taken(dir, name); i++) name = `${base}-${i}`;

    await fsp.rm(path.join(src, 'session.lock'), { force: true });
    // src can be the work folder itself, so move the side folders first.
    if (src !== work) {
      for (const s of SIDE) if (await exists(src + s)) await fsp.rename(src + s, path.join(dir, name + s));
    }
    await fsp.rename(src, path.join(dir, name));
    await writeProps(dir, { 'level-name': name });
    return { name, ...(await levelInfo(path.join(dir, name))) };
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

async function requireWorld(dir, name) {
  if (!(await worldFolders(dir)).includes(name)) throw new UserError('That world is no longer there.', 404);
}

export async function activateWorld(dir, name) {
  await requireWorld(dir, name);
  await writeProps(dir, { 'level-name': name });
}

export async function deleteWorld(dir, name) {
  await requireWorld(dir, name);
  if (name === (await activeWorld(dir))) throw new UserError('Switch to another world before deleting this one.');
  for (const f of await withSides(dir, name)) await fsp.rm(path.join(dir, f), { recursive: true, force: true });
}

export const zipWorld = async (dir, name, output) => {
  await requireWorld(dir, name);
  await zipTo(output, dir, await withSides(dir, name));
};

// Backups hold the active world.
const BACKUP = /^[\w.-]+\.zip$/;

export async function listBackups(folder) {
  const out = [];
  for (const file of await fsp.readdir(folder).catch(() => [])) {
    if (!BACKUP.test(file)) continue;
    const st = await fsp.stat(path.join(folder, file));
    out.push({ file, size: st.size, at: st.mtimeMs });
  }
  return out.sort((a, b) => b.at - a.at);
}

export async function createBackup(dir, folder) {
  const name = await activeWorld(dir);
  if (!(await exists(path.join(dir, name, 'level.dat')))) throw new UserError('There is no world to back up yet. Start the server once to create it.');
  await fsp.mkdir(folder, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const file = `${name.replace(/[^\w.-]/g, '_')}-${stamp}.zip`;
  const tmp = path.join(folder, `${file}.part`);
  try {
    await zipTo(fs.createWriteStream(tmp), dir, await withSides(dir, name));
    await fsp.rename(tmp, path.join(folder, file));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  return { file };
}

export async function backupPath(folder, file) {
  const full = path.join(folder, String(file));
  if (!BACKUP.test(file) || !(await exists(full))) throw new UserError('That backup is no longer there.', 404);
  return full;
}
