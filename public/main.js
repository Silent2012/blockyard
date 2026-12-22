import { html, render, useEffect, useState } from './vendor/preact.js';
import { api, attempt, bytes, Icon, Progress, Toasts, useLoad } from './lib.js';
import { Addons, Console, Files, Home, NewServer, Overview, Players, PowerButtons, Settings, STATUS, Worlds } from './pages.js';

const route = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
function useRoute() {
  const [r, set] = useState(route);
  useEffect(() => {
    const f = () => { set(route()); scrollTo(0, 0); };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}

const EMPTY = { id: null, log: [], samples: [], peaks: [] };

/** Keep the server list, and one server's console and numbers, live. */
function useSocket(id) {
  const [servers, setServers] = useState(null);
  const [feed, setFeed] = useState(EMPTY);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let ws, retry, flush, closed = false, lines = [];
    setFeed(EMPTY);
    const on = {
      servers: setServers,
      server: (s) => setServers((l) => (l.some((x) => x.id === s.id) ? l.map((x) => (x.id === s.id ? s : x)) : [...l, s])),
      removed: (x) => setServers((l) => l.filter((s) => s.id !== x)),
      history: (h) => { lines = []; setFeed({ id, ...h }); },
      line: (l) => {
        lines.push(l);
        // Startup prints hundreds of lines a second, so draw them in batches.
        flush ??= setTimeout(() => {
          const add = lines;
          lines = [];
          flush = null;
          setFeed((f) => ({ ...f, log: [...f.log, ...add].slice(-1000) }));
        }, 60);
      },
      sample: ({ peaks, ...s }) => {
        setFeed((f) => ({ ...f, peaks, samples: [...f.samples, s].slice(-180) }));
        setServers((l) => l.map((x) => (x.id === id ? { ...x, stats: s } : x)));
      },
    };
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${id ? `?server=${encodeURIComponent(id)}` : ''}`);
      ws.onopen = () => setOnline(true);
      ws.onmessage = (e) => { const m = JSON.parse(e.data); on[m.type]?.(m.data); };
      ws.onclose = () => {
        if (closed) return;
        setOnline(false);
        retry = setTimeout(() => { api('GET', '/servers').catch(() => {}); connect(); }, 2000);
      };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); clearTimeout(flush); ws.close(); };
  }, [id]);
  return { servers, feed, online };
}

function Gate({ ready, onDone }) {
  const [password, set] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', ready ? '/login' : '/setup', { password });
      onDone();
    } catch (x) { setError(x.message); }
  };
  return html`<div class="gate"><form onSubmit=${submit}><img src="/logo.svg" alt="" />
    <div><h1>${ready ? 'Sign in to Blockyard' : 'Set a password'}</h1>${!ready && html`<p class="soft" style="margin-top:8px">Anyone who can open this page could control your servers, so pick a password only you know.</p>`}</div>
    <label class="field"><span>Password</span><input type="password" autofocus required minlength=${ready ? undefined : 8} autocomplete=${ready ? 'current-password' : 'new-password'} value=${password} onInput=${(e) => set(e.target.value)} />
      ${!ready && html`<small>At least 8 characters</small>`}</label>
    ${error && html`<div class="note bad" role="alert">${error}</div>`}
    <button class="btn primary">${ready ? 'Sign in' : 'Set password'}</button></form></div>`;
}

const TABS = [['', 'Overview'], ['console', 'Console'], ['addons', null], ['worlds', 'Worlds'], ['files', 'Files'], ['players', 'Players'], ['settings', 'Settings']];
const PAGES = { '': Overview, console: Console, addons: Addons, worlds: Worlds, files: Files, players: Players, settings: Settings };

function Server({ s, tab, system, feed }) {
  const Page = PAGES[tab] ?? Overview;
  return html`<div class="head"><a class="icon-btn" href="#/" aria-label="All servers"><${Icon} name="back" /></a>
      <div class="grow"><div class="title"><h1>${s.name}</h1><span class=${`badge ${s.status}`}>${STATUS[s.status]}</span></div><p>${s.typeLabel} ${s.version}</p></div>
      <div class="row"><${PowerButtons} s=${s} /></div></div>
    <nav class="tabs" aria-label="Server pages">${TABS.map(([id, label]) => html`<a key=${id} class=${id === tab ? 'on' : ''} aria-current=${id === tab ? 'page' : undefined}
      href=${`#/s/${s.id}${id && '/' + id}`}>${label ?? (s.addon === 'plugin' ? 'Plugins' : 'Mods')}</a>`)}</nav>
    ${s.task && html`<div style="margin-bottom:22px"><${Progress} label=${s.task.label} value=${s.task.progress} /></div>`}
    ${s.status === 'crashed' && tab !== 'console' && html`<div class="note bad" style="margin-bottom:22px"><${Icon} name="warn" /><span>The server stopped unexpectedly. <a class="link" href=${`#/s/${s.id}/console`}>Open the console</a> to see why.</span></div>`}
    <${Page} key=${s.id} s=${s} system=${system} feed=${feed} />`;
}

function Shell({ onOut }) {
  const [page, id, tab = ''] = useRoute();
  const { servers, feed, online } = useSocket(page === 's' ? id : null);
  const { data: system, error } = useLoad(() => api('GET', '/system'), [page, id]);
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [page, id, tab]);
  const s = page === 's' && servers?.find((x) => x.id === id);
  useEffect(() => { document.title = s ? `${s.name} - Blockyard` : 'Blockyard'; }, [s?.name]);

  let body = null;
  if (error && !system) body = html`<div class="note bad">${error}</div>`;
  else if (servers && system) {
    if (page === 'new') body = html`<${NewServer} system=${system} />`;
    else if (s) body = html`<${Server} s=${s} tab=${tab} system=${system} feed=${feed} />`;
    else if (page === 's') body = html`<div class="note">That server does not exist. <a class="link" href="#/">See all servers</a></div>`;
    else body = html`<${Home} servers=${servers} />`;
  }
  return html`<div class=${'shell' + (menu ? ' menu-open' : '')}>
    <div class="topbar"><button class="icon-btn" aria-label="Menu" aria-expanded=${menu} onClick=${() => setMenu(!menu)}><${Icon} name=${menu ? 'x' : 'menu'} /></button><img src="/logo.svg" alt="" />Blockyard</div>
    <aside class="sidebar"><a class="brand" href="#/"><img src="/logo.svg" alt="" />Blockyard</a>
      <a class=${'nav' + (page === 'new' ? '' : ' on')} href="#/"><${Icon} name="server" />Servers</a>
      <div class="tree"><a href="#/new" class=${page === 'new' ? 'on' : ''}><span>New server</span><${Icon} name="plus" size=${16} /></a>
        ${servers?.map((x) => html`<a key=${x.id} href=${`#/s/${x.id}`} class=${x.id === id ? 'on' : ''}><span>${x.name}</span><i class=${`dot ${x.status}`} title=${STATUS[x.status]} /></a>`)}</div>
      ${system && html`<div class="host"><b>This machine</b><div><span>Free memory</span><span>${bytes(system.freeMemory)}</span></div><div><span>Free disk</span><span>${bytes(system.freeDisk)}</span></div></div>`}
      <button class="nav" style=${system ? '' : 'margin-top:auto'} onClick=${() => attempt(() => api('POST', '/logout')).then(onOut)}><${Icon} name="out" />Sign out</button></aside>
    <main>${!online && html`<div class="note bad" style="margin-bottom:20px"><${Icon} name="warn" />Lost the connection to Blockyard. Trying again.</div>`}${body}</main></div>`;
}

function App() {
  const { data, error, reload } = useLoad(() => api('GET', '/session'), []);
  useEffect(() => { addEventListener('signed-out', reload); return () => removeEventListener('signed-out', reload); }, []);
  return html`${error ? html`<div class="gate"><div class="note bad">${error} <button class="link" onClick=${reload}>Try again</button></div></div>`
    : data && (data.signedIn ? html`<${Shell} onOut=${reload} />` : html`<${Gate} ready=${data.ready} onDone=${reload} />`)}<${Toasts} />`;
}

render(html`<${App} />`, document.getElementById('app'));
