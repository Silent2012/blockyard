import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const USER_AGENT = 'blockyard/1.0.0 (self-hosted Minecraft panel)';

/** An error whose message is safe and useful to show in the browser. */
export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const exists = (p) => fsp.access(p).then(() => true, () => false);

const inside = (root, p) => p === root || p.startsWith(root + path.sep);

/**
 * Turn a browser-supplied relative path into an absolute one that is
 * guaranteed to be inside root, including after following symlinks.
 */
export async function safePath(root, rel = '') {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new UserError('That path is not valid.');
  const base = path.resolve(root);
  const full = path.resolve(base, './' + rel);
  if (!inside(base, full)) throw new UserError('That path is outside the server folder.', 403);

  const realRoot = await fsp.realpath(base);
  let probe = full;
  for (;;) {
    try {
      if (!inside(realRoot, await fsp.realpath(probe))) {
        throw new UserError('That path is outside the server folder.', 403);
      }
      return full;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      // A dangling symlink would let a write escape, so refuse it.
      const link = await fsp.lstat(probe).catch(() => null);
      if (link?.isSymbolicLink()) throw new UserError('That path is a broken link.', 403);
      probe = path.dirname(probe);
    }
  }
}

/** Reduce a name to something safe to use as one file or folder name. */
export function safeName(name, fallback = 'file') {
  const clean = String(name ?? '')
    .split(/[\\/]/).pop()
    .replace(/[\x00-\x1f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return clean || fallback;
}

export async function writeJson(file, data) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, file);
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

async function request(url, opts = {}) {
  const host = new URL(url).host;
  let res;
  try {
    res = await fetch(url, { ...opts, headers: { 'User-Agent': USER_AGENT, ...opts.headers } });
  } catch (e) {
    throw new UserError(`Could not reach ${host}. Check the internet connection of this machine.`, 502);
  }
  if (!res.ok) {
    await res.body?.cancel();
    const err = new UserError(`${host} answered with an error (${res.status}).`, 502);
    err.upstream = res.status;
    throw err;
  }
  return res;
}

export async function getJson(url, opts = {}) {
  const res = await request(url, { signal: AbortSignal.timeout(30_000), ...opts });
  return res.json();
}

/** Download to a temp file, check its hash, then move it into place. */
export async function download(url, dest, { hash, algo = 'sha256', onProgress } = {}) {
  const res = await request(url);
  const total = Number(res.headers.get('content-length')) || 0;
  const digest = hash ? crypto.createHash(algo) : null;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`;
  let got = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      new Transform({
        transform(chunk, _enc, cb) {
          got += chunk.length;
          digest?.update(chunk);
          if (total) onProgress?.(got / total);
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(tmp),
    );
    if (digest && digest.digest('hex') !== hash.toLowerCase()) {
      throw new UserError(`The download of ${path.basename(dest)} was damaged. Try again.`, 502);
    }
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

export async function hashFile(file, algo = 'sha1') {
  const h = crypto.createHash(algo);
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

export async function dirSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) total += (await fsp.stat(p).catch(() => null))?.size ?? 0;
  }
  return total;
}
