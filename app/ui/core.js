// Shared state, the bridge to Windows, and small DOM helpers.
import { freshFocus, dayKey } from './logic.js';

const T = window.__TAURI__;
const demo = T ? null : await import('./demo.js');
export const invoke = T ? T.core.invoke : demo.invoke;
export const listen = T ? (name, fn) => T.event.listen(name, (e) => fn(e.payload)) : demo.listen;
export const onDrop = (fn) => T?.webview.getCurrentWebview().onDragDropEvent((e) => fn(e.payload));
export const channel = (fn) => {
  if (!T) return { onmessage: fn };
  const c = new T.core.Channel();
  c.onmessage = fn;
  return c;
};

const defaults = {
  settings: {
    minimal: false, large: false, offset: 0, sound: true, lyrics: true, agentAlerts: true, approve: false,
    city: null, method: 'karachi', asr: 1, prayer: true, prayerLead: 10,
    water: { on: true, goal: 2000, glass: 250, every: 60, from: 9, to: 21 },
    focus: { work: 25, short: 5, long: 15, rounds: 4 },
    ai: { source: '', base: 'http://localhost:3001/v1', model: '', plan: { claude: 'sonnet', chatgpt: '', google: '' }, useTasks: true, voice: '', lang: 'en-IN', words: '' },
  },
  tasks: [], shelf: [], focus: null, focusLog: {}, water: { day: '', ml: 0, last: 0, nudged: 0 },
};
const merge = (base, over) => {
  if (Array.isArray(base) || base === null || typeof base !== 'object') return over === undefined ? base : over;
  const out = { ...base };
  for (const k in over) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  return out;
};

export let S = defaults;
export let loadError = '';
export async function load() {
  try {
    const raw = await invoke('load_state');
    S = merge(defaults, raw ? JSON.parse(raw) : {});
  } catch (e) {
    loadError = String(e);
  }
  S.focus ??= freshFocus(S.settings.focus);
  today();
}
let timer;
export function save() {
  if (loadError) return; // never overwrite a file we could not read
  clearTimeout(timer);
  timer = setTimeout(() => invoke('save_state', { json: JSON.stringify(S) }).catch(console.error), 250);
}
/** Water restarts each day. */
export function today() {
  const k = dayKey();
  if (S.water.day !== k) S.water = { day: k, ml: 0, last: 0, nudged: 0 };
  return S.water;
}

/** Live data pushed from Windows; not saved. */
export const live = { media: null, art: null, tint: '', lyrics: null, agents: { tools: [], jobs: [] }, battery: null };

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

const paths = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  agents: 'M5 7l5 5-5 5M13 17h6',
  music: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  focus: 'M12 8v5l3 2M9 2h6M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  tasks: 'M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M12 6.5h8M12 13.5h8M12 20h8M5 20h1',
  shelf: 'M4 8l2-4h12l2 4M4 8v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8M4 8h16M9 12h6',
  water: 'M12 3s6.5 7 6.5 11.5a6.5 6.5 0 0 1-13 0C5.500 10 12 3 12 3z',
  prayer: 'M19 14.500A7.500 7.500 0 1 1 10.500 4a6 6 0 0 0 8.500 10.500zM17 4v4M15 6h4',
  ask: 'M20 11.500a7.500 7.500 0 0 1-11 6.600L4 20l1.500-4.500A7.500 7.500 0 1 1 20 11.500z',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM9 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11.500a6 6 0 0 0 12 0M12 17.500V21',
  grow: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7', shrink: 'M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6', plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18', check: 'M5 12.500l4.500 4.500L19 7.500', left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7',
  reset: 'M4 12a8 8 0 1 0 2.500-5.800M4 4v4.500h4.500',
  play: 'M7 4.500v15l13-7.500z', pause: 'M6 4.500h4v15H6zM14 4.500h4v15h-4z', next: 'M4 5l10 7L4 19zM16 5h3v14h-3z', prev: 'M20 5L10 12l10 7zM5 5h3v14H5z',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(s.namespaceURI, 'path');
  p.setAttribute('d', paths[name]);
  s.append(p);
  return s;
}

export const TOOLS = { claude: { name: 'Claude Code', short: 'Claude', letter: 'C' }, chatgpt: { name: 'ChatGPT / Codex', short: 'ChatGPT', letter: 'G' }, antigravity: { name: 'Antigravity', short: 'Antigravity', letter: 'A' } };
export const STATUS = { working: 'Working', waiting: 'Needs you', done: 'Finished', failed: 'Failed' };
export const mark = (tool, small) => h('span', { class: `mark${small ? ' s' : ''}`, style: { '--c': `var(--${tool})` }, 'aria-hidden': 'true' }, TOOLS[tool].letter);
export const statusMark = (status, tool) => h('span', { class: `st ${status}`, style: { '--c': tool ? `var(--${tool})` : 'var(--text)' }, role: 'img', 'aria-label': STATUS[status] || 'Not running' },
  status === 'done' ? icon('check') : status === 'failed' ? icon('x') : status === 'waiting' ? '!' : null);

let audio;
export function chime(notes = [660, 880]) {
  if (!S.settings.sound) return;
  try {
    audio ??= new AudioContext();
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.16;
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.7);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.75);
    });
  } catch (e) { console.error(e); }
}
export const hhmm = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
