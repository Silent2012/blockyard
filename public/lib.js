import { html, useEffect, useRef, useState } from './vendor/preact.js';
import { paths } from './icons.js';

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch('/api' + url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the panel. Is it still running?');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !/^\/(login|setup)/.test(url)) window.dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new Error(data.error || `The panel answered with an error (${res.status}).`);
  return data;
}

/** Send a file as the raw request body, reporting progress from 0 to 1. */
export function upload(method, url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, '/api' + url);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status < 300) resolve(data);
      else reject(new Error(data.error || `The upload failed (${x.status}).`));
    };
    x.onerror = () => reject(new Error(`The upload of ${file.name} was interrupted.`));
    x.send(file);
  });
}

export const bytes = (n) => {
  if (n == null) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
export const count = (n) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const address = (s) => (s.port === 25565 ? location.hostname : `${location.hostname}:${s.port}`);

export const Icon = ({ name, size = 18 }) => html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
  dangerouslySetInnerHTML=${{ __html: paths[name] }} />`;

let notify = () => {};
export const toast = (text, bad = false) => notify({ text, bad, id: Math.random() });
export function Toasts() {
  const [t, set] = useState(null);
  useEffect(() => { notify = set; }, []);
  useEffect(() => {
    if (!t) return;
    const timer = setTimeout(() => set(null), t.bad ? 8000 : 3500);
    return () => clearTimeout(timer);
  }, [t]);
  return html`<div class="toasts" role="status">${t && html`<div class=${'toast' + (t.bad ? ' bad' : '')} key=${t.id}>
    <${Icon} name=${t.bad ? 'warn' : 'check'} /> <span>${t.text}</span>
    <button class="icon-btn bare" aria-label="Dismiss" onClick=${() => set(null)}><${Icon} name="x" size=${16} /></button></div>`}</div>`;
}

/** Run an action, show its error if it fails, and report whether it worked. */
export async function attempt(fn, done) {
  try {
    const r = await fn();
    if (done) toast(typeof done === 'function' ? done(r) : done);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

/** Load data now, and again whenever deps change or reload() is called. */
export function useLoad(fn, deps) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const [n, bump] = useState(0);
  useEffect(() => {
    let live = true;
    set((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => live && set({ data, error: null, loading: false }),
      (e) => live && set((s) => ({ data: s.data, error: e.message, loading: false })),
    );
    return () => { live = false; };
  }, [...deps, n]);
  return { ...state, reload: () => bump((x) => x + 1) };
}

export function Button({ icon, kind = '', busy, children, ...rest }) {
  const [working, setWorking] = useState(false);
  const click = rest.onClick && (async (e) => {
    const p = rest.onClick(e);
    if (p?.then) {
      setWorking(true);
      try { await p; } finally { setWorking(false); }
    }
  });
  return html`<button type="button" ...${rest} class=${`btn ${kind}`} onClick=${click} disabled=${rest.disabled || busy || working}>
    ${icon && html`<${Icon} name=${icon} />`}${children}</button>`;
}

export function IconButton({ icon, label, ...rest }) {
  return html`<button type="button" class="icon-btn" title=${label} aria-label=${label} ...${rest}><${Icon} name=${icon} size=${16} /></button>`;
}

export function Card({ title, side, children, cls = '' }) {
  return html`<section class=${'card ' + cls}>
    ${title && html`<header><h2>${title}</h2>${side && html`<div class="side">${side}</div>`}</header>`}${children}</section>`;
}

export function Dialog({ title, onClose, children }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog ref=${ref} onClose=${onClose} aria-label=${title} onClick=${(e) => e.target === ref.current && ref.current.close()}>
    <div class="dialog"><h2>${title}</h2>${children}</div></dialog>`;
}

export function Confirm({ title, text, action, onYes, onClose }) {
  return html`<${Dialog} title=${title} onClose=${onClose}><p>${text}</p>
    <div class="row end"><${Button} onClick=${onClose}>Cancel<//>
    <${Button} kind="danger" onClick=${async () => { await onYes(); onClose(); }}>${action}<//></div><//>`;
}

export const Progress = ({ value, label }) => html`<div class="progress" role="progressbar" aria-label=${label} aria-valuenow=${value ?? undefined}>
  <span>${label}${value != null ? ` ${value}%` : ''}</span><div><i class=${value == null ? 'busy' : ''} style=${value == null ? '' : `width:${value}%`} /></div></div>`;

export const Empty = ({ icon, title, children }) => html`<div class="empty"><${Icon} name=${icon} size=${28} /><h3>${title}</h3><p>${children}</p></div>`;

/** Drop zone that also opens a file picker. */
export function Drop({ children, onFiles, accept, multiple, disabled }) {
  const [over, setOver] = useState(false);
  const input = useRef();
  const take = (list) => { if (!disabled && list.length) onFiles([...list]); };
  return html`<label class=${`drop ${over ? 'over' : ''} ${disabled ? 'off' : ''}`}
    onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)}
    onDrop=${(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
    <input ref=${input} type="file" accept=${accept} multiple=${multiple} disabled=${disabled}
      onChange=${(e) => { take(e.target.files); e.target.value = ''; }} />
    <${Icon} name="upload" size=${22} /><span>${children}</span></label>`;
}
