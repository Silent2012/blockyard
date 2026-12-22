import fsp from 'node:fs/promises';
import path from 'node:path';

const unescape = (s) =>
  s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c) => {
    if (c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r' }[c] ?? c;
  });

const escape = (s) =>
  String(s)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/\r/g, '')
    .replace(/^ /, '\\ ')
    // Older Minecraft versions read this file as Latin-1, so escape the rest.
    .replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

const LINE = /^\s*([^#!=:\s][^=:\s]*)\s*[=:]\s?(.*)$/;

export function parse(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) out[m[1]] = unescape(m[2]);
  }
  return out;
}

/** Change some keys and leave comments, order and unknown keys alone. */
export function merge(text, changes) {
  const left = new Map(Object.entries(changes));
  const lines = text.split(/\r?\n/).map((line) => {
    const m = LINE.exec(line);
    if (!m || !left.has(m[1])) return line;
    const v = left.get(m[1]);
    left.delete(m[1]);
    return `${m[1]}=${escape(v)}`;
  });
  while (lines.length && lines.at(-1) === '') lines.pop();
  for (const [k, v] of left) lines.push(`${k}=${escape(v)}`);
  return lines.join('\n') + '\n';
}

const file = (dir) => path.join(dir, 'server.properties');
const read = (dir) => fsp.readFile(file(dir), 'utf8').catch((e) => (e.code === 'ENOENT' ? '' : Promise.reject(e)));

export const readProps = async (dir) => parse(await read(dir));
export const writeProps = async (dir, changes) => fsp.writeFile(file(dir), merge(await read(dir), changes));
