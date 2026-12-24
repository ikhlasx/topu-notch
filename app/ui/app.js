// The notch itself: open/close, tabs, the resting pill, toasts and reminders.
import { S, load, loadError, save, today, live, invoke, listen, onDrop, h, icon, mark, statusMark, TOOLS, STATUS, chime, hhmm } from './core.js';
import { pages, ui, addFiles, drink, focusToggle, talk, PHASE } from './pages.js';
import * as L from './logic.js';
import { nextPrayer } from './prayer.js';

const $ = (id) => document.getElementById(id);
const notch = $('notch'), panel = $('panel'), view = $('page');
let state = 'closed', page = 'home', inside = false, timer, hold = false;

/* ---- Shape ---- */
/** Compact unless asked for the large view; a page with no compact form is always large. */
const large = () => S.settings.large || !pages[page].compact;
const ring = Object.keys(pages).filter((k) => pages[k].compact);
function step(by) {
  const i = ring.indexOf(page);
  open(ring[(i + by + ring.length) % ring.length], by);
}
function resize() {
  S.settings.large = !large(); // from Settings, which is always large, this goes back to compact
  if (!S.settings.large && !pages[page].compact) page = 'home';
  save();
  hold = true; // the edge moves away from the pointer; don't take that for leaving
  open(page);
}
function shape() {
  const min = S.settings.minimal;
  const [w, ht] = state === 'open' ? (large() ? [760, pages[page].height] : [400, pages[page].small || 178]) : state === 'approve' ? [440, 236] : state === 'toast' ? [388, 62] : min ? [88, 7] : [busyLabel() ? 252 : 148, 28];
  notch.dataset.state = state;
  notch.classList.toggle('minimal', min);
  notch.style.setProperty('--w', `${w}px`);
  notch.style.setProperty('--h', `${ht}px`);
  panel.inert = state !== 'open';
  $('ask-card').inert = state !== 'approve';
  invoke('set_hit', { x: (innerWidth - w) / 2, y: 0, w, h: ht + (state === 'closed' ? 2 : 6) });
}
function open(p, dir = 0) {
  if (state === 'approve') { if (p) page = p; return; } // decide first
  if (p) page = p;
  clearTimeout(timer);
  if (state !== 'open' || p) { state = 'open'; pages[page].enter?.(); shape(); render(true); if (dir) slide(dir); }
}
function slide(dir) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  view.animate([{ opacity: 0, transform: `translateX(${dir * 14}px)` }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
}
function close() {
  if (state !== 'open') return;
  hold = false;
  document.activeElement?.blur();
  state = 'closed';
  shape();
  pill();
  nextToast();
}
/** Typing, a running answer or a page opened by shortcut keeps the panel up. */
const busy = () => hold || (document.hasFocus() && /INPUT|SELECT/.test(document.activeElement?.tagName) && !['checkbox', 'range'].includes(document.activeElement.type)) || pages[page].busy?.();
function leave() {
  clearTimeout(timer);
  timer = setTimeout(() => { if (!inside && !busy()) close(); }, 420);
}

/* ---- Pages ---- */
ui.go = (p) => open(p);
ui.refresh = () => { if (state === 'open') render(); pill(); };
ui.apply = () => { invoke('sync_settings', { minimal: S.settings.minimal, offset: S.settings.offset }); shape(); pill(); };
ui.toast = (t) => toast(t);

function render(fresh) {
  const p = pages[page], scroll = view.querySelector('.scroll')?.scrollTop;
  const big = large();
  notch.dataset.page = page;
  notch.classList.toggle('large', big);
  $('title').textContent = p.title;
  if (!$('tabs').children.length) for (const k of Object.keys(pages)) $('tabs').append(h('button', { 'data-p': k, title: pages[k].title, 'aria-label': pages[k].title, onclick: () => open(k) }, icon(k)));
  for (const b of $('tabs').children) b.toggleAttribute('aria-current', b.dataset.p === page);
  $('dots').replaceChildren(...(big ? [] : ring.map((k) => h('button', { title: pages[k].title, 'aria-label': pages[k].title, 'aria-current': k === page ? 'page' : null, onclick: () => open(k, ring.indexOf(k) - ring.indexOf(page)) }))));
  const label = big ? 'Compact view' : 'Large view';
  $('tools').replaceChildren(...[!big && h('button', { class: 'ico', title: 'Settings', 'aria-label': 'Settings', onclick: () => open('settings') }, icon('settings')),
    h('button', { class: 'ico', title: label, 'aria-label': label, onclick: resize }, icon(big ? 'shrink' : 'grow'))].filter(Boolean));
  view.replaceChildren(big ? p.render() : p.compact());
  if (!fresh && scroll) { const s = view.querySelector('.scroll'); if (s) s.scrollTop = scroll; }
  p.tick?.(view);
  p.after?.(view);
  if (page === 'music' && live.tint) notch.style.setProperty('--cover', live.tint);
  notch.classList.toggle('tinted', page === 'music' && !!live.tint);
  header();
}
function header() {
  const d = new Date();
  const b2 = live.battery;
  $('when').replaceChildren(...(b2?.present ? [h('span', { class: `batt${b2.charging ? ' plug' : ''}${b2.percent < 20 ? ' low' : ''}`, style: { '--v': `${b2.percent}%` }, role: 'img', 'aria-label': `Battery ${b2.percent}%`, title: `Battery ${b2.percent}%${b2.charging ? ', plugged in' : ''}` })] : []), d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }), h('b', { class: 'num' }, hhmm(d)));
  const top = live.agents.jobs[0], b = $('tabs').querySelector('[data-p="agents"]');
  b?.querySelector('.dot')?.remove();
  if (b && ['waiting', 'working'].includes(top?.status)) b.append(h('i', { class: 'dot', style: { background: top.status === 'waiting' ? 'var(--warn)' : `var(--${top.tool})` } }));
}

/* ---- Resting pill ---- */
const active = () => live.agents.jobs.filter((j) => j.status === 'working' || j.status === 'waiting');
function busyLabel() {
  const a = active();
  if (!a.length) return '';
  const wait = a.filter((j) => j.status === 'waiting');
  const set = wait.length ? wait : a;
  const names = [...new Set(set.map((j) => TOOLS[j.tool].short))];
  return names.length > 1 ? `${names.length} tools ${wait.length ? 'need you' : 'working'}` : `${names[0]} ${wait.length ? 'needs you' : 'working'}`;
}
let pillKey = '', pillWide = false;
function pill() {
  const a = active(), label = busyLabel(), f = S.focus, m = live.media;
  const seen = new Map(); // one mark per tool; the list is sorted with "needs you" first
  for (const j of a) if (!seen.has(j.tool)) seen.set(j.tool, j);
  const right = f.running ? `${PHASE[f.phase] === 'Focus' ? '' : 'Break '}${L.clock(L.focusLeft(f, Date.now()))}` : hhmm(new Date());
  const key = [label, [...seen.values()].map((j) => j.tool + j.status), right, m?.playing, S.settings.minimal].join();
  if (key === pillKey) return;
  const resized = pillWide !== !!label;
  pillKey = key;
  pillWide = !!label;
  const eq = h('span', { class: `eq${m?.playing ? ' on' : ''}` }, h('i'), h('i'), h('i'), h('i'));
  $('pill-left').replaceChildren(...(label ? [...[...seen.values()].map((j) => statusMark(j.status, j.tool)), h('span', { class: 'clip' }, label)] : m?.playing ? [eq] : [h('span', { class: 'st off' })]));
  $('pill-right').replaceChildren(h('span', { class: 'num' }, right));
  $('glow')?.remove();
  if (S.settings.minimal && a.length) notch.append(h('i', { id: 'glow', style: { background: a[0].status === 'waiting' ? 'var(--warn)' : `var(--${a[0].tool})` } }));
  if (state === 'closed' && resized) shape();
}

/* ---- Toasts ---- */
const queue = [];
let current = null, toastTimer;
function toast(t) {
  if (t.sound) chime(t.sound);
  queue.push(t);
  if (queue.length > 6) queue.shift();
  if (!current) nextToast();
}
function nextToast() {
  clearTimeout(toastTimer);
  if (state === 'approve') { if (current) queue.unshift(current); current = null; $('toast').classList.remove('on'); return; }
  current = queue.shift() || null;
  const el = $('toast');
  el.classList.toggle('on', !!current);
  if (!current) {
    if (state === 'toast') { state = 'closed'; shape(); pill(); }
    return;
  }
  const t = current;
  const done = () => { if (current === t) nextToast(); };
  el.dataset.page = t.page || t.icon || 'home';
  el.replaceChildren(...h('div', {}, h('div', { class: 'badge' }, t.mark || icon(t.icon || 'home')),
    h('div', { class: 'txt', onclick: () => { if (t.page) { done(); open(t.page); } } }, h('strong', { class: 'clip' }, t.title), t.body && h('div', { class: 'muted clip' }, t.body)),
    t.action && h('button', { class: 'btn main', onclick: () => { t.action[1](); done(); } }, t.action[0]), h('button', { class: 'ico', 'aria-label': 'Dismiss', onclick: done }, icon('x'))).childNodes);
  if (state !== 'open') { state = 'toast'; shape(); }
  const wait = () => { toastTimer = setTimeout(() => (inside && state === 'toast' ? wait() : done()), t.long ? 12000 : 7000); };
  wait();
}

/* ---- Claude's permission requests ---- */
const asks = [];
let shownAsk = 0;
function onApproval(a) {
  a.at = Date.now();
  asks.push(a);
  chime([880, 660, 880]);
  // Don't pull a page away from under someone's typing.
  if (state === 'open' && busy()) toast({ mark: mark('claude'), title: 'Claude needs your permission', body: L.describeRequest(a.tool, a.input).what, action: ['Review', () => { hold = false; document.activeElement?.blur(); approveCard(); }], long: true });
  else approveCard();
}
function onApprovalOver(id) {
  const i = asks.findIndex((a) => a.id === id);
  if (i >= 0) asks.splice(i, 1);
  if (state === 'approve') approveCard();
}
function approveCard() {
  const a = asks[0], el = $('ask-card');
  if (!a) {
    shownAsk = 0;
    el.replaceChildren();
    if (state === 'approve') { state = 'closed'; shape(); pill(); nextToast(); }
    return;
  }
  const more = el.querySelector('.more');
  if (more) more.textContent = asks.length > 1 ? `${asks.length - 1} more waiting` : '';
  if (shownAsk === a.id && state === 'approve') return;
  shownAsk = a.id;
  clearTimeout(timer);
  clearTimeout(toastTimer);
  const { what, detail } = L.describeRequest(a.tool, a.input), long = detail.length > 20000;
  const job = live.agents.jobs.find((j) => j.id === a.session);
  const answer = (yes) => { if (shownAsk !== a.id) return; invoke('approval_answer', { id: a.id, yes }); onApprovalOver(a.id); };
  const allow = h('button', { class: 'btn main', disabled: true, onclick: () => answer(true) }, 'Allow once');
  const deny = h('button', { class: 'btn', disabled: true, onclick: () => answer(false) }, 'Deny');
  el.replaceChildren(...h('div', {},
    h('div', { class: 'row' }, mark('claude'), h('div', { style: { flex: 1, 'min-width': 0 } }, h('b', { class: 'clip', style: { display: 'block', 'font-size': '14px' } }, `Claude wants to ${what}`), h('small', { class: 'clip muted', style: { display: 'block' }, title: a.cwd }, [job?.title, String(a.cwd || '')].filter(Boolean).join(' · '))), h('small', { class: 'more muted' }, asks.length > 1 ? `${asks.length - 1} more waiting` : '')),
    h('pre', { class: 'scroll', tabIndex: 0 }, long ? `${detail.slice(0, 20000)}\n…` : detail),
    h('div', { class: 'row' }, h('button', { class: 'btn quiet', onclick: () => answer(null) }, 'Answer in Claude'), h('span', { class: 'muted clip', style: { flex: 1 } }, long ? 'Too long to show in full' : ''), deny, !long && allow)).childNodes);
  if (state === 'toast') { if (current) queue.unshift(current); current = null; $('toast').classList.remove('on'); }
  state = 'approve';
  shape();
  // The card appears under the pointer uninvited: ignore a click that was meant for something else.
  setTimeout(() => { allow.disabled = false; deny.disabled = false; }, 900);
}

/* ---- Reminders: compared with the clock, so sleep or throttling can't skew them ---- */
const fired = new Set();
const started = Date.now();
/** True once per key, if `at` passed within the last two minutes while we were running. */
function due(key, at, now) {
  if (now < at || now - at > 120000 || at < started - 60000 || fired.has(key)) return false;
  fired.add(key);
  return true;
}
function reminders() {
  const now = Date.now(), d = new Date(now), s = S.settings, f = S.focus;
  if (f.running && now >= f.endsAt) {
    const late = now - f.endsAt > 300000; // the PC slept through it
    if (f.phase === 'work') { const k = L.dayKey(new Date(f.endsAt)); S.focusLog[k] = (S.focusLog[k] || 0) + s.focus.work; }
    S.focus = L.focusNext(f, s.focus);
    save();
    if (!late) toast({ icon: 'focus', title: f.phase === 'work' ? 'Focus round done' : 'Break over', body: `Next: ${PHASE[S.focus.phase].toLowerCase()}, ${s.focus[S.focus.phase]} min`, action: ['Start', focusToggle], page: 'focus', sound: [523, 659, 784], long: true });
    ui.refresh();
  }
  const w = today();
  // Count from launch at the earliest, so starting the PC late isn't met with a nag.
  if (L.waterDue(d, { ...w, nudged: Math.max(w.nudged || 0, started) }, s.water)) {
    w.nudged = now;
    save();
    toast({ icon: 'water', title: 'Time for some water', body: `${(w.ml / 1000).toFixed(2)} of ${s.water.goal / 1000} L so far`, action: [`Drink ${s.water.glass} ml`, drink], page: 'water', sound: [880, 1175] });
  }
  if (s.prayer && s.city) {
    const lead = s.prayerLead * 60000;
    const at = nextPrayer(new Date(now - 60000), s.city, s.method, s.asr); // still "next" for a minute after it starts
    if (at && due(`p${+at.at}`, +at.at, now)) toast({ icon: 'prayer', title: `It's time for ${at.name}`, body: `${hhmm(at.at)} in ${s.city.name}`, page: 'prayer', sound: [440, 554, 659, 554], long: true });
    else if (at && lead && now < at.at && due(`l${+at.at}`, at.at - lead, now)) toast({ icon: 'prayer', title: `${at.name} in ${L.span(at.at - now)}`, body: `${hhmm(at.at)} in ${s.city.name}`, page: 'prayer', sound: [440, 554] });
  }
  const k = L.dayKey(d);
  for (const t of S.tasks) if (t.time && !t.done && t.day === k && due(`t${t.id}${t.time}`, +new Date(`${k}T${t.time}`), now)) toast({ icon: 'tasks', title: t.text, body: `Planned for ${t.time}`, action: ['Done', () => { t.done = true; save(); ui.refresh(); }], page: 'tasks', sound: [660, 880], long: true });
}

/* ---- Music extras ---- */
let trackKey = '';
function onMedia(m) {
  const key = m ? `${m.title}\n${m.artist}` : '';
  live.media = m;
  if (key !== trackKey) {
    trackKey = key;
    live.lyrics = m && { state: 'loading' };
    // Wait a moment: the length arrives after the title, and skipping through songs shouldn't query each one.
    if (m) setTimeout(() => { if (trackKey === key) getLyrics(key); }, 1200);
  }
  if (page === 'music') ui.refresh(); else pill();
}
async function getLyrics(key) {
  const m = live.media;
  if (!S.settings.lyrics || !m) return;
  let r;
  try {
    const v = m.artist ? await invoke('lyrics', { title: m.title, artist: m.artist, album: m.album, duration: m.duration }) : null;
    r = v ? { lines: L.parseLrc(v.syncedLyrics), plain: v.plainLyrics } : { state: 'none' };
  } catch { r = { state: 'offline' }; }
  if (trackKey !== key) return;
  live.lyrics = r;
  if (page === 'music') ui.refresh();
}
function onArt(src) {
  live.art = src;
  live.tint = '';
  if (src) {
    const img = new Image();
    img.onload = () => {
      const c = h('canvas', { width: 1, height: 1 }).getContext('2d');
      c.drawImage(img, 0, 0, 1, 1);
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
      const k = 110 / Math.max(r, g, b, 1); // dark enough for white text on any cover
      if (live.art === src) { live.tint = `rgb(${[r, g, b].map((v) => Math.round(v * k)).join(' ')})`; if (page === 'music') ui.refresh(); }
    };
    img.src = src;
  }
  if (page === 'music') ui.refresh();
}

/* ---- AI tools ---- */
let jobsBefore = null;
function onAgents(a) {
  const news = L.agentNews(jobsBefore, a.jobs);
  jobsBefore = a.jobs;
  live.agents = a;
  for (const x of [...asks]) if (L.answeredElsewhere(x, a.jobs.find((j) => j.id === x.session))) { invoke('approval_answer', { id: x.id, yes: null }); onApprovalOver(x.id); }
  if (S.settings.agentAlerts) for (const j of news) if (!(j.status === 'waiting' && asks.some((x) => x.session === j.id))) toast({ mark: mark(j.tool), title: `${TOOLS[j.tool].short} ${{ waiting: 'needs you', done: 'finished', failed: 'hit an error' }[j.status]}`, body: [j.title, j.folder].filter(Boolean).join(' · '), page: 'agents', sound: j.status === 'done' ? [660, 880] : [880, 660, 880], long: j.status !== 'done' });
  if (page === 'agents' || page === 'home') ui.refresh(); else { pill(); header(); }
}

/* ---- Start ---- */
await load();
ui.key = await invoke('ai_key_present').catch(() => false);
ui.voice.ready = await invoke('voice_ready').catch(() => false);
ui.plans = await invoke('plan_tools').catch(() => ({}));
S.settings.ai.source ||= S.settings.ai.model ? 'api' : ['claude', 'chatgpt', 'google'].find((k) => ui.plans[k]) || 'api';
await Promise.all([
  listen('hover', ({ inside: i, dragging }) => {
    inside = i;
    clearTimeout(timer);
    if (i) hold = false;
    if (!i) leave();
    else if (!dragging && state === 'closed') timer = setTimeout(() => { if (inside) open(); }, 130);
  }),
  listen('open', (p) => { hold = true; open(p === 'talk' ? 'ask' : p); if (p === 'talk') talk(); }),
  listen('media', onMedia), listen('art', onArt), listen('agents', onAgents), listen('approval', onApproval), listen('approval-over', onApprovalOver),
  listen('minimal', (on) => { S.settings.minimal = on; save(); ui.apply(); if (page === 'settings') ui.refresh(); }),
  listen('autostart', () => { if (page === 'settings') ui.refresh(); }),
]);
onDrop((e) => {
  if (e.type === 'enter' && e.paths?.length) { notch.classList.add('dropping'); open('shelf'); }
  if (e.type === 'leave' || e.type === 'drop') notch.classList.remove('dropping');
  if (e.type === 'leave') { inside = false; leave(); }
  if (e.type === 'drop' && e.paths.length) addFiles(e.paths);
});
notch.addEventListener('pointerdown', () => { hold = false; if (state === 'closed') open(); });
addEventListener('blur', () => { hold = false; if (!inside) leave(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') close();
  if (state === 'open' && !large() && /^Arrow(Left|Right)$/.test(e.key) && !/INPUT|SELECT/.test(document.activeElement?.tagName)) step(e.key === 'ArrowLeft' ? -1 : 1); });
for (const [id, by, name] of [['prev', -1, 'left'], ['next', 1, 'right']]) {
  $(id).append(icon(name));
  $(id).title = by < 0 ? 'Previous page' : 'Next page';
  $(id).setAttribute('aria-label', $(id).title);
  $(id).addEventListener('click', () => step(by));
}
let wheeled = 0;
panel.addEventListener('wheel', (e) => {
  const s = e.target.closest('.scroll');
  if (large() || (s && s.scrollHeight > s.clientHeight) || Date.now() - wheeled < 320 || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 12) return;
  wheeled = Date.now();
  step((e.deltaY || e.deltaX) > 0 ? 1 : -1);
}, { passive: true });
addEventListener('contextmenu', (e) => { if (!e.target.closest('input, .msg')) e.preventDefault(); });

ui.apply();
let last = '';
setInterval(() => {
  if (state === 'open') pages[page].tick?.(view);
  const s = Math.floor(Date.now() / 1000);
  if (s === last) return;
  last = s;
  reminders();
  pill();
  if (state === 'open') header();
  if (s % 30 === 0) battery();
}, 200);
const battery = async () => { live.battery = await invoke('battery'); };
await battery();
ui.approvals = await invoke('approvals_on').catch(() => false);
if (S.settings.approve && !ui.approvals) ui.approvals = await invoke('approvals_set', { on: true }).catch(() => false); // Topu moved or was updated
await invoke('ready');
if (S.settings.ai.model) invoke('ai_models', { base: S.settings.ai.base }).then((m) => { ui.models = m; }).catch(() => {});
if (loadError) toast({ icon: 'settings', title: "Couldn't read your saved data", body: 'Changes will not be saved until this is fixed.', long: true });
