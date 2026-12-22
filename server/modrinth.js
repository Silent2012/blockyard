import fsp from 'node:fs/promises';
import path from 'node:path';
import { getJson, download, hashFile, safeName, safePath, exists, UserError } from './util.js';
import { provider } from './providers.js';

const API = 'https://api.modrinth.com/v2';
const q = (o) => new URLSearchParams(o).toString();

function addons(meta) {
  const a = provider(meta.type).addons;
  if (!a) throw new UserError('Vanilla servers cannot load mods or plugins. Change the server type in Settings first.');
  return a;
}

export async function search(meta, { query = '', offset = 0, sort = 'relevance' }) {
  const a = addons(meta);
  const facets = [a.loaders.map((l) => `categories:${l}`), [`versions:${meta.version}`]];
  if (a.noun === 'mod') facets.push(['project_type:mod'], ['server_side:required', 'server_side:optional']);
  const index = ['relevance', 'downloads', 'updated', 'newest'].includes(sort) ? sort : 'relevance';
  const res = await getJson(`${API}/search?${q({ query, facets: JSON.stringify(facets), index, offset: Number(offset) || 0, limit: 20 })}`);
  return {
    total: res.total_hits,
    hits: res.hits.map((h) => ({
      id: h.project_id, slug: h.slug, type: h.project_type, title: h.title, description: h.description,
      author: h.author, downloads: h.downloads, icon: h.icon_url,
    })),
  };
}

const identified = new Map(); // sha1 -> { version, project } | null
const hashes = new Map(); // path -> { key, sha1 }

async function sha1Of(file, st) {
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = hashes.get(file);
  if (hit?.key === key) return hit.sha1;
  const sha1 = await hashFile(file, 'sha1');
  hashes.set(file, { key, sha1 });
  return sha1;
}

const postJson = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Ask Modrinth what these jars are, so hand-uploaded ones get names and updates too. */
async function identify(list) {
  const unknown = [...new Set(list.filter((h) => !identified.has(h)))];
  if (!unknown.length) return;
  const versions = await postJson(`${API}/version_files`, { hashes: unknown, algorithm: 'sha1' });
  const ids = [...new Set(Object.values(versions).map((v) => v.project_id))];
  const projects = ids.length ? await getJson(`${API}/projects?${q({ ids: JSON.stringify(ids) })}`) : [];
  for (const h of unknown) {
    const v = versions[h];
    const p = v && projects.find((x) => x.id === v.project_id);
    identified.set(h, v && p ? { versionId: v.id, version: v.version_number, projectId: p.id, slug: p.slug, title: p.title, icon: p.icon_url } : null);
  }
}

export async function listInstalled(meta, dir) {
  const a = addons(meta);
  const folder = path.join(dir, a.folder);
  const names = (await fsp.readdir(folder).catch(() => [])).filter((n) => /\.jar(\.disabled)?$/i.test(n));
  const items = [];
  for (const file of names) {
    const st = await fsp.stat(path.join(folder, file)).catch(() => null);
    if (st?.isFile()) items.push({ file, size: st.size, enabled: !file.endsWith('.disabled'), sha1: await sha1Of(path.join(folder, file), st) });
  }
  let offline = false;
  try {
    await identify(items.map((i) => i.sha1));
  } catch {
    offline = true;
  }
  return {
    noun: a.noun, folder: a.folder, offline,
    items: items
      .map((i) => ({ ...i, title: i.file.replace(/\.jar(\.disabled)?$/i, ''), ...identified.get(i.sha1) }))
      .sort((x, y) => x.title.localeCompare(y.title)),
  };
}

async function bestVersion(meta, projectId) {
  const a = addons(meta);
  const list = await getJson(`${API}/project/${encodeURIComponent(projectId)}/version?${q({
    loaders: JSON.stringify(a.loaders), game_versions: JSON.stringify([meta.version]),
  })}`);
  return list.find((v) => v.version_type === 'release') ?? list[0];
}

async function fetchVersion(meta, dir, version) {
  const file = version.files.find((f) => f.primary) ?? version.files[0];
  if (!file) throw new UserError('That release has no file to download.');
  const name = safeName(file.filename);
  if (!/\.jar$/i.test(name)) throw new UserError('That release is not a jar file.');
  const dest = await safePath(dir, `${addons(meta).folder}/${name}`);
  await download(file.url, dest, { hash: file.hashes.sha512, algo: 'sha512' });
  return name;
}

/** Install a project and everything it requires. Returns what was added. */
export async function install(meta, dir, projectId) {
  const current = await listInstalled(meta, dir);
  const have = new Set(current.items.map((i) => i.projectId).filter(Boolean));
  const added = [];
  const missing = [];
  const queue = [{ id: projectId, wanted: true }];
  const seen = new Set();
  while (queue.length) {
    const next = queue.shift();
    let version;
    if (next.versionId && !next.id) {
      version = await getJson(`${API}/version/${encodeURIComponent(next.versionId)}`);
      next.id = version.project_id;
    }
    if (seen.has(next.id) || have.has(next.id)) {
      if (next.wanted && have.has(next.id)) throw new UserError('That is already installed.', 409);
      continue;
    }
    seen.add(next.id);
    // The newest compatible release beats a dependency's pinned one, which may be for another version.
    version = (await bestVersion(meta, next.id)) ?? null;
    if (!version) {
      if (next.wanted) throw new UserError(`It has no release for ${meta.version} on this server type.`);
      missing.push(next.id);
      continue;
    }
    have.add(version.project_id);
    added.push(await fetchVersion(meta, dir, version));
    for (const d of version.dependencies ?? []) {
      if (d.dependency_type === 'required' && (d.project_id || d.version_id)) queue.push({ id: d.project_id, versionId: d.version_id });
    }
  }
  if (missing.length) {
    const projects = await getJson(`${API}/projects?${q({ ids: JSON.stringify(missing) })}`).catch(() => []);
    return { added, missing: missing.map((id) => projects.find((p) => p.id === id)?.title ?? id) };
  }
  return { added, missing };
}

export async function checkUpdates(meta, dir) {
  const { items } = await listInstalled(meta, dir);
  const known = items.filter((i) => i.projectId);
  if (!known.length) return {};
  const latest = await postJson(`${API}/version_files/update`, {
    hashes: known.map((i) => i.sha1), algorithm: 'sha1', loaders: addons(meta).loaders, game_versions: [meta.version],
  });
  const out = {};
  for (const i of known) {
    const v = latest[i.sha1];
    if (v && v.id !== i.versionId) out[i.file] = { versionId: v.id, version: v.version_number };
  }
  return out;
}

async function addonFile(meta, dir, file) {
  if (safeName(file) !== file || !/\.jar(\.disabled)?$/i.test(file)) throw new UserError('That file name is not valid.');
  const full = await safePath(dir, `${addons(meta).folder}/${file}`);
  if (!(await exists(full))) throw new UserError('That file is no longer there.', 404);
  return full;
}

export async function update(meta, dir, file) {
  const old = await addonFile(meta, dir, file);
  const target = (await checkUpdates(meta, dir))[file];
  if (!target) throw new UserError('That is already up to date.');
  const version = await getJson(`${API}/version/${encodeURIComponent(target.versionId)}`);
  const name = await fetchVersion(meta, dir, version);
  if (name !== file) await fsp.rm(old, { force: true });
  if (file.endsWith('.disabled')) await fsp.rename(path.join(path.dirname(old), name), path.join(path.dirname(old), `${name}.disabled`));
  return { file: name };
}

export async function toggle(meta, dir, file) {
  const full = await addonFile(meta, dir, file);
  const to = full.endsWith('.disabled') ? full.slice(0, -9) : `${full}.disabled`;
  if (await exists(to)) throw new UserError('Another file with that name is already there.', 409);
  await fsp.rename(full, to);
}

export async function remove(meta, dir, file) {
  await fsp.rm(await addonFile(meta, dir, file));
}
