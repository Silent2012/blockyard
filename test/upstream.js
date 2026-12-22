// Replaces fetch with canned answers shaped like the real services' APIs.
import crypto from 'node:crypto';

const h = (algo, b) => crypto.createHash(algo).update(b).digest('hex');
const jar = (n) => Buffer.from(`jar:${n}`);
export const calls = [];
export const broken = new Set();

const mods = {
  AAA: { title: 'Sodium Extra', slug: 'sodium-extra', deps: ['BBB'], versions: ['1.0', '1.1'] },
  CCC: { title: 'Needs Gone', slug: 'needs-gone', deps: ['DDD'], versions: ['1.0'] },
  DDD: { title: 'Gone', slug: 'gone', deps: [], versions: [] },
  BBB: { title: 'Fabric API', slug: 'fabric-api', deps: [], versions: ['2.0'] },
};
const version = (id, n) => {
  const b = jar(`${id}-${n}`);
  return {
    id: `${id}v${n}`, project_id: id, version_number: n, version_type: 'release',
    files: [{ url: `https://cdn.modrinth.com/${id}/${n}.jar`, filename: `${mods[id].slug}-${n}.jar`, primary: true, hashes: { sha1: h('sha1', b), sha512: h('sha512', b) } }],
    dependencies: mods[id].deps.map((d) => ({ project_id: d, version_id: null, dependency_type: 'required' })),
  };
};
const all = Object.entries(mods).flatMap(([id, m]) => m.versions.map((n) => version(id, n)));
const project = (id) => ({ id, title: mods[id].title, slug: mods[id].slug, icon_url: null });

function answer(url, body) {
  const u = new URL(url);
  const at = u.host + u.pathname;
  let m;
  if (at === 'piston-meta.mojang.com/mc/game/version_manifest_v2.json') {
    return { versions: ['26.1', '1.21.1', '1.16.5'].map((id) => ({ id, type: 'release', url: `https://piston-meta.mojang.com/v1/${id}.json` })).concat({ id: '25w01a', type: 'snapshot', url: '' }) };
  }
  if ((m = /piston-meta.mojang.com\/v1\/(.+)\.json/.exec(at))) {
    return { javaVersion: { majorVersion: { '26.1': 25, '1.21.1': 21, '1.16.5': 8 }[m[1]] }, downloads: { server: { url: 'https://piston-data.mojang.com/server.jar', sha1: h('sha1', jar('vanilla')) } } };
  }
  if (at === 'piston-data.mojang.com/server.jar') return jar('vanilla');
  if (at === 'fill.papermc.io/v3/projects/paper') return { versions: { 1.21: ['1.21.1', '1.21.1-rc1'], 1.16: ['1.16.5'] } };
  if (/fill.papermc.io.*builds$/.test(at)) {
    const f = (id, channel) => ({ id, channel, downloads: { 'server:default': { url: `https://fill-data.papermc.io/${id}.jar`, checksums: { sha256: h('sha256', jar(id)) } } } });
    return [f(12, 'BETA'), f(11, 'STABLE')];
  }
  if ((m = /fill-data.papermc.io\/(\d+)\.jar/.exec(at))) return jar(m[1]);
  if (at.endsWith('/v2/versions/game')) return [{ version: '1.21.1', stable: true }, { version: '25w01a', stable: false }];
  if (at.endsWith('/v2/versions/loader')) return [{ version: '0.17.0-beta', stable: false }, { version: '0.16.9', stable: true }];
  if (at.endsWith('/v2/versions/installer')) return [{ version: '1.0.1', stable: true }];
  if (at === 'meta.fabricmc.net/v2/versions/loader/1.21.1/0.16.9/1.0.1/server/jar') return jar('fabric');
  if (at.endsWith('releases/net/neoforged/neoforge')) return { versions: ['21.1.76', '21.1.77', '21.1.78-beta', '26.1.0.3-beta'] };
  if (/neoforge-21\.1\.77-installer\.jar$/.test(at)) return jar('neo');
  if (at === 'api.modrinth.com/v2/search') return { total_hits: 1, hits: [{ project_id: 'AAA', slug: 'sodium-extra', project_type: 'mod', title: 'Sodium Extra', description: 'd', author: 'a', downloads: 5, icon_url: null }] };
  if (at === 'api.modrinth.com/v2/version_files') return Object.fromEntries(all.filter((v) => body.hashes.includes(v.files[0].hashes.sha1)).map((v) => [v.files[0].hashes.sha1, v]));
  if (at === 'api.modrinth.com/v2/version_files/update') return Object.fromEntries(all.filter((v) => body.hashes.includes(v.files[0].hashes.sha1)).map((v) => [v.files[0].hashes.sha1, version(v.project_id, mods[v.project_id].versions.at(-1))]));
  if (at === 'api.modrinth.com/v2/projects') return JSON.parse(u.searchParams.get('ids')).map(project);
  if ((m = /v2\/project\/(\w+)\/version$/.exec(at))) return all.filter((v) => v.project_id === m[1]).reverse();
  if ((m = /v2\/version\/(.+)$/.exec(at))) return all.find((v) => v.id === m[1]);
  if ((m = /cdn.modrinth.com\/(\w+)\/(.+)\.jar$/.exec(at))) return jar(`${m[1]}-${m[2]}`);
  return null;
}

export function mockUpstream() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (/^http:\/\/(127|localhost)/.test(String(url))) return real(url, opts);
    calls.push(String(url));
    if ([...broken].some((b) => String(url).includes(b))) throw new TypeError('fetch failed');
    const data = answer(String(url), opts.body && JSON.parse(opts.body));
    if (!data) return new Response('{}', { status: 404 });
    return Buffer.isBuffer(data) ? new Response(data, { headers: { 'content-length': String(data.length) } }) : Response.json(data);
  };
}
