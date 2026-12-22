import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';
import * as tar from 'tar';
import { UserError } from './util.js';

export const isArchive = (name) => /\.(zip|tar|tar\.gz|tgz)$/i.test(name);

/**
 * Unpack a zip or tar. Only plain files and folders are written: links are
 * skipped, and entries that point outside dest are refused.
 */
export async function extract(file, dest, name = file) {
  await fsp.mkdir(dest, { recursive: true });
  if (/\.zip$/i.test(name)) return extractZip(file, dest);
  if (isArchive(name)) {
    try {
      await tar.x({ file, cwd: dest, strict: false, filter: (_p, e) => ['File', 'OldFile', 'Directory', 'ContiguousFile'].includes(e.type) });
    } catch {
      throw new UserError('That archive is damaged or is not really a tar file.');
    }
    return;
  }
  throw new UserError('Use a .zip, .tar, .tar.gz or .tgz file.');
}

async function extractZip(file, dest) {
  let zip;
  try {
    zip = await promisify(yauzl.open)(file, { lazyEntries: true });
  } catch {
    throw new UserError('That zip is damaged or is not really a zip file.');
  }
  const root = path.resolve(dest);
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', () => reject(new UserError('That zip is damaged or has unsafe file names in it.')));
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        handle(entry).then(() => zip.readEntry(), reject);
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }

  async function handle(entry) {
    const out = path.resolve(root, entry.fileName);
    if (out !== root && !out.startsWith(root + path.sep)) throw new UserError('That zip has unsafe file names in it.');
    if (entry.fileName.endsWith('/')) return fsp.mkdir(out, { recursive: true });
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
    if (mode === 0o120000) return; // symlink
    await fsp.mkdir(path.dirname(out), { recursive: true });
    const stream = await promisify(zip.openReadStream.bind(zip))(entry);
    await pipeline(stream, fs.createWriteStream(out));
    const at = entry.getLastModDate();
    if (!Number.isNaN(at.getTime())) await fsp.utimes(out, at, at);
  }
}

/** Add folders (relative to root) to a zip and write it to a stream. */
export async function zipTo(output, root, names) {
  const zip = new yazl.ZipFile();
  async function add(rel) {
    const full = path.join(root, rel);
    const st = await fsp.lstat(full);
    if (st.isDirectory()) {
      const kids = await fsp.readdir(full);
      if (!kids.length) zip.addEmptyDirectory(rel);
      for (const k of kids) await add(path.posix.join(rel, k));
    } else if (st.isFile() && path.basename(rel) !== 'session.lock') {
      // addFile fails if a file grows while it is read, which logs do. It is only needed for huge files.
      if (st.size > 1e9) zip.addFile(full, rel);
      else zip.addReadStreamLazy(rel, { mtime: st.mtime, mode: st.mode }, (cb) => cb(null, fs.createReadStream(full)));
    }
  }
  for (const n of names) await add(n);
  const done = pipeline(zip.outputStream, output);
  const failed = new Promise((_, reject) => zip.on('error', (e) => {
    output.destroy();
    reject(e);
  }));
  zip.end();
  await Promise.race([done, failed]);
}
