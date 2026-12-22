import { html, useEffect, useRef, useState } from './vendor/preact.js';
import { bytes, clock } from './lib.js';

function useWidth() {
  const ref = useRef();
  const [w, set] = useState(500);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => set(Math.max(120, e.contentRect.width)));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w];
}

export function Ring({ value, color, label, detail }) {
  const c = 2 * Math.PI * 27;
  const known = value != null;
  const v = Math.max(0, Math.min(100, value ?? 0));
  return html`<div class="ring"><svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
    <circle cx="32" cy="32" r="27" class="track" />
    ${v > 0 && html`<circle cx="32" cy="32" r="27" class="value" stroke=${color} stroke-dasharray=${`${(v / 100) * c} ${c}`} transform="rotate(-90 32 32)" />`}
    <text x="32" y="36.5" text-anchor="middle">${known ? `${Math.round(v)}%` : '–'}</text></svg>
    <div><span>${label}</span><b>${detail}</b></div></div>`;
}

/** One measure over the last few minutes. */
export function Line({ samples, get, max, format, label }) {
  const [ref, w] = useWidth();
  const [at, setAt] = useState(null);
  const h = 170, left = 56, top = 10, bottom = 24;
  const ih = h - top - bottom, iw = w - left - 6;
  if (samples.length < 2) {
    return html`<div ref=${ref} class="chart blank">Numbers appear here while the server runs.</div>`;
  }
  const t0 = samples[0].at, t1 = samples.at(-1).at;
  const x = (s) => left + ((s.at - t0) / (t1 - t0)) * iw;
  const y = (v) => top + ih - (Math.min(v, max) / max) * ih;
  const pts = samples.map((s) => `${x(s).toFixed(1)},${y(get(s)).toFixed(1)}`);
  const hover = at == null ? null : samples[Math.min(at, samples.length - 1)];
  const move = (e) => {
    const px = e.clientX - ref.current.getBoundingClientRect().left;
    let best = 0;
    samples.forEach((s, i) => { if (Math.abs(x(s) - px) < Math.abs(x(samples[best]) - px)) best = i; });
    setAt(best);
  };
  return html`<div ref=${ref} class="chart" onPointerMove=${move} onPointerLeave=${() => setAt(null)}>
    <svg width=${w} height=${h} role="img" aria-label=${`${label}, now ${format(get(samples.at(-1)))}`}>
      ${[0, 0.5, 1].map((f) => html`<g><line x1=${left} x2=${w - 6} y1=${y(max * f)} y2=${y(max * f)} class="grid" />
        <text x="0" y=${y(max * f) + 4}>${format(max * f)}</text></g>`)}
      <polygon points=${`${left},${top + ih} ${pts.join(' ')} ${left + iw},${top + ih}`} class="area" />
      <polyline points=${pts.join(' ')} class="line" />
      <text x=${left} y=${h - 4}>${clock(t0)}</text><text x=${w - 6} y=${h - 4} text-anchor="end">${clock(t1)}</text>
      ${hover && html`<line x1=${x(hover)} x2=${x(hover)} y1=${top} y2=${top + ih} class="cross" /><circle cx=${x(hover)} cy=${y(get(hover))} r="4.5" class="dot" />`}
    </svg>
    ${hover && html`<div class="tip" style=${`left:${Math.max(60, Math.min(w - 60, x(hover)))}px;top:0`}><b>${format(get(hover))}</b> ${new Date(hover.at).toLocaleTimeString()}</div>`}
  </div>`;
}

export function StorageBars({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<div class="bars">${rows.map((r) => html`<div class="bar-row" key=${r.label} title=${`${r.label}: ${bytes(r.value)}`}>
    <span>${r.label}</span><div><i style=${`width:${(r.value / max) * 100}%;background:${r.color}`} /><b>${bytes(r.value)}</b></div></div>`)}</div>`;
}

/** Most players online at once in each five-minute slot of the last two hours. */
export function PlayerBars({ peaks }) {
  const [ref, w] = useWidth();
  const [on, setOn] = useState(null);
  const slot = 5 * 60_000, n = 24, h = 170, left = 28, top = 10, bottom = 24;
  const end = Math.floor(Date.now() / slot) * slot;
  const slots = Array.from({ length: n }, (_, i) => {
    const at = end - (n - 1 - i) * slot;
    return { at, players: peaks.find((p) => p.at === at)?.players ?? 0 };
  });
  const peak = Math.max(...slots.map((s) => s.players));
  const max = peak <= 4 ? 4 : Math.ceil(peak / 4) * 4;
  const ih = h - top - bottom, band = (w - left) / n, bw = Math.min(18, band * 0.55);
  const y = (v) => top + ih - (v / max) * ih;
  const s = on == null ? null : slots[on];
  return html`<div ref=${ref} class="chart" onPointerLeave=${() => setOn(null)}>
    <svg width=${w} height=${h} role="img" aria-label=${`Players online over the last two hours, at most ${peak}`}>
      ${[0, 0.5, 1].map((f) => html`<g><line x1=${left} x2=${w} y1=${y(max * f)} y2=${y(max * f)} class="grid" /><text x="0" y=${y(max * f) + 4}>${max * f}</text></g>`)}
      ${slots.map((b, i) => {
        const cx = left + band * (i + 0.5), bh = top + ih - y(b.players), r = Math.min(4, bh);
        return html`<g onPointerEnter=${() => setOn(i)}><rect x=${cx - band / 2} y=${top} width=${band} height=${ih} fill="transparent" />
          ${bh > 0 && html`<path d=${`M${cx - bw / 2},${top + ih}v${-(bh - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${bh - r}z`} class=${'col' + (on === i ? ' on' : '')} />`}</g>`;
      })}
      <text x=${left} y=${h - 4}>${clock(slots[0].at)}</text><text x=${w} y=${h - 4} text-anchor="end">${clock(end)}</text>
    </svg>
    ${s && html`<div class="tip" style=${`left:${Math.max(70, Math.min(w - 70, left + band * (on + 0.5)))}px;top:0`}><b>${s.players}</b> at most, ${clock(s.at)}</div>`}
  </div>`;
}
