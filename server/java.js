import fsp from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { download, exists, getJson, UserError } from './util.js';

const pending = new Map();

/** Path to a Java of this major version, downloading Eclipse Temurin the first time. */
export async function ensureJava(root, major, progress) {
  const home = path.join(root, String(major));
  const bin = path.join(home, 'bin', 'java');
  if (await exists(bin)) return bin;
  if (!pending.has(major)) {
    pending.set(major, install(root, home, major, progress).finally(() => pending.delete(major)));
  }
  await pending.get(major);
  return bin;
}

async function install(root, home, major, progress) {
  const arch = { x64: 'x64', arm64: 'aarch64' }[process.arch];
  if (!arch) throw new UserError(`Java ${major} is not available for this processor (${process.arch}).`);
  const find = (image) => getJson(
    `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${arch}&image_type=${image}&os=linux&vendor=eclipse`,
  );
  let list = await find('jre');
  if (!list.length) list = await find('jdk');
  const pkg = list[0]?.binary?.package;
  if (!pkg) throw new UserError(`There is no Java ${major} download for this machine.`);

  const archive = path.join(root, `${major}.tar.gz`);
  const tmp = path.join(root, `${major}.tmp`);
  try {
    await download(pkg.link, archive, { hash: pkg.checksum, onProgress: progress });
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    await tar.x({ file: archive, cwd: tmp, strip: 1 });
    await fsp.rm(home, { recursive: true, force: true });
    await fsp.rename(tmp, home);
  } finally {
    await fsp.rm(archive, { force: true });
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}
