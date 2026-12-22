import { html, useEffect, useRef, useState } from './vendor/preact.js';
import {
  api, upload, bytes, count, when, address, attempt, useLoad, toast,
  Button, Card, Confirm, Dialog, Drop, Empty, Icon, IconButton, Progress,
} from './lib.js';
import { Line, PlayerBars, Ring, StorageBars } from './charts.js';

const enc = encodeURIComponent;
export const STATUS = { offline: 'Offline', installing: 'Installing', starting: 'Starting', running: 'Running', stopping: 'Stopping', crashed: 'Crashed' };
const live = (s) => ['starting', 'running', 'stopping'].includes(s.status);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const memPct = (s) => (s.stats ? (s.stats.memory / (s.memoryMb * 1048576)) * 100 : null);

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The clipboard API needs https, and most home servers use plain http.
    const t = document.createElement('textarea');
    t.value = text;
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    if (!ok) return toast('Your browser blocked copying. Select the address and copy it by hand.', true);
  }
  toast('Address copied');
}

export function PowerButtons({ s }) {
  const act = (name) => () => attempt(() => api('POST', `/servers/${s.id}/${name}`));
  if (s.status === 'running') return html`<${Button} icon="restart" onClick=${act('restart')} disabled=${s.task}>Restart<//><${Button} icon="stop" kind="primary" onClick=${act('stop')}>Stop<//>`;
  if (s.status === 'starting') return html`<${Button} icon="stop" onClick=${act('stop')}>Stop<//>`;
  if (s.status === 'stopping') return html`<${Button} icon="power" kind="danger" onClick=${act('kill')}>Force stop<//>`;
  if (!s.installed) return html`<${Button} icon="download" kind="primary" onClick=${act('install')} disabled=${s.status === 'installing'}>Install again<//>`;
  return html`<${Button} icon="play" kind="primary" onClick=${act('start')} disabled=${s.task}>Start<//>`;
}

export function Home({ servers }) {
  if (!servers.length) {
    return html`<div class="head"><h1>Servers</h1></div><${Card}><${Empty} icon="server" title="Create your first server">
      Pick a server type and a Minecraft version. You can bring in an old world once it is installed.<//>
      <div class="row" style="justify-content:center;padding-bottom:28px"><a class="btn primary" href="#/new"><${Icon} name="plus" />New server</a></div><//>`;
  }
  return html`<div class="head"><h1 class="grow">Servers</h1><a class="btn primary" href="#/new"><${Icon} name="plus" />New server</a></div>
    <div class="server-list">${servers.map((s) => html`<a class="card server-card" key=${s.id} href=${`#/s/${s.id}`}>
      <div class="row"><div class="grow"><h2>${s.name}</h2><span class="soft">${s.typeLabel} ${s.version}</span></div><span class=${`badge ${s.status}`}>${STATUS[s.status]}</span></div>
      ${s.task ? html`<${Progress} label=${s.task.label} value=${s.task.progress} />` : html`<div class="rings">
        <${Ring} label="Processor" value=${s.stats?.cpu} color="var(--accent)" detail=${live(s) ? 'In use' : 'Off'} />
        <${Ring} label="Memory" value=${memPct(s)} color="var(--teal)" detail=${bytes(s.memoryMb * 1048576)} /></div>`}
      <span class="soft">${address(s)}${s.status === 'running' ? `, ${plural(s.players.length, 'player')} online` : ''}</span></a>`)}</div>`;
}

const ABOUT = {
  paper: 'Fast, runs plugins', purpur: 'Paper with more settings', fabric: 'Light, runs Fabric mods',
  neoforge: 'Big modern mods', forge: 'Older and classic mods', vanilla: 'Plain Minecraft, no mods',
};
const ORDER = ['paper', 'fabric', 'neoforge', 'forge', 'purpur', 'vanilla'];

function TypePicker({ system, type, version, onChange }) {
  const { data, error, loading, reload } = useLoad(() => api('GET', `/versions/${type}`), [type]);
  useEffect(() => { if (!loading && data?.length && !data.includes(version)) onChange({ type, version: data[0] }); }, [data, loading]);
  return html`<fieldset class="types" aria-label="Server type">${ORDER.map((id) => system.types.find((t) => t.id === id)).map((t) => html`<label key=${t.id}>
      <input type="radio" name="type" checked=${t.id === type} onChange=${() => onChange({ type: t.id, version })} /><b>${t.label}</b><small>${ABOUT[t.id]}</small></label>`)}</fieldset>
    <label class="field"><span>Minecraft version</span>
      ${error ? html`<div class="note bad"><span class="grow">${error}</span><button type="button" class="link" onClick=${reload}>Try again</button></div>`
        : html`<select value=${version} disabled=${loading} onChange=${(e) => onChange({ type, version: e.target.value })}>
        ${loading ? html`<option>Loading versions</option>` : data.map((v) => html`<option key=${v} value=${v}>${v}</option>`)}</select>`}
    </label>`;
}

const WORLD_TYPES = { default: 'Normal', flat: 'Superflat', largebiomes: 'Large biomes', amplified: 'Amplified' };

function WorldFields({ worldType, seed, structures, onChange }) {
  return html`<div class="form two"><label class="field"><span>World type</span><select value=${worldType} onChange=${(e) => onChange({ worldType: e.target.value })}>
      ${Object.entries(WORLD_TYPES).map(([k, v]) => html`<option key=${k} value=${k}>${v}</option>`)}</select></label>
    <label class="field"><span>Seed</span><input placeholder="Random" value=${seed} onInput=${(e) => onChange({ seed: e.target.value })} /></label></div>
    <label class="check"><input type="checkbox" checked=${structures} onChange=${(e) => onChange({ structures: e.target.checked })} /><span>Generate structures<small>Villages, temples, mineshafts, strongholds and so on.</small></span></label>`;
}

function NewWorld({ s, onDone, onClose }) {
  const [f, set] = useState({ name: '', worldType: 'default', seed: '', structures: true });
  const submit = async (e) => {
    e.preventDefault();
    if (await attempt(() => api('POST', `/servers/${s.id}/worlds/create`, f), (r) => `Start the server to create ${r.name}`)) { onDone(); onClose(); }
  };
  return html`<${Dialog} title="New world" onClose=${onClose}><form class="form" onSubmit=${submit}>
    <label class="field"><span>Name</span><input required autofocus maxlength="60" placeholder="flatworld" value=${f.name} onInput=${(e) => set({ ...f, name: e.target.value })} /></label>
    <${WorldFields} ...${f} onChange=${(c) => set({ ...f, ...c })} />
    <p class="soft">The server switches to this world. Your other worlds are kept.</p>
    <div class="row end"><${Button} onClick=${onClose}>Cancel<//><button class="btn primary">Create world</button></div></form><//>`;
}

function MemoryField({ system, value, onInput }) {
  const max = Math.max(1024, Math.floor(system.memory / 1048576 / 512) * 512);
  return html`<label class="field"><span>Memory: ${bytes(value * 1048576)}</span>
    <input type="range" min="1024" max=${max} step="512" value=${value} onInput=${(e) => onInput(Number(e.target.value))} />
    <small>This machine has ${bytes(system.memory)}. Leave some for CasaOS and your other apps.</small></label>`;
}

function Imported({ got, f, onForget }) {
  const inside = [got.world && `the world “${got.world}”`, got.mods && plural(got.mods, 'mod'), got.plugins && plural(got.plugins, 'plugin')].filter(Boolean);
  const label = got.type && { paper: 'Paper', purpur: 'Purpur', fabric: 'Fabric', neoforge: 'NeoForge', forge: 'Forge', vanilla: 'Vanilla' }[got.type];
  const known = [label, got.version].filter(Boolean).join(' ');
  return html`<div class="item"><span class="thumb"><${Icon} name="archive" /></span><div class="grow"><b>${got.file}</b>
      <span>${known ? `This was a ${known} server` : 'The files do not say what kind of server this was'}${inside.length ? ` with ${inside.join(', ')}` : ''}.</span></div><${Button} kind="small" onClick=${onForget}>Remove<//></div>
    ${(!got.type || !got.version) && html`<div class="note"><${Icon} name="warn" /><span>Choose the ${[!got.type && 'server type', !got.version && 'Minecraft version'].filter(Boolean).join(' and ')} this server used before. The wrong one can damage its world.</span></div>`}
    ${got.version && f.version && f.version !== got.version && html`<div class="note"><${Icon} name="warn" /><span>${newer(got.version, f.version)
      ? `This server used Minecraft ${got.version}. Opening its world in ${f.version}, which is older, can damage it.`
      : `This server used Minecraft ${got.version}. Opening its world in ${f.version} upgrades it for good, so keep your own copy of the files.`}</span></div>`}
    ${got.type && f.type !== got.type && (got.mods > 0 || got.plugins > 0) && html`<div class="note"><${Icon} name="warn" /><span>You chose a different server type, so its mods or plugins may not load.</span></div>`}`;
}

export function NewServer({ system }) {
  const half = Math.floor(system.memory / 2 / 1048576 / 512) * 512;
  const [f, set] = useState({ name: '', type: 'paper', version: '', memoryMb: Math.max(1024, Math.min(4096, half)), worldType: 'default', seed: '', structures: true, eula: false });
  const [got, setGot] = useState(null);
  const [busy, setBusy] = useState(null);
  const bring = async ([file]) => {
    setBusy({ label: `Uploading ${file.name}`, value: 0 });
    await attempt(async () => {
      const g = await upload('POST', `/imports?name=${enc(file.name)}`, file, (p) => setBusy(p < 1 ? { label: `Uploading ${file.name}`, value: Math.floor(p * 100) } : { label: 'Unpacking the server files', value: null }));
      setGot({ ...g, file: file.name });
      set((x) => ({ ...x, importId: g.id, type: g.type ?? x.type, version: g.version ?? x.version, name: x.name || file.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '').slice(0, 60) }));
    });
    setBusy(null);
  };
  const forget = () => {
    attempt(() => api('DELETE', `/imports/${got.id}`));
    setGot(null);
    set((x) => ({ ...x, importId: undefined }));
  };
  const submit = async (e) => {
    e.preventDefault();
    let made;
    if (await attempt(async () => { made = await api('POST', '/servers', f); })) location.hash = `#/s/${made.id}/console`;
  };
  return html`<div class="head"><a class="icon-btn" href="#/" aria-label="Back"><${Icon} name="back" /></a><h1>New server</h1></div>
    <form class="card form" onSubmit=${submit}>
      ${busy ? html`<${Progress} ...${busy} />` : got ? html`<${Imported} got=${got} f=${f} onForget=${forget} />`
        : html`<${Drop} accept=".zip,.tar,.gz,.tgz" onFiles=${bring}>Already have a server? Drop a .zip or .tar.gz of its folder here to bring in its world, mods and settings<//>`}
      <label class="field"><span>Name</span><input required maxlength="60" placeholder="Survival with friends" value=${f.name} onInput=${(e) => set({ ...f, name: e.target.value })} /></label>
      <${TypePicker} system=${system} type=${f.type} version=${f.version} onChange=${(c) => set((x) => ({ ...x, ...c }))} />
      ${!got && html`<${WorldFields} ...${f} onChange=${(c) => set({ ...f, ...c })} />`}
      <${MemoryField} system=${system} value=${f.memoryMb} onInput=${(memoryMb) => set({ ...f, memoryMb })} />
      <label class="check"><input type="checkbox" checked=${f.eula} onChange=${(e) => set({ ...f, eula: e.target.checked })} />
        <span>I accept the <a class="link" href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">Minecraft EULA</a><small>Mojang requires this to run a server.</small></span></label>
      <div><button class="btn primary" disabled=${!f.name.trim() || !f.version || !f.eula || busy}>Create server</button></div>
    </form>`;
}

export function Overview({ s, system, feed }) {
  const { data: use } = useLoad(() => api('GET', `/servers/${s.id}/usage`), [s.id, s.status]);
  const { samples, peaks } = feed;
  const recent = samples.filter((x) => x.at > Date.now() - 300_000);
  const hot = recent.length >= 145 && recent.every((x) => x.cpu > 80);
  const addons = s.addon ? cap(s.addon) + 's' : 'Mods';
  const disk = system.disk ? ((system.disk - system.freeDisk) / system.disk) * 100 : null;
  const spec = (icon, label, value) => html`<div class="spec"><i><${Icon} name=${icon} /></i><div><span>${label}</span><b>${value}</b></div></div>`;
  return html`<div class="overview">
    <${Card} title="Join address" cls="join" side=${html`<${IconButton} icon="copy" label="Copy address" onClick=${() => copy(address(s))} />`}>
      <div class="big">${address(s)}</div><p class="soft">For players on your home network</p><hr />
      <dl><div><dt>Server type</dt><dd>${s.typeLabel} ${s.version}</dd></div>
        <div><dt>Release</dt><dd>${s.build ?? 'Not installed yet'}</dd></div>
        <div><dt>Players online</dt><dd>${s.players.length ? s.players.join(', ') : 'Nobody right now'}</dd></div>
        <div><dt>Running since</dt><dd>${s.startedAt ? when(s.startedAt) : 'Not running'}</dd></div></dl><//>
    <${Card} title="Configuration" cls="wide"><div class="specs">
      ${spec('cpu', 'Processor', plural(system.cores, 'core'))}${spec('memory', 'Memory limit', bytes(s.memoryMb * 1048576))}
      ${spec('network', 'Port', s.port)}${spec('coffee', 'Java', s.java ?? 'Not installed')}</div><//>
    <${Card} title="Resources" cls="wide"><div class="rings">
      <${Ring} label="Processor" value=${s.stats?.cpu} color="var(--accent)" detail=${s.stats ? 'Of all cores' : 'Off'} />
      <${Ring} label="Memory" value=${memPct(s)} color="var(--teal)" detail=${s.stats ? bytes(s.stats.memory) : 'Off'} />
      <${Ring} label="Disk" value=${disk} color="var(--amber)" detail=${`${bytes(system.freeDisk)} free`} /></div><//>
    <${Card} title="Processor use" cls="half" side=${hot ? html`<span class="alert"><${Icon} name="warn" />Above 80% for 5 minutes</span>` : samples.length ? `${Math.round(samples.at(-1).cpu)}%` : ''}>
      <${Line} label="Processor use" samples=${samples} get=${(x) => x.cpu} max=${100} format=${(v) => `${Math.round(v)}%`} /><//>
    <${Card} title="Memory use" cls="half" side=${samples.length ? bytes(samples.at(-1).memory) : ''}>
      <${Line} label="Memory use" samples=${samples} get=${(x) => x.memory} format=${bytes}
        max=${Math.max(s.memoryMb * 1048576, ...samples.map((x) => x.memory))} /><//>
    <${Card} title="Storage" cls="half" side=${use ? bytes(use.total) : ''}>
      ${use && html`<${StorageBars} rows=${[
        { label: 'Worlds', value: use.worlds, color: 'var(--violet)' }, { label: addons, value: use.addons, color: 'var(--teal)' },
        { label: 'Backups', value: use.backups, color: 'var(--amber)' }, { label: 'Other', value: use.other, color: '#6b697e' }]} />`}<//>
    <${Card} title="Players online" cls="half" side="Last 2 hours"><${PlayerBars} peaks=${peaks} /><//>
  </div>`;
}

const tone = (l) => (l.kind !== 'out' ? l.kind : /[/ ](ERROR|FATAL)\]/.test(l.text) || /^\s+at |^Caused by|Exception/.test(l.text) ? 'error' : /[/ ]WARN\]/.test(l.text) ? 'warn' : '');

export function Console({ s, feed }) {
  const [text, setText] = useState('');
  const [stuck, setStuck] = useState(true);
  const box = useRef();
  const past = useRef({ list: [], at: 0 });
  const last = feed.log.at(-1)?.id;
  useEffect(() => { if (stuck) box.current.scrollTop = box.current.scrollHeight; }, [last, stuck]);
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (await attempt(() => api('POST', `/servers/${s.id}/command`, { command: text }))) {
      past.current.list.push(text);
      past.current.at = past.current.list.length;
      setText('');
      setStuck(true);
    }
  };
  const key = (e) => {
    const p = past.current;
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    p.at = Math.max(0, Math.min(p.list.length, p.at + step));
    setText(p.list[p.at] ?? '');
  };
  return html`<section class="card console">
    <div class="log" ref=${box} tabindex="0" role="log" aria-label="Server console" onScroll=${(e) => { const b = e.target; setStuck(b.scrollHeight - b.scrollTop - b.clientHeight < 40); }}>
      ${feed.log.length ? feed.log.map((l) => html`<div key=${l.id} class=${tone(l)}>${l.text}</div>`) : html`<span class="soft">Start the server to see its output here.</span>`}</div>
    ${!stuck && html`<button class="btn small jump" onClick=${() => setStuck(true)}>Jump to newest</button>`}
    <form onSubmit=${send}><input class="grow" autocomplete="off" spellcheck=${false} autocapitalize="off" aria-label="Command" disabled=${!live(s)}
      placeholder=${live(s) ? 'Type a command, such as say Hello' : 'Start the server to send commands'} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${key} />
      <button class="btn primary" disabled=${!live(s) || !text.trim()}><${Icon} name="send" />Send</button></form></section>`;
}

const Thumb = ({ src }) => (src ? html`<img class="thumb" src=${src} alt="" loading="lazy" />` : html`<span class="thumb"><${Icon} name="puzzle" /></span>`);

export function Addons({ s }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('downloads');
  const [more, setMore] = useState([]);
  const [updates, setUpdates] = useState(null);
  const [ask, setAsk] = useState(null);
  const url = (offset) => `/servers/${s.id}/addons/search?${new URLSearchParams({ query, sort, offset })}`;
  const mine = useLoad(() => (s.addon ? api('GET', `/servers/${s.id}/addons`) : Promise.resolve(null)), [s.id, s.type, s.version]);
  const found = useLoad(() => (s.addon ? api('GET', url(0)) : Promise.resolve(null)), [s.id, s.type, s.version, query, sort]);
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 350); return () => clearTimeout(t); }, [q]);
  useEffect(() => setMore([]), [found.data]);

  if (!s.addon) return html`<${Card}><${Empty} icon="puzzle" title="Vanilla has no mods or plugins">Change the server type in Settings to Fabric or NeoForge for mods, or Paper for plugins. Your world is kept.<//><//>`;

  const noun = s.addon;
  const suffix = live(s) ? '. Restart the server to apply it.' : '';
  const act = (name, file, done) => attempt(() => api('POST', `/servers/${s.id}/addons/${name}`, { file }), done + suffix).then((ok) => { if (ok) { setUpdates(null); mine.reload(); } });
  const install = (h) => attempt(() => api('POST', `/servers/${s.id}/addons/install`, { projectId: h.id }), (r) => {
    const extra = r.added.length - 1;
    const gone = r.missing.length ? ` It also needs ${r.missing.join(' and ')}, which Modrinth does not have for this version, so it may not work.` : '';
    return `Installed ${h.title}${extra ? ` and ${extra} it needs` : ''}${suffix || '.'}${gone}`;
  }).then(() => mine.reload());
  const put = (files) => attempt(async () => {
    for (const f of files) {
      if (!/\.jar$/i.test(f.name)) throw new Error(`${f.name} is not a .jar file.`);
      await upload('PUT', `/servers/${s.id}/files/upload?path=${enc(`${mine.data.folder}/${f.name}`)}`, f);
    }
  }, `Uploaded${suffix || '.'}`).then(() => mine.reload());
  const items = mine.data?.items ?? [];
  const have = new Set(items.map((i) => i.projectId));
  const hits = [...(found.data?.hits ?? []), ...more];

  return html`<div class="stack">
    <${Card} title=${`Installed ${noun}s`} side=${items.length > 0 && html`<${Button} kind="small" icon="update" onClick=${() => attempt(async () => {
      const u = await api('GET', `/servers/${s.id}/addons/updates`);
      setUpdates(u);
      const n = Object.keys(u).length;
      toast(n ? `${plural(n, 'update')} available` : 'Everything is up to date');
    })}>Check for updates<//>`}>
      ${mine.data?.offline && html`<div class="note" style="margin-bottom:16px"><${Icon} name="warn" />Modrinth cannot be reached, so names and updates may be missing.</div>`}
      <div class="list">${items.map((i) => html`<div class=${'item' + (i.enabled ? '' : ' muted')} key=${i.file}><${Thumb} src=${i.icon} />
        <div class="grow"><b>${i.title}</b><span>${i.version ?? i.file}${i.enabled ? '' : ' (turned off)'}</span></div>
        <div class="actions">${updates?.[i.file] && html`<${Button} kind="small" icon="update" onClick=${() => act('update', i.file, `Updated ${i.title}`)}>Update to ${updates[i.file].version}<//>`}
          <${Button} kind="small" onClick=${() => act('toggle', i.file, `Turned ${i.enabled ? 'off' : 'on'} ${i.title}`)}>Turn ${i.enabled ? 'off' : 'on'}<//>
          <${IconButton} icon="trash" label=${`Remove ${i.title}`} onClick=${() => setAsk(i)} /></div></div>`)}</div>
      ${mine.data && html`<div style=${items.length ? 'margin-top:18px' : ''}><${Drop} accept=".jar" multiple onFiles=${put}>${items.length ? '' : `No ${noun}s yet. Add one from Modrinth below, or `}${items.length ? 'Drop' : 'drop'} .jar files here<//></div>`}
      ${mine.error && html`<div class="note bad">${mine.error}</div>`}<//>
    <${Card} title="Get more from Modrinth" side=${`For ${s.typeLabel} ${s.version}`}>
      <div class="row" style="margin-bottom:18px"><input class="grow" type="search" placeholder=${`Search ${noun}s`} aria-label=${`Search ${noun}s`} value=${q} onInput=${(e) => setQ(e.target.value)} />
        <select style="width:auto" aria-label="Sort by" value=${sort} onChange=${(e) => setSort(e.target.value)}>
          <option value="downloads">Most downloaded</option><option value="relevance">Best match</option><option value="updated">Recently updated</option><option value="newest">Newest</option></select></div>
      ${found.error ? html`<div class="note bad"><span class="grow">${found.error}</span><button class="link" onClick=${found.reload}>Try again</button></div>`
        : found.data && !hits.length ? html`<${Empty} icon="search" title="Nothing found">No ${noun}s match “${query}” for ${s.typeLabel} ${s.version}. Try a shorter search.<//>`
        : html`<div class="list">${hits.map((h) => html`<div class="item" key=${h.id}><${Thumb} src=${h.icon} />
          <div class="grow"><b><a href=${`https://modrinth.com/${h.type}/${h.slug}`} target="_blank" rel="noreferrer">${h.title}</a></b><span>${h.description}</span><span>By ${h.author}, ${count(h.downloads)} downloads</span></div>
          <div class="actions">${have.has(h.id) ? html`<span class="badge">Installed</span>` : html`<${Button} kind="small" icon="download" disabled=${s.task} onClick=${() => install(h)}>Install<//>`}</div></div>`)}</div>
          ${found.data?.total > hits.length && html`<div class="row" style="justify-content:center;margin-top:18px"><${Button} onClick=${() => attempt(async () => { const r = await api('GET', url(hits.length)); setMore([...more, ...r.hits]); })}>Show more<//></div>`}`}<//>
    ${ask && html`<${Confirm} title=${`Remove ${ask.title}?`} text="Items and blocks it added disappear from your world the next time the server starts." action="Remove"
      onYes=${() => act('remove', ask.file, `Removed ${ask.title}`)} onClose=${() => setAsk(null)} />`}
  </div>`;
}

export function Files({ s }) {
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(null);
  const [edit, setEdit] = useState(null);
  const [name, setName] = useState(null);
  const [ask, setAsk] = useState(null);
  const base = `/servers/${s.id}/files`;
  const { data, error, reload } = useLoad(() => api('GET', `${base}?path=${enc(dir)}`), [s.id, dir]);
  const at = (n) => (dir ? `${dir}/${n}` : n);
  const parts = dir ? dir.split('/') : [];
  const send = async (files) => {
    await attempt(async () => {
      for (const [i, f] of files.entries()) {
        const label = files.length > 1 ? `Uploading ${f.name} (${i + 1} of ${files.length})` : `Uploading ${f.name}`;
        setBusy({ label, value: 0 });
        await upload('PUT', `${base}/upload?path=${enc(at(f.webkitRelativePath || f.name))}`, f, (p) => setBusy({ label, value: Math.floor(p * 100) }));
      }
    }, `Uploaded ${plural(files.length, 'file')}`);
    setBusy(null);
    reload();
  };
  const open = (f) => (f.dir ? setDir(at(f.name)) : attempt(async () => {
    const { text } = await api('GET', `${base}/text?path=${enc(at(f.name))}`);
    setEdit({ path: at(f.name), name: f.name, text, saved: text });
  }));
  const editable = (f) => !f.dir && !f.archive && f.size <= 2 * 1024 * 1024 && !/\.(jar|dat|dat_old|mca|mcc|nbt|schem|schematic|png|jpe?g|gz|lock|db|disabled)$/i.test(f.name);
  const dirty = edit && edit.text !== edit.saved;
  const saveFile = () => attempt(async () => {
    const { text } = edit;
    await api('PUT', `${base}/text?path=${enc(edit.path)}`, { text });
    setEdit((e) => e && { ...e, saved: text });
    reload();
  }, `Saved ${edit.name}${live(s) ? '. Restart the server if it does not pick up the change.' : ''}`);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);
  const saveName = async (e) => {
    e.preventDefault();
    const v = name.value.trim();
    const ok = await attempt(() => (name.from ? api('POST', `${base}/rename`, { path: at(name.from), name: v }) : api('POST', `${base}/folder`, { path: at(v) })));
    if (ok) { setName(null); reload(); }
  };

  if (edit) {
    const close = () => (dirty ? setAsk('close') : setEdit(null));
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) saveFile();
      }
    };
    return html`<${Card} title=${edit.name} side=${html`<div class="row">${dirty && html`<span>Not saved yet</span>`}<${Button} kind="small" onClick=${close}>Close<//>
      <${Button} kind="small primary" disabled=${!dirty} onClick=${saveFile}>Save<//></div>`}>
      <textarea class="code" spellcheck=${false} aria-label=${edit.name} value=${edit.text} onKeyDown=${key} onInput=${(e) => setEdit({ ...edit, text: e.target.value })} />
      ${ask === 'close' && html`<${Confirm} title="Close without saving?" text=${`Your changes to ${edit.name} are lost.`} action="Close without saving" onYes=${() => setEdit(null)} onClose=${() => setAsk(null)} />`}<//>`;
  }
  const pickFolder = (e) => { if (e.target.files.length) send([...e.target.files]); };
  return html`<${Card} title="Files" side=${html`<div class="row"><${Button} kind="small" icon="plus" onClick=${() => setName({ value: '' })}>New folder<//>
      <label class="btn small"><input type="file" webkitdirectory hidden onChange=${pickFolder} /><${Icon} name="folder" />Upload folder</label></div>`}>
    <nav class="crumbs" aria-label="Folder"><button onClick=${() => setDir('')}>${s.name}</button>
      ${parts.map((p, i) => html`<span>/</span><button onClick=${() => setDir(parts.slice(0, i + 1).join('/'))}>${p}</button>`)}</nav>
    <div style="margin:14px 0 20px">${busy ? html`<${Progress} ...${busy} />` : html`<${Drop} multiple onFiles=${send}>Drop files here to upload them to ${parts.at(-1) ?? 'the server folder'}, or click to choose<//>`}</div>
    ${error && html`<div class="note bad">${error}</div>`}
    <div class="list">${data?.map((f) => html`<div class="item" key=${f.name}><span class="thumb"><${Icon} name=${f.dir ? 'folder' : f.archive ? 'archive' : 'file'} /></span>
      <div class="grow"><button class="fname" disabled=${!f.dir && !editable(f)} onClick=${() => open(f)}>${f.name}</button><span>${f.dir ? '' : `${bytes(f.size)}, `}${when(f.at)}</span></div>
      <div class="actions">${editable(f) && html`<${Button} kind="small" icon="edit" onClick=${() => open(f)}>Edit<//>`}${f.archive && html`<${Button} kind="small" disabled=${live(s)} title=${live(s) ? 'Stop the server first' : ''} onClick=${() => attempt(() => api('POST', `${base}/extract`, { path: at(f.name) }), `Unpacked ${f.name}`).then(reload)}>Unpack<//>`}
        <a class="icon-btn" title="Download" aria-label=${`Download ${f.name}`} href=${`/api${base}/download?path=${enc(at(f.name))}`} download><${Icon} name="download" size=${16} /></a>
        <${IconButton} icon="rename" label=${`Rename ${f.name}`} onClick=${() => setName({ from: f.name, value: f.name })} />
        <${IconButton} icon="trash" label=${`Delete ${f.name}`} onClick=${() => setAsk(f)} /></div></div>`)}</div>
    ${data && !data.length && html`<p class="soft">This folder is empty.</p>`}
    ${name && html`<${Dialog} title=${name.from ? `Rename ${name.from}` : 'New folder'} onClose=${() => setName(null)}><form class="form" onSubmit=${saveName}>
      <input required autofocus aria-label="Name" value=${name.value} onInput=${(e) => setName({ ...name, value: e.target.value })} />
      <div class="row end"><${Button} onClick=${() => setName(null)}>Cancel<//><button class="btn primary">${name.from ? 'Rename' : 'Create'}</button></div></form><//>`}
    ${ask && html`<${Confirm} title=${`Delete ${ask.name}?`} text=${ask.dir ? 'Everything in this folder is deleted too. This cannot be undone.' : 'This cannot be undone.'} action="Delete" onClose=${() => setAsk(null)}
      onYes=${() => attempt(() => api('DELETE', `${base}?path=${enc(at(ask.name))}`), `Deleted ${ask.name}`).then(reload)} />`}<//>`;
}

const newer = (a, b) => {
  if (![a, b].every((v) => /^\d+(\.\d+)+$/.test(v ?? ''))) return false;
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

export function Worlds({ s }) {
  const base = `/servers/${s.id}`;
  const list = useLoad(() => api('GET', `${base}/worlds`), [s.id, s.status]);
  const backups = useLoad(() => api('GET', `${base}/backups`), [s.id]);
  const [busy, setBusy] = useState(null);
  const [ask, setAsk] = useState(null);
  const [making, setMaking] = useState(false);
  const on = live(s);
  const blocked = on || Boolean(s.task);
  const post = (path, body, done) => attempt(() => api('POST', base + path, body), done).then(() => { list.reload(); backups.reload(); });
  const bring = async ([f]) => {
    setBusy({ label: `Uploading ${f.name}`, value: 0 });
    await attempt(() => upload('POST', `${base}/worlds/import?name=${enc(f.name)}`, f, (p) => setBusy(p < 1 ? { label: `Uploading ${f.name}`, value: Math.floor(p * 100) } : { label: 'Unpacking the world', value: null })),
      (r) => `Imported ${r.name}. The server uses it from the next start.`);
    setBusy(null);
    list.reload();
  };
  const current = list.data?.find((w) => w.active);
  return html`<div class="stack">
    ${current && newer(current.version, s.version) && html`<div class="note"><${Icon} name="warn" /><span>${current.name} was last played in Minecraft ${current.version}, but this server runs ${s.version}. Opening it can damage the world. Change the server to ${current.version} or newer in Settings first.</span></div>`}
    <${Card} title="Worlds" side=${html`<${Button} kind="small" icon="plus" disabled=${blocked} title=${on ? 'Stop the server first' : ''} onClick=${() => setMaking(true)}>New world<//>`}>
      <div class="list">${list.data?.map((w) => html`<div class="item" key=${w.name}><span class="thumb"><${Icon} name="globe" /></span>
        <div class="grow"><b>${w.name}</b><span>${w.pending ? 'Created when the server starts' : `${w.version ? `Minecraft ${w.version}, ` : ''}${bytes(w.size)}, last played ${when(w.lastPlayed)}`}</span></div>
        <div class="actions">${w.active ? html`<span class="badge running">In use</span>` : html`<${Button} kind="small" disabled=${blocked} title=${on ? 'Stop the server first' : ''} onClick=${() => post('/worlds/activate', { name: w.name }, `The server now uses ${w.name}`)}>Use this world<//>`}
          ${!w.pending && html`<a class="icon-btn" title="Download" aria-label=${`Download ${w.name}`} href=${`/api${base}/worlds/download?name=${enc(w.name)}`} download><${Icon} name="download" size=${16} /></a>`}
          ${!w.active && html`<${IconButton} icon="trash" label=${`Delete ${w.name}`} disabled=${blocked} onClick=${() => setAsk({ title: `Delete ${w.name}?`, text: 'The world is deleted for good. Backups are kept.', action: 'Delete', run: () => post('/worlds/delete', { name: w.name }, `Deleted ${w.name}`) })} />`}</div></div>`)}</div>
      ${list.error && html`<div class="note bad">${list.error}</div>`}
      <div style="margin-top:20px">${busy ? html`<${Progress} ...${busy} />` : html`<${Drop} accept=".zip,.tar,.gz,.tgz" disabled=${blocked} onFiles=${bring}>
        ${on ? 'Stop the server to import a world' : 'Import a world: drop a .zip or .tar.gz of its folder here. Your current world is kept.'}<//>`}</div><//>
    <${Card} title="Backups" side=${html`<${Button} kind="small" icon="archive" disabled=${s.task} onClick=${() => post('/backups', {}, 'Backup finished')}>Back up now<//>`}>
      <div class="list">${backups.data?.map((b) => html`<div class="item" key=${b.file}><span class="thumb"><${Icon} name="archive" /></span>
        <div class="grow"><b>${when(b.at)}</b><span>${b.file}, ${bytes(b.size)}</span></div>
        <div class="actions"><${Button} kind="small" disabled=${blocked} title=${on ? 'Stop the server first' : ''} onClick=${() => post('/backups/restore', { file: b.file }, 'Restored as a new world, and your other world is kept')}>Restore<//>
          <a class="icon-btn" title="Download" aria-label=${`Download ${b.file}`} href=${`/api${base}/backups/download?file=${enc(b.file)}`} download><${Icon} name="download" size=${16} /></a>
          <${IconButton} icon="trash" label=${`Delete ${b.file}`} onClick=${() => setAsk({ title: 'Delete this backup?', text: `${b.file} is deleted for good.`, action: 'Delete', run: () => post('/backups/delete', { file: b.file }, 'Deleted the backup') })} /></div></div>`)}</div>
      ${backups.data && !backups.data.length && html`<p class="soft">No backups yet. You can make one while people are playing.</p>`}<//>
    ${making && html`<${NewWorld} s=${s} onDone=${list.reload} onClose=${() => setMaking(false)} />`}
    ${ask && html`<${Confirm} ...${ask} onYes=${ask.run} onClose=${() => setAsk(null)} />`}
  </div>`;
}

export function Players({ s }) {
  const { data, reload } = useLoad(() => api('GET', `/servers/${s.id}/people`), [s.id, s.status, s.players.length]);
  const [who, setWho] = useState('');
  const running = s.status === 'running';
  // The server writes its lists a moment after the command.
  const run = (command, done) => attempt(() => api('POST', `/servers/${s.id}/command`, { command }), done).then(() => setTimeout(reload, 700));
  const valid = /^[.\w]{1,20}$/.test(who);
  const group = (title, names, label, command, empty) => html`<${Card} title=${title}><div class="list">${names?.map((n) => html`<div class="item" key=${n}><div class="grow"><b>${n}</b></div>
    <${Button} kind="small" disabled=${!running} onClick=${() => run(`${command} ${n}`, `${label}: ${n}`)}>${label}<//></div>`)}</div>${!names?.length && html`<p class="soft">${empty}</p>`}<//>`;
  return html`<div class="stack">
    ${!running && html`<div class="note"><${Icon} name="warn" />Start the server to change these lists.</div>`}
    <${Card} title="Online now"><div class="list">${s.players.map((n) => html`<div class="item" key=${n}><div class="grow"><b>${n}</b></div><div class="actions">
      ${!data?.ops.includes(n) && html`<${Button} kind="small" onClick=${() => run(`op ${n}`, `${n} is now an operator`)}>Make operator<//>`}
      <${Button} kind="small" onClick=${() => run(`kick ${n}`, `Kicked ${n}`)}>Kick<//><${Button} kind="small danger" onClick=${() => run(`ban ${n}`, `Banned ${n}`)}>Ban<//></div></div>`)}</div>
      ${!s.players.length && html`<p class="soft">Nobody is playing right now.</p>`}<//>
    <${Card} title="Add a player"><div class="row"><input class="grow" placeholder="Minecraft name" aria-label="Minecraft name" value=${who} onInput=${(e) => setWho(e.target.value.trim())} />
      <${Button} disabled=${!running || !valid} onClick=${() => run(`whitelist add ${who}`, `Added ${who} to the whitelist`)}>Add to whitelist<//>
      <${Button} disabled=${!running || !valid} onClick=${() => run(`op ${who}`, `${who} is now an operator`)}>Make operator<//></div><//>
    ${group('Whitelist', data?.whitelist, 'Remove', 'whitelist remove', 'The whitelist is empty. It only takes effect when you turn it on in Settings.')}
    ${group('Operators', data?.ops, 'Remove operator', 'deop', 'Nobody can use admin commands in the game yet.')}
    ${group('Banned', data?.banned, 'Unban', 'pardon', 'Nobody is banned.')}</div>`;
}

const GAME = [
  ['motd', 'Message in the server list', 'text'],
  ['gamemode', 'Game mode', ['survival', 'creative', 'adventure', 'spectator'], 'survival'], ['difficulty', 'Difficulty', ['peaceful', 'easy', 'normal', 'hard'], 'easy'],
  ['max-players', 'Most players at once', 'number', 20], ['view-distance', 'View distance in chunks', 'number', 10],
  ['simulation-distance', 'Simulation distance in chunks', 'number', 10], ['spawn-protection', 'Spawn protection in blocks', 'number', 16],
];
const TOGGLES = [
  ['online-mode', 'Check accounts with Mojang', 'Turn this off only if you trust everyone who can reach the server. Without it, anyone can join under any name.', true],
  ['white-list', 'Whitelist only', 'Only players on the whitelist can join.', false],
  ['hardcore', 'Hardcore', 'Players who die can only watch.', false],
  ['allow-flight', 'Allow flight', 'Stops kicks for flying. Many mods need it.', false],
  ['enable-command-block', 'Command blocks', 'Let command blocks run.', false],
];

function GameSettings({ s }) {
  const { data, error } = useLoad(() => api('GET', `/servers/${s.id}/properties`), [s.id]);
  const [changes, set] = useState({});
  const val = (k, d = '') => changes[k] ?? data?.[k] ?? d;
  const put = (k, v) => set({ ...changes, [k]: v });
  const save = () => attempt(() => api('PUT', `/servers/${s.id}/properties`, changes), `Game settings saved${live(s) ? '. Restart the server to apply them.' : ''}`);
  if (!data) return html`<${Card} title="Game">${error && html`<div class="note bad">${error}</div>`}<//>`;
  return html`<${Card} title="Game"><div class="form"><div class="form two">${GAME.map(([k, label, type, d]) => html`<label class="field" key=${k}><span>${label}</span>
      ${Array.isArray(type) ? html`<select value=${val(k, d)} onChange=${(e) => put(k, e.target.value)}>${type.map((o) => html`<option key=${o} value=${o}>${cap(o)}</option>`)}</select>`
        : html`<input type=${type} value=${val(k, d)} onInput=${(e) => put(k, e.target.value)} />`}</label>`)}</div>
    ${TOGGLES.map(([k, label, hint, d]) => html`<label class="check" key=${k}><input type="checkbox" checked=${String(val(k, d)) === 'true'} onChange=${(e) => put(k, e.target.checked)} /><span>${label}<small>${hint}</small></span></label>`)}
    <div><${Button} kind="primary" disabled=${!Object.keys(changes).length} onClick=${save}>Save game settings<//></div></div><//>`;
}

export function Settings({ s, system }) {
  const pick = (x) => ({ name: x.name, memoryMb: x.memoryMb, port: x.port, jvmArgs: x.jvmArgs, autoStart: x.autoStart, autoRestart: x.autoRestart });
  const [f, set] = useState(() => pick(s));
  const [v, setV] = useState({ type: s.type, version: s.version });
  const [ask, setAsk] = useState(false);
  const [typed, setTyped] = useState('');
  const [keep, setKeep] = useState(true);
  const same = v.type === s.type && v.version === s.version;
  const on = live(s);
  const save = () => attempt(() => api('PATCH', `/servers/${s.id}`, f), `Server settings saved${on ? '. Restart the server to apply them.' : ''}`);
  const reinstall = () => attempt(() => api('POST', `/servers/${s.id}/install`, v), `Now on ${system.types.find((t) => t.id === v.type).label} ${v.version}`);
  return html`<div class="settings"><div class="stack">
    <${Card} title="Server"><div class="form"><div class="form two">
      <label class="field"><span>Name</span><input maxlength="60" value=${f.name} onInput=${(e) => set({ ...f, name: e.target.value })} /></label>
      <label class="field"><span>Port</span><input type="number" min=${system.ports.min} max=${system.ports.max} disabled=${on} value=${f.port} onInput=${(e) => set({ ...f, port: Number(e.target.value) })} />
        <small>${on ? 'Stop the server to change this.' : `From ${system.ports.min} to ${system.ports.max}`}</small></label></div>
      <${MemoryField} system=${system} value=${f.memoryMb} onInput=${(memoryMb) => set({ ...f, memoryMb })} />
      <label class="check"><input type="checkbox" checked=${f.autoStart} onChange=${(e) => set({ ...f, autoStart: e.target.checked })} /><span>Start with CasaOS<small>Starts by itself after a reboot or an update of this app.</small></span></label>
      <label class="check"><input type="checkbox" checked=${f.autoRestart} onChange=${(e) => set({ ...f, autoRestart: e.target.checked })} /><span>Restart after a crash<small>Gives up after three crashes in ten minutes.</small></span></label>
      <label class="field"><span>Extra Java options</span><input spellcheck=${false} value=${f.jvmArgs} onInput=${(e) => set({ ...f, jvmArgs: e.target.value })} /><small>Leave empty unless you know you need them.</small></label>
      <div><${Button} kind="primary" onClick=${save}>Save server settings<//></div></div><//>
    <${Card} title="Type and version"><div class="form"><${TypePicker} system=${system} ...${v} onChange=${setV} />
      <p class="soft">${same ? 'Installs the newest release of this version again. Your files are kept.' : 'Your world is backed up first. Mods and plugins stay in their folders, but may need versions that match.'}</p>
      <div><${Button} disabled=${on || Boolean(s.task) || !v.version} onClick=${reinstall}>${same ? 'Reinstall' : `Change to ${v.version}`}<//>${on && html` <span class="soft">Stop the server first.</span>`}</div></div><//>
    <${Card} title="Delete server"><p class="soft" style="margin-bottom:16px">Deletes the worlds, mods and settings of this server.</p><${Button} kind="danger" icon="trash" disabled=${on || Boolean(s.task)} onClick=${() => setAsk(true)}>Delete server<//><//></div>
    <${GameSettings} s=${s} key=${s.id} />
    ${ask && html`<${Dialog} title=${`Delete ${s.name}?`} onClose=${() => setAsk(false)}><p>Its worlds and files are deleted for good. Type the server's name to confirm.</p>
      <input aria-label="Server name" placeholder=${s.name} value=${typed} onInput=${(e) => setTyped(e.target.value)} />
      <label class="check"><input type="checkbox" checked=${keep} onChange=${(e) => setKeep(e.target.checked)} /><span>Keep its backups<small>They stay in the app's backups folder.</small></span></label>
      <div class="row end"><${Button} onClick=${() => setAsk(false)}>Cancel<//><${Button} kind="danger" disabled=${typed.trim() !== s.name}
        onClick=${() => attempt(() => api('DELETE', `/servers/${s.id}?keepBackups=${keep ? 1 : 0}`), `Deleted ${s.name}`).then((ok) => { if (ok) location.hash = '#/'; })}>Delete server<//></div><//>`}
  </div>`;
}
