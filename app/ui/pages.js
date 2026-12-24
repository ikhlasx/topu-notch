// One entry per page: title, height, render() -> node, and an optional tick() for live parts.
import { S, live, save, today, h, icon, invoke, channel, mark, statusMark, TOOLS, STATUS, hhmm } from './core.js';
import * as L from './logic.js';
import { METHODS, PRAYERS, prayerTimes, nextPrayer } from './prayer.js';

export const ui = { go: () => {}, refresh: () => {}, toast: () => {}, city: '', key: false, models: [], modelMsg: null, plans: {}, google: null, voice: { ready: false, progress: null } };
const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const ago = (t) => L.span(Date.now() - t);
const iconBtn = (name, label, onclick, props) => h('button', { class: 'ico', title: label, 'aria-label': label, onclick, ...props }, icon(name));
const next = () => S.settings.city && nextPrayer(new Date(), S.settings.city, S.settings.method, S.settings.asr);
const dayTasks = (k) => S.tasks.filter((t) => t.day === k).sort((a, b) => !!a.done - !!b.done || (a.time || '99').localeCompare(b.time || '99'));

const tile = (page, name, value, note, mark) => h('button', { class: 'tile', 'data-page': page, onclick: () => ui.go(page) }, mark || h('span', { class: 'glyph' }, icon(name)), h('span', { class: 'grow' }, h('b', { class: 'clip' }, value), h('small', { class: 'clip' }, note)));

/* Actions shared with the pill and toasts */
export function drink(n = 1) {
  const w = today();
  w.ml = Math.max(0, w.ml + n * S.settings.water.glass);
  if (n > 0) w.last = Date.now();
  save();
  ui.refresh();
}
export function focusToggle() {
  const f = S.focus, now = Date.now();
  S.focus = f.running ? { ...f, running: false, left: L.focusLeft(f, now) } : { ...f, running: true, endsAt: now + f.left };
  save();
  ui.refresh();
}

function jobRow(j) {
  return h('div', { class: 'job' }, statusMark(j.status, j.tool),
    h('div', { class: 'grow' }, h('div', { class: 'clip' }, j.title), h('small', { class: 'clip' }, `${TOOLS[j.tool].short} · ${STATUS[j.status]}${j.folder ? ` · ${j.folder}` : ''}`)));
}

function weekStrip(sel, pick) {
  const t = L.dayKey();
  return h('div', { class: 'week' }, DAYS.map((d) => h('span', {}, d)), L.week(new Date()).map((d) => dayBtn(d, t, sel, pick)));
}
function dayBtn(d, t, sel, pick, m) {
  const k = L.dayKey(d);
  return h('button', { class: `day${k === t ? ' today' : ''}${k === sel ? ' sel' : ''}${S.tasks.some((x) => x.day === k && !x.done) ? ' has' : ''}${m !== undefined && d.getMonth() !== m ? ' out' : ''}`, 'aria-label': d.toDateString(), 'aria-pressed': String(k === sel), onclick: () => pick(k) }, d.getDate());
}

const home = {
  title: 'Today', height: 232,
  render() {
    const jobs = live.agents.jobs.slice(0, 3), k = L.dayKey();
    const open = dayTasks(k).filter((t) => !t.done), p = next(), w = today(), b = live.battery;
    const min = S.focusLog[k] || 0;
    return h('div', { class: 'cols home' },
      h('button', { class: 'card', 'data-page': 'agents', onclick: () => ui.go('agents'), style: { 'align-self': 'stretch', display: 'flex', 'flex-direction': 'column' } }, h('h2', {}, 'AI tools'),
        jobs.length ? jobs.map(jobRow) : h('p', { class: 'muted' }, 'Nothing running. Claude Code, ChatGPT and Antigravity work shows up here.')),
      h('div', { class: 'card', 'data-page': 'tasks' }, weekStrip(null, (d) => { taskDay = d; ui.go('tasks'); }),
        h('button', { style: { 'text-align': 'left', width: '100%', 'margin-top': '10px' }, onclick: () => { taskDay = k; ui.go('tasks'); } },
          h('b', {}, open.length ? `${open.length} ${open.length === 1 ? 'task' : 'tasks'} left today` : 'No tasks left today'),
          h('div', { class: 'muted clip' }, open[0] ? `Next: ${open[0].text}${open[0].time ? `, ${open[0].time}` : ''}` : 'Click to add one'))),
      h('div', { class: 'stack' },
        h('button', { class: 'card mini', 'data-page': 'prayer', onclick: () => ui.go('prayer') }, p ? [h('b', {}, `${p.name} ${hhmm(p.at)}`), h('span', { class: 'muted' }, `in ${L.span(p.at - Date.now())}`)] : [h('b', {}, 'Prayer times'), h('span', { class: 'muted' }, 'Choose your city')]),
        h('button', { class: 'card mini', 'data-page': 'water', onclick: () => ui.go('water') }, h('div', { class: 'row', style: { 'justify-content': 'space-between' } }, h('b', { class: 'num' }, `${(w.ml / 1000).toFixed(2)} L`), h('span', { class: 'muted' }, 'Water')), h('div', { class: 'bar', style: { '--c': 'var(--water)', '--v': `${Math.min(100, (w.ml / S.settings.water.goal) * 100)}%` } }, h('i'))),
        h('div', { class: 'row muted', style: { 'justify-content': 'space-between', padding: '0 4px', 'font-size': '12px', 'white-space': 'nowrap' } }, h('span', {}, `Focus ${L.span(min * 60000).replace('under 1 min', '0 min')}`), b?.present && h('span', {}, `Battery ${b.percent}%${b.charging ? ' ⚡' : ''}`))));
  },
};

home.compact = () => {
  const j = live.agents.jobs[0], p = next(), w = today(), open = dayTasks(L.dayKey()).filter((t) => !t.done);
  return h('div', { class: 'tiles' },
    j ? tile('agents', 0, TOOLS[j.tool].short, `${STATUS[j.status]} · ${j.title}`, h('span', { class: 'glyph' }, statusMark(j.status, j.tool))) : tile('agents', 'agents', 'AI tools', 'Nothing running'),
    p ? tile('prayer', 'prayer', `${p.name} ${hhmm(p.at)}`, `in ${L.span(p.at - Date.now())}`) : tile('prayer', 'prayer', 'Prayer times', 'Choose your city'),
    tile('tasks', 'tasks', open.length ? `${open.length} ${open.length === 1 ? 'task' : 'tasks'} left` : 'No tasks left', open[0]?.text || 'Add one'),
    tile('water', 'water', `${(w.ml / 1000).toFixed(2)} L`, `of ${S.settings.water.goal / 1000} L today`));
};

const agents = {
  title: 'AI tools', height: 236,
  compact() {
    const { tools, jobs } = live.agents;
    return h('div', { class: 'mini-agents' },
      h('div', { class: 'trio' }, tools.map((t) => {
        const j = jobs.find((x) => x.tool === t.id), on = j && j.status !== 'done';
        return h('button', { class: `tool${on ? ' on' : ''}`, style: { '--c': `var(--${t.id})` }, disabled: !t.installed, title: `Open ${TOOLS[t.id].short}`, onclick: () => invoke('open_tool', { tool: t.id }).catch((e) => ui.toast({ title: String(e) })) },
          h('span', { class: 'row' }, mark(t.id, true), j ? statusMark(j.status, t.id) : null), h('b', { class: 'clip' }, TOOLS[t.id].short), h('small', { class: 'clip' }, !t.installed ? 'Not installed' : j ? STATUS[j.status] : t.running ? 'Idle' : 'Not open'));
      })),
      jobs[0] ? h('div', { class: 'scroll joblist' }, jobs.map((j) => h('div', { class: 'row' }, statusMark(j.status, j.tool), h('span', { class: 'clip', style: { flex: 1 } }, j.title), h('small', { class: 'muted num', 'data-since': j.since }, j.since ? ago(j.since) : ''))))
        : h('p', { class: 'muted' }, 'Start a task in any of these and it shows here.'));
  },
  render() {
    const { tools, jobs } = live.agents;
    return h('div', { class: 'cols agents' },
      h('div', { class: 'stack', style: { 'align-content': 'start', 'grid-auto-rows': 'auto', gap: '6px' } }, tools.map((t) => {
        const n = jobs.filter((j) => j.tool === t.id && ['working', 'waiting'].includes(j.status)).length;
        return h('button', { class: 'card tool', disabled: !t.installed, title: `Open ${TOOLS[t.id].short}`, onclick: () => invoke('open_tool', { tool: t.id }).catch((e) => ui.toast({ title: String(e) })) },
          mark(t.id), h('div', { style: { 'line-height': 1.25, 'min-width': 0 } }, h('div', { class: 'clip', style: { 'font-weight': 600 } }, TOOLS[t.id].name), h('small', { class: 'muted' }, !t.installed ? 'Not installed' : n ? `${n} active` : t.running ? 'Open, idle' : 'Not open')));
      })),
      jobs.length ? h('div', { class: 'scroll' }, jobs.map((j) => h('div', { class: 'job' }, statusMark(j.status, j.tool),
        h('div', { class: 'grow' }, h('div', { class: 'clip', title: j.title }, j.title), h('small', { class: 'clip' }, [TOOLS[j.tool].short, j.folder].filter(Boolean).join(' · '))),
        h('span', { class: `state ${j.status}` }, STATUS[j.status]), h('span', { class: 'muted num', style: { 'font-size': '12px', width: '76px', 'text-align': 'right' }, 'data-since': j.since }, j.since ? ago(j.since) : ''))))
        : h('div', { class: 'empty' }, h('strong', {}, 'Nothing running'), 'Start a task in any of these tools and its status appears here.'));
  },
  tick(el) { for (const x of el.querySelectorAll('[data-since]')) if (+x.dataset.since) x.textContent = ago(+x.dataset.since); },
};

export const mediaPos = () => {
  const m = live.media;
  if (!m) return 0;
  const p = m.position + (m.playing ? Date.now() - m.at : 0);
  return Math.max(0, m.duration ? Math.min(p, m.duration) : p);
};
let seeking = false;
const music = {
  title: 'Now playing', height: 214, small: 184,
  compact() {
    const m = live.media || { title: 'Nothing playing', artist: 'Play something in any app', duration: 0 }, off = !live.media;
    const cmd = (action, position) => invoke('media_cmd', { action, position }).catch((e) => ui.toast({ title: 'The player did not respond', body: String(e) }));
    return h('div', { class: 'mini-music' },
      h('div', { class: 'row', style: { gap: '12px' } }, live.art ? h('img', { class: 'cover', src: live.art, alt: '' }) : h('div', { class: 'cover' }, icon('music')),
        h('div', { style: { 'min-width': 0, flex: 1 } }, h('b', { class: 'clip', style: { display: 'block', 'font-size': '15px' } }, m.title), h('div', { class: 'clip muted' }, m.artist), h('div', { class: 'clip lyric', id: 'lyric' }))),
      h('div', { class: 'row num' }, h('small', { id: 'pos' }, '00:00'),
        h('input', { class: 'seek', type: 'range', min: 0, max: m.duration || 1, 'aria-label': 'Position', disabled: !m.duration, oninput: () => { seeking = true; }, onchange: (e) => { seeking = false; m.position = +e.target.value; m.at = Date.now(); cmd('seek', m.position); } }), h('small', {}, L.clock(m.duration || 0))),
      h('div', { class: 'controls' }, iconBtn('prev', 'Previous', () => cmd('prev'), { disabled: off }), iconBtn(m.playing ? 'pause' : 'play', m.playing ? 'Pause' : 'Play', () => cmd('toggle'), { disabled: off, class: 'ico go' }), iconBtn('next', 'Next', () => cmd('next'), { disabled: off })));
  },
  render() {
    const m = live.media;
    if (!m) return h('div', { class: 'empty' }, h('strong', {}, 'Nothing playing'), 'Play something in Spotify, a browser or any media app.');
    const cmd = (action, position) => invoke('media_cmd', { action, position }).catch((e) => ui.toast({ title: 'The player did not respond', body: String(e) }));
    const ly = live.lyrics;
    return h('div', { class: 'cols music' },
      h('div', { style: { display: 'flex', 'flex-direction': 'column', 'justify-content': 'center' } },
        h('div', { class: 'row', style: { gap: '14px' } }, live.art ? h('img', { class: 'cover', src: live.art, alt: '' }) : h('div', { class: 'cover' }, icon('music')),
          h('div', { style: { 'min-width': 0 } }, h('div', { class: 'clip', style: { 'font-size': '17px', 'font-weight': 700 } }, m.title), h('div', { class: 'clip', style: { color: 'rgb(255 255 255 / .72)' } }, m.artist))),
        h('div', { class: 'row num', style: { 'margin-top': '8px', 'font-size': '12px' } }, h('span', { id: 'pos' }),
          h('input', { class: 'seek', type: 'range', min: 0, max: m.duration || 1, 'aria-label': 'Position', disabled: !m.duration, oninput: () => { seeking = true; }, onchange: (e) => { seeking = false; m.position = +e.target.value; m.at = Date.now(); cmd('seek', m.position); } }),
          h('span', {}, m.duration ? L.clock(m.duration) : '')),
        h('div', { class: 'controls' }, iconBtn('prev', 'Previous', () => cmd('prev')), iconBtn(m.playing ? 'pause' : 'play', m.playing ? 'Pause' : 'Play', () => cmd('toggle')), iconBtn('next', 'Next', () => cmd('next')))),
      !S.settings.lyrics ? h('div', { class: 'empty' }, 'Lyrics are turned off in Settings.')
        : ly?.lines?.length ? h('div', { class: 'lyrics' }, h('ol', {}, ly.lines.map((l) => h('li', {}, l.words || '♪'))))
        : ly?.plain ? h('div', { class: 'lyrics plain scroll' }, h('ol', {}, ly.plain.split('\n').map((l) => h('li', {}, l || '\u00a0'))))
        : h('div', { class: 'empty' }, ly?.state === 'loading' ? 'Finding lyrics…' : ly?.state === 'offline' ? 'Lyrics need an internet connection.' : 'No lyrics found for this track.'));
  },
  tick(el) {
    const r = el.querySelector('.seek');
    if (!r) return;
    const p = seeking ? +r.value : mediaPos();
    if (!seeking) r.value = p;
    r.style.setProperty('--v', `${live.media?.duration ? (p / live.media.duration) * 100 : 0}%`);
    el.querySelector('#pos').textContent = L.clock(p);
    const one = el.querySelector('#lyric');
    if (one) one.textContent = (S.settings.lyrics && live.lyrics?.lines?.[L.lineAt(live.lyrics.lines, p + 200)]?.words) || '';
    const ol = el.querySelector('.lyrics:not(.plain) ol');
    if (!ol) return;
    const i = L.lineAt(live.lyrics.lines, p + 200);
    if (+ol.dataset.i === i) return;
    // A redraw starts on the current line; only moving between lines is animated.
    const first = ol.dataset.i === undefined;
    ol.classList.toggle('snap', first);
    ol.dataset.i = i;
    [...ol.children].forEach((li, n) => li.classList.toggle('on', n === i));
    const li = ol.children[Math.max(0, i)];
    ol.style.transform = `translateY(${ol.parentElement.clientHeight / 2 - li.offsetTop - li.offsetHeight / 2}px)`;
    if (first) { void ol.offsetHeight; ol.classList.remove('snap'); }
  },
};

export const PHASE = { work: 'Focus', short: 'Short break', long: 'Long break' };
function roundBars(c) {
  const bars = [];
  for (let i = 1; i <= c.rounds; i++) {
    bars.push(h('div', { class: 'bar', 'data-seg': `work${i}` }, h('i')));
    bars.push(h('div', { class: `bar ${i === c.rounds ? 'long' : 'rest'}`, 'data-seg': `${i === c.rounds ? 'long' : 'short'}${i}` }, h('i')));
  }
  return bars;
}
const focus = {
  title: 'Focus', height: 206,
  compact() {
    const f = S.focus, c = S.settings.focus, full = f.left === c[f.phase] * 60000 && !f.running;
    return h('div', { class: 'mini-focus' },
      h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
        h('div', {}, h('div', { class: 'big num', id: 'left' }), h('div', { class: 'muted' }, `${PHASE[f.phase]} ${f.round} of ${c.rounds} · `, h('span', { id: 'until' }))),
        h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: focusToggle }, f.running ? 'Pause' : full ? 'Start' : 'Resume'), iconBtn('next', 'Skip', () => { S.focus = L.focusNext(f, c); save(); ui.refresh(); }), iconBtn('reset', 'Reset all rounds', () => { S.focus = L.freshFocus(c); save(); ui.refresh(); }))),
      h('div', { class: 'rounds' }, roundBars(c)));
  },
  render() {
    const f = S.focus, c = S.settings.focus, log = S.focusLog[L.dayKey()] || 0;
    const full = f.left === c[f.phase] * 60000 && !f.running;
    const bars = roundBars(c);
    return h('div', { class: 'cols focus' },
      h('div', {}, h('div', { class: 'muted' }, `${PHASE[f.phase]} · round ${f.round} of ${c.rounds}`), h('div', { class: 'big num', id: 'left' }), h('div', { class: 'muted', id: 'until' })),
      h('div', {}, h('div', { class: 'rounds' }, bars),
        h('div', { class: 'muted', style: { margin: '10px 0 14px' } }, log ? `${L.span(log * 60000)} focused today` : 'No focus time logged today'),
        h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: focusToggle }, f.running ? 'Pause' : full ? 'Start' : 'Resume'),
          h('button', { class: 'btn', onclick: () => { S.focus = L.focusNext(f, c); save(); ui.refresh(); } }, 'Skip'),
          iconBtn('reset', 'Reset all rounds', () => { S.focus = L.freshFocus(c); save(); ui.refresh(); }))));
  },
  tick(el) {
    const f = S.focus, c = S.settings.focus, left = L.focusLeft(f, Date.now());
    el.querySelector('#left').textContent = L.clock(left);
    el.querySelector('#until').textContent = f.running ? `Ends at ${hhmm(f.endsAt)}` : left === c[f.phase] * 60000 ? 'Ready' : 'Paused';
    let past = true;
    for (const b of el.querySelectorAll('[data-seg]')) {
      const cur = b.dataset.seg === f.phase + f.round;
      if (cur) past = false;
      b.style.setProperty('--v', cur ? `${100 - (left / (c[f.phase] * 60000)) * 100}%` : past ? '100%' : '0%');
    }
  },
};

const bars = () => h('span', { class: 'eq live' }, h('i'), h('i'), h('i'), h('i'));
/** Opens the microphone. `onReady` runs once it is safe to speak; the bars then follow the voice. */
const listenOnce = (live, onReady, onClosed) => invoke('voice_listen', { words: S.settings.ai.words.slice(0, 400), onHeard: channel((x) => {
  if (!live()) return;
  if (x === 'ready') onReady();
  else if (x === 'closed') onClosed();
  else for (const b of document.querySelectorAll('.eq.live i')) b.style.transform = `scaleY(${Math.min(1, 0.18 + x.level * (0.6 + Math.random() * 0.5))})`;
}) });
export async function getVoice() {
  if (ui.voice.progress !== null) return;
  ui.voice.progress = 0;
  dict.note = '';
  ui.refresh();
  try {
    await invoke('voice_download', { onProgress: channel((p) => { ui.voice.progress = p; for (const e of document.querySelectorAll('.vp')) e.textContent = `${Math.round(p * 100)}%`; }) });
    ui.voice.ready = true;
    ui.toast({ icon: 'mic', title: 'Voice is ready', body: 'Press the microphone and speak', page: 'tasks' });
  } catch (e) { ui.toast({ icon: 'mic', title: "Voice didn't download", body: String(e), page: 'settings', long: true }); }
  ui.voice.progress = null;
  ui.refresh();
}
const NO_MODEL = 'Voice needs a one-time 190 MB download.';

/* Speak tasks on the Tasks page: listen, let the chosen AI split them up, show what was added. */
const dict = { state: '', heard: '', ready: false, note: '', result: null, run: 0 };
const NOTHING = "I didn't hear anything. Press the microphone and speak once it says Speak now.";
/** Turns spoken words into tasks. If no AI can help, the words themselves become the task. */
export async function addSpoken(text, day = L.dayKey()) {
  const ai = S.settings.ai, src = ai.source, run = dict.run, reply = { content: '' };
  if (usable(src)) {
    const system = `${systemPrompt(src, false)}\nThe user is dictating to their to-do list, so treat everything they say as tasks to add or finish. Do not ask questions. Write each task short and clean, starting with a capital and without filler words such as um. The words come from speech recognition of an Indian English speaker, so some are probably wrong but sound like what was said: "by milk" is "buy milk", "for pm" is "4 pm". Before writing a task, say the sentence to yourself and restore the everyday to-do it most likely was; never write a task that makes no sense.${ai.words ? ` Names and words they use: ${ai.words}. Something that sounds like one of these is that word.` : ''} A day or time belongs only to the task it was said with; a task with no day of its own gets ${day}.`;
    const messages = [{ role: 'user', content: text }], onText = channel((t) => { reply.content += t; });
    try {
      await (src === 'api' ? invoke('ai_chat', { base: ai.base, model: ai.model, messages: [{ role: 'system', content: system }, ...messages], onText })
        : invoke('plan_chat', { provider: src, model: ai.plan[src], system, messages, onText }));
    } catch (e) { console.warn(e); reply.content = ''; }
    if (run !== dict.run) return null; // cancelled meanwhile
  }
  applyActions(reply);
  if (!reply.changes) {
    reply.content = `[[task|${day}||${text.replace(/[\]\n]/g, ' ').replace(/^((um+|uh+|er+)[ ,]+)+/i, '').replace(/^./, (c) => c.toUpperCase())}]]`;
    applyActions(reply);
  }
  const added = S.tasks.filter((x) => reply.changes.added.includes(x.id)), one = added[0];
  if (added.length === 1 && !reply.changes.finished.length) {
    const when = [one.day !== L.dayKey() && new Date(`${one.day}T12:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }), one.time].filter(Boolean).join(' ');
    reply.changes.note = `Added ${one.text}${when ? `, ${when}` : ''}`;
  }
  return reply;
}
function dictEnd() {
  dict.run++;
  if (dict.state === 'listening' || dict.state === 'hearing') invoke('voice_stop', { keep: false });
  if (dict.state === 'thinking') invoke('ai_stop');
  dict.state = '';
  ui.refresh();
}
async function dictate(day) {
  if (chat.busy || chat.voice) stopAll();
  const run = ++dict.run, live = () => run === dict.run;
  Object.assign(dict, { state: 'listening', heard: '', ready: false, note: '', result: null });
  ui.refresh();
  try {
    const text = (await listenOnce(live, () => { dict.ready = true; ui.refresh(); }, () => { dict.state = 'hearing'; ui.refresh(); })).trim();
    if (!live()) return;
    if (!text) { dictEnd(); return dictNote(NOTHING); }
    Object.assign(dict, { state: 'thinking', heard: text });
    ui.refresh();
    const r = await addSpoken(text, day);
    if (!live() || !r) return;
    dict.state = '';
    if (document.getElementById('notch').dataset.page === 'tasks') {
      dict.result = r;
      setTimeout(() => { if (dict.result === r) { dict.result = null; ui.refresh(); } }, 8000);
    } else ui.toast({ icon: 'tasks', title: r.changes.note, page: 'tasks', action: ['Undo', () => undoActions(r)] });
    ui.refresh();
  } catch (e) {
    if (!live()) return;
    dictEnd();
    dictNote(e === 'no-model' ? NO_MODEL : String(e));
  }
}
function dictNote(text) {
  if (document.getElementById('notch').dataset.page !== 'tasks') return ui.toast({ icon: 'tasks', title: 'Voice stopped', body: text, page: 'tasks', long: true });
  dict.note = text;
  ui.refresh();
}
/** Replaces the add form while speaking, and for a few seconds after. */
function dictBar() {
  if (dict.state === 'listening') return h('div', { class: 'talk listening', role: 'status' }, dict.ready ? bars() : h('span', { class: 'st working', style: { '--c': 'var(--a)' } }), h('span', { class: `clip${dict.ready ? '' : ' muted'}`, }, dict.ready ? 'Speak now' : 'Getting ready…'), iconBtn('x', 'Cancel', dictEnd), dict.ready && h('button', { class: 'btn main', onclick: () => invoke('voice_stop', { keep: true }) }, 'Done'));
  if (dict.state) return h('div', { class: 'talk thinking', role: 'status' }, h('span', { class: 'st working', style: { '--c': 'var(--a)' } }), h('span', { class: 'clip muted' }, dict.state === 'hearing' ? 'Working out the words…' : `Adding “${dict.heard}”`), iconBtn('x', 'Cancel', dictEnd));
  if (ui.voice.progress !== null) return h('div', { class: 'talk', role: 'status' }, h('span', { class: 'st working', style: { '--c': 'var(--a)' } }), h('span', { class: 'clip' }, 'Downloading voice ', h('b', { class: 'vp num' }, `${Math.round(ui.voice.progress * 100)}%`)));
  if (dict.note) return h('div', { class: 'talk note', role: 'alert' }, h('span', {}, dict.note), dict.note === NO_MODEL && h('button', { class: 'btn main', onclick: getVoice }, 'Download'), iconBtn('x', 'Close', () => { dict.note = ''; ui.refresh(); }));
  const r = dict.result;
  if (r?.changes) return h('div', { class: 'talk', role: 'status' }, icon('check'), h('span', { class: 'clip', title: `${r.changes.note}\nHeard: ${dict.heard}` }, r.changes.note), h('button', { class: 'btn', onclick: () => { dict.result = null; undoActions(r); } }, 'Undo'));
  return null;
}
const micBtn = (day) => iconBtn('mic', 'Add by voice', () => dictate(day), { type: 'button' });

let taskDay = L.dayKey(), viewMonth = 0;
const tasks = {
  title: 'Tasks', height: 262, busy: () => !!dict.state,
  compact() {
    const k = L.dayKey(), list = dayTasks(k), done = list.filter((x) => x.done).length;
    const text = h('input', { class: 'field', placeholder: 'Add a task for today', 'aria-label': 'New task', maxLength: 200 });
    return h('div', { class: 'mini-tasks' },
      h('div', { class: 'count' }, h('div', { class: 'big num' }, `${done}/${list.length}`), h('small', { class: 'muted' }, 'done today')),
      h('div', { class: 'list' },
        dictBar() || h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); if (!text.value.trim()) return; S.tasks.push({ id: Date.now(), text: text.value.trim(), day: k }); save(); ui.refresh(); document.querySelector('.mini-tasks .field')?.focus(); } }, text, micBtn(k), h('button', { class: 'ico go', title: 'Add task', 'aria-label': 'Add task' }, icon('plus'))),
        list.length ? h('div', { class: 'scroll' }, list.map((x) => h('div', { class: `task${x.done ? ' done' : ''}` },
          h('input', { type: 'checkbox', id: `t${x.id}`, checked: !!x.done, onchange: (e) => { x.done = e.target.checked; save(); ui.refresh(); } }), h('label', { class: 'clip', htmlFor: `t${x.id}`, title: x.text }, x.text), x.time && h('small', { class: 'muted num' }, x.time))))
          : h('p', { class: 'muted', style: { padding: '8px 4px' } }, 'Nothing planned today.')));
  },
  render() {
    const t = L.dayKey(), list = dayTasks(taskDay), d = new Date(`${taskDay}T12:00`);
    const base = new Date(new Date().getFullYear(), new Date().getMonth() + viewMonth, 1);
    const pick = (k) => { taskDay = k; ui.refresh(); };
    const text = h('input', { class: 'field', placeholder: `Add a task for ${taskDay === t ? 'today' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}`, 'aria-label': 'New task', maxLength: 200 });
    const time = h('input', { class: 'field', type: 'time', 'aria-label': 'Reminder time (optional)', title: 'Reminder time (optional)' });
    return h('div', { class: 'cols tasks' },
      h('div', { style: { display: 'flex', 'flex-direction': 'column', 'min-height': 0 } },
        dictBar() || h('form', { onsubmit: (e) => { e.preventDefault(); if (!text.value.trim()) return; S.tasks.push({ id: Date.now(), text: text.value.trim(), day: taskDay, time: time.value || undefined }); save(); ui.refresh(); document.querySelector('.tasks form .field').focus(); } }, text, time, micBtn(taskDay), h('button', { class: 'btn' }, 'Add')),
        list.length ? h('div', { class: 'scroll' }, list.map((x) => h('div', { class: `task${x.done ? ' done' : ''}` },
          h('input', { type: 'checkbox', id: `t${x.id}`, checked: !!x.done, onchange: (e) => { x.done = e.target.checked; save(); ui.refresh(); } }),
          h('label', { class: 'clip', htmlFor: `t${x.id}`, title: x.text }, x.text), x.time && h('span', { class: 'muted num' }, x.time),
          iconBtn('x', `Delete ${x.text}`, () => { S.tasks = S.tasks.filter((y) => y !== x); save(); ui.refresh(); }))))
          : h('div', { class: 'empty' }, 'Nothing planned.')),
      h('div', {}, h('div', { class: 'row', style: { 'justify-content': 'space-between', 'margin-bottom': '4px' } }, h('b', {}, base.toLocaleDateString([], { month: 'long', year: 'numeric' })),
        h('div', { class: 'row', style: { gap: 0 } }, iconBtn('left', 'Previous month', () => { viewMonth--; ui.refresh(); }), iconBtn('right', 'Next month', () => { viewMonth++; ui.refresh(); }))),
        h('div', { class: 'week', style: { 'row-gap': 0 } }, DAYS.map((x) => h('span', {}, x)), L.month(base).map((x) => dayBtn(x, t, taskDay, pick, base.getMonth())))));
  },
};

export function addFiles(paths) {
  S.shelf = [...new Set([...S.shelf, ...paths])].slice(-40);
  save();
  shelfItems = null;
  ui.refresh();
}
let shelfItems = null;
const shelf = {
  title: 'Shelf', height: 210,
  enter() { shelfItems = null; },
  compact() { return S.shelf.length ? this.render() : h('div', { class: 'empty drop' }, h('span', { class: 'glyph lg' }, icon('shelf')), h('strong', {}, 'Drop files here')); },
  render() {
    if (!S.shelf.length) return h('div', { class: 'empty drop' }, h('strong', {}, 'Drop files here'), 'Drag them back out into any folder, email or chat.');
    if (!shelfItems) {
      invoke('shelf_info', { paths: S.shelf }).then((r) => { shelfItems = r; ui.refresh(); });
      return h('div');
    }
    const fail = (e) => ui.toast({ title: String(e) });
    return h('div', { style: { height: '100%', display: 'flex', 'flex-direction': 'column', gap: '6px' } },
      h('div', { class: 'shelf' }, [...shelfItems].reverse().map((f) => {
        const ext = f.dir ? 'Folder' : (f.name.includes('.') ? f.name.split('.').pop() : 'file').slice(0, 5).toUpperCase();
        let from = null;
        return h('div', { class: `file${f.exists ? '' : ' gone'}`, title: f.path,
          ondblclick: () => invoke('shelf_open', { path: f.path }).catch(fail),
          onpointerdown: (e) => { from = e.button === 0 && !e.target.closest('button') ? [e.clientX, e.clientY] : null; },
          onpointermove: (e) => { if (from && e.buttons === 1 && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 6) { from = null; invoke('shelf_drag', { paths: [f.path] }).catch(fail); } } },
        h('div', { class: `pic${f.dir ? ' dir' : ''}` }, f.thumb ? h('img', { src: f.thumb, alt: '' }) : ext), h('div', { class: 'clip' }, f.name), h('small', {}, !f.exists ? 'Moved or deleted' : f.dir ? 'Folder' : L.size(f.size)),
        iconBtn('x', `Take ${f.name} off the shelf`, () => { S.shelf = S.shelf.filter((p) => p !== f.path); shelfItems = shelfItems.filter((x) => x !== f); save(); ui.refresh(); }));
      })),
      h('div', { class: 'row muted foot', style: { 'justify-content': 'space-between', 'font-size': '12px' } }, h('span', {}, 'Drag out to use, double-click to open. Files stay where they are.'), h('button', { class: 'btn', style: { padding: '3px 12px' }, onclick: () => { S.shelf = []; shelfItems = null; save(); ui.refresh(); } }, 'Clear shelf')));
  },
};

const water = {
  title: 'Water', height: 208,
  compact() {
    const w = today(), s = S.settings.water, pc = Math.min(100, Math.round((w.ml / s.goal) * 100));
    const due = Math.max(w.last || 0, w.nudged || 0) + s.every * 60000;
    return h('div', { class: 'mini-water' },
      h('div', { style: { flex: 1 } }, h('div', {}, h('span', { class: 'big num' }, (w.ml / 1000).toFixed(2)), h('span', { class: 'muted' }, ` / ${s.goal / 1000} L`)),
        h('div', { class: 'muted', style: { margin: '2px 0 9px' } }, pc >= 100 ? 'Goal reached' : !s.on ? 'Reminders off' : w.last && due > Date.now() ? `Next ${hhmm(due)}` : `Every ${L.span(s.every * 60000)}`),
        h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: () => drink() }, `Drink ${s.glass} ml`), iconBtn('reset', 'Undo a glass', () => drink(-1), { disabled: !w.ml }))),
      h('div', { class: 'gauge num', style: { '--v': pc }, role: 'img', 'aria-label': `${pc}% of the goal` }, h('b', {}, pc), h('small', {}, '%')));
  },
  render() {
    const w = today(), s = S.settings.water, pc = Math.min(100, (w.ml / s.goal) * 100);
    const due = Math.max(w.last || 0, w.nudged || 0) + s.every * 60000;
    return h('div', { class: 'cols water' }, h('div', { class: 'glass', style: { '--v': `${pc}%` } }, h('i')),
      h('div', {}, h('div', { class: 'big num' }, `${(w.ml / 1000).toFixed(2)} L`), h('div', { class: 'muted' }, `of ${s.goal / 1000} L today`),
        h('div', { class: 'muted', style: { 'margin-top': '10px' } }, pc >= 100 ? 'Goal reached. No more reminders today.' : !s.on ? 'Reminders are off.' : w.last && due > Date.now() ? `Next reminder ${hhmm(due)}` : `Reminders every ${L.span(s.every * 60000)}, ${s.from}:00 to ${s.to}:00`)),
      h('div', { class: 'stack', style: { 'grid-auto-rows': 'auto', 'align-content': 'center' } }, h('button', { class: 'btn main', style: { padding: '10px 22px' }, onclick: () => drink() }, `Drink ${s.glass} ml`), h('button', { class: 'btn', disabled: !w.ml, onclick: () => drink(-1) }, 'Undo a glass')));
  },
};

const prayer = {
  title: 'Prayer', height: 212,
  compact() {
    const c = S.settings.city, n = next();
    if (!n) return h('div', { class: 'empty' }, h('strong', {}, 'Where are you?'), h('button', { class: 'btn main', onclick: () => { ui.go('settings'); document.getElementById('city')?.focus(); } }, 'Choose city'));
    const t = prayerTimes(new Date(), c, S.settings.method, S.settings.asr);
    return h('div', { class: 'mini-prayer' },
      h('div', { class: 'row', style: { 'justify-content': 'space-between', 'align-items': 'end' } }, h('div', {}, h('div', { class: 'big' }, n.name), h('span', { class: 'muted', id: 'pin' })), h('div', { style: { 'text-align': 'right' } }, h('b', { class: 'num', style: { 'font-size': '19px' } }, hhmm(n.at)), h('div', { class: 'muted clip' }, c.name))),
      h('div', { class: 'bar' }, h('i')),
      h('div', { class: 'times num' }, PRAYERS.map((k) => h('div', { class: n.name === k ? 'on' : '' }, h('span', {}, k), h('span', {}, isNaN(t[k]) ? '--' : hhmm(t[k]).replace(/ ?[ap]m$/i, ''))))));
  },
  render() {
    const c = S.settings.city;
    if (!c) return h('div', { class: 'empty' }, h('strong', {}, 'Where are you?'), 'Times are worked out on this PC from your city.', h('button', { class: 'btn main', onclick: () => { ui.go('settings'); document.getElementById('city')?.focus(); } }, 'Choose city'));
    const now = new Date(), t = prayerTimes(now, c, S.settings.method, S.settings.asr), n = next();
    const names = ['Fajr', 'Sunrise', ...PRAYERS.slice(1)];
    const a = +t.Fajr - 18e5, b = +t.Isha + 18e5, W = 400;
    const x = (d) => ((d - a) / (b - a)) * W;
    // Sun height: above the line between sunrise and sunset, below it otherwise.
    const y = (d) => 62 - 56 * Math.sin((Math.PI * (d - t.Sunrise)) / (t.Maghrib - t.Sunrise)) * (d < t.Sunrise || d > t.Maghrib ? 0.6 : 1);
    const pts = Array.from({ length: 81 }, (_, i) => a + ((b - a) * i) / 80);
    const line = (p) => p.map((d) => `${x(d).toFixed(1)},${y(d).toFixed(1)}`).join(' ');
    const at = Math.min(b, Math.max(a, +now)), box = h('div');
    // Built from numbers only.
    box.innerHTML = `<svg class="arc" viewBox="0 0 ${W} 88" aria-hidden="true"><path d="M0 62H${W}" stroke="#3a3a40"/><polyline points="${line(pts)}" fill="none" stroke="#4a4a52" stroke-width="2.5"/><polyline points="${line([...pts.filter((d) => d < at), at])}" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round"/>${names.map((k) => `<circle cx="${x(+t[k])}" cy="${y(+t[k])}" r="3.500" fill="${n?.name === k ? 'var(--accent)' : '#d8d8dc'}"/>`).join('')}<circle cx="${x(at)}" cy="${y(at)}" r="11" fill="#ffd9a0" opacity=".28"/><circle cx="${x(at)}" cy="${y(at)}" r="6" fill="#ffe3b8"/></svg>`;
    box.append(h('div', { class: 'times num' }, names.map((k) => h('div', { class: n?.name === k ? 'on' : '' }, h('span', {}, k), h('span', {}, isNaN(t[k]) ? '--' : hhmm(t[k]))))));
    return h('div', { class: 'cols prayer' },
      h('div', {}, h('div', { class: 'muted clip' }, c.name), h('div', { class: 'big' }, n?.name || '--'), h('div', { style: { 'font-size': '15px', margin: '4px 0 12px' } }, n && [h('b', {}, hhmm(n.at)), ' ', h('span', { class: 'muted', id: 'pin' })]), h('div', { class: 'bar' }, h('i'))), box);
  },
  tick(el) {
    const n = next(), pin = el.querySelector('#pin');
    if (!n || !pin) return;
    pin.textContent = `in ${L.span(n.at - Date.now())}`;
    el.querySelector('.bar').style.setProperty('--v', `${((Date.now() - n.prev.at) / (n.at - n.prev.at)) * 100}%`);
  },
};

export const SOURCES = { claude: 'Claude plan', chatgpt: 'ChatGPT plan', google: 'Google plan', api: 'FreeLLMAPI' };
const chat = { msgs: [], busy: false, draft: '', voice: '' };
const usable = (k) => (k === 'api' ? !!S.settings.ai.model : !!ui.plans[k]);
const shown = (m) => L.takeActions(m.content, L.dayKey());

export function systemPrompt(src, spoken) {
  const t = L.dayKey(), ai = S.settings.ai, open = S.tasks.filter((x) => !x.done && x.day >= t).sort((a, b) => a.day.localeCompare(b.day)).slice(0, 40);
  return [`You are the assistant inside a small desktop widget. Answer briefly in plain text without Markdown. It is ${new Date().toDateString()}, ${hhmm(new Date())}; today is ${t}.`,
    spoken && `The user is speaking and your answer is read aloud: use one to three short, natural sentences. Their words come from speech recognition, so read past words that merely sound alike.${ai.words ? ` Names and words they use: ${ai.words}.` : ''}`,
    `Coming days: ${Array.from({ length: 8 }, (_, i) => new Date(Date.now() + i * 864e5)).map((d) => `${d.toLocaleDateString('en', { weekday: 'long' })} ${L.dayKey(d)}`).join(', ')}.`,
    'You can change the user\'s to-do list. A reminder is a task with a time: the app alerts the user then. The app itself carries out what you write, so you need no tool and must never say you are unable to. Do it only when they ask. If they want a plan without details, choose sensible tasks yourself.',
    src === 'chatgpt' ? 'Put new tasks in add_tasks and finished ones in finish_task_ids, and your words in reply.'
      : `After a short confirmation in words, write each change on its own line, exactly like these examples:\n[[task|${t}|16:30|Call the bank]]\n[[task|${t}||Buy milk]]\n[[done|123]]\nThe fields are the date, the time (empty if none was given) and the task text; done takes the id of an open task. The lines are hidden from the user, so don't mention them.`,
    ai.useTasks && (open.length ? `Open tasks (id, date, time, text):\n${open.map((x) => `${x.id}, ${x.day}, ${x.time || '-'}, ${x.text}`).join('\n')}` : 'The to-do list is empty.')].filter(Boolean).join('\n');
}
/** Applies what the assistant wrote and remembers how to undo it. */
function applyActions(reply) {
  const { actions } = shown(reply), added = [], finished = [];
  for (const a of actions) {
    if (a.text) { const x = { id: Date.now() + added.length, ...a }; S.tasks.push(x); added.push(x); }
    else { const x = S.tasks.find((y) => y.id === a.done && !y.done); if (x) { x.done = true; finished.push(x.id); } }
  }
  if (!added.length && !finished.length) return;
  reply.changes = { added: added.map((x) => x.id), finished, note: [added.length && `Added ${added.length} ${added.length === 1 ? 'task' : 'tasks'}`, finished.length && `finished ${finished.length}`].filter(Boolean).join(', ') };
  if (added.length) taskDay = added[0].day;
  save();
}
function undoActions(m) {
  S.tasks = S.tasks.filter((x) => !m.changes.added.includes(x.id));
  for (const x of S.tasks) if (m.changes.finished.includes(x.id)) x.done = false;
  m.changes = null;
  save();
  ui.refresh();
}

async function send(text, spoken) {
  const ai = S.settings.ai, src = ai.source;
  chat.msgs.push({ role: 'user', content: text });
  const reply = { role: 'assistant', content: '' };
  const messages = chat.msgs.filter((m) => !m.error).slice(-12).map(({ role, content }) => ({ role, content }));
  const system = systemPrompt(src, spoken);
  chat.msgs.push(reply);
  chat.busy = true;
  ui.refresh();
  let said = 0;
  const onText = channel((t) => {
    reply.content += t;
    const now = shown(reply).text, el = document.querySelector('.chat .msg:last-child');
    if (el && chat.msgs.at(-1) === reply) { el.textContent = now || 'Thinking…'; el.parentElement.scrollTop = 1e9; }
    const part = spoken && chat.voice && L.sentences(now, said, false);
    if (part) { said = part.to; say(part.say); }
  });
  let ok = true;
  try {
    const model = await (src === 'api' ? invoke('ai_chat', { base: ai.base, model: ai.model, messages: [{ role: 'system', content: system }, ...messages], onText })
      : invoke('plan_chat', { provider: src, model: ai.plan[src], system, messages, onText }));
    reply.model = `${SOURCES[src]}${model ? ` · ${model}` : ''}`;
    if (chat.stopped) reply.content += reply.content ? '' : 'Stopped.';
    else {
      if (!reply.content) reply.content = 'No answer came back. Try again.';
      applyActions(reply);
      const end = spoken && chat.voice && L.sentences(shown(reply).text, said, true);
      if (end) say(end.say);
    }
  } catch (e) {
    ok = false;
    if (!reply.content) chat.msgs.pop();
    chat.msgs.push({ role: 'assistant', content: String(e), error: true });
  }
  chat.stopped = false;
  chat.busy = false;
  ui.refresh();
  return ok;
}

/* Voice: listen, answer aloud, listen again, until silence or a tap. The mic is closed while it speaks. */
const synth = window.speechSynthesis;
let speaking = 0, quiet = null;
function say(text) {
  const u = new SpeechSynthesisUtterance(text), all = synth.getVoices(), { voice, lang } = S.settings.ai;
  u.voice = all.find((v) => v.name === voice) || all.find((v) => v.lang === lang) || null;
  u.rate = 1.05;
  speaking++;
  const done = () => { speaking = Math.max(0, speaking - 1); if (!speaking) quiet?.(); };
  u.onend = done;
  u.onerror = done;
  synth.speak(u);
}
function setVoice(v) { chat.voice = v; ui.refresh(); }
function stopAll() {
  if (chat.busy) { chat.stopped = true; invoke('ai_stop'); }
  if (chat.voice === 'listening' || chat.voice === 'hearing') invoke('voice_stop', { keep: false });
  chat.voice = '';
  synth?.cancel();
  speaking = 0;
  quiet?.();
  ui.refresh();
}
export async function talk() {
  if (chat.voice) return stopAll();
  if (chat.busy || !usable(S.settings.ai.source)) return;
  const run = chat.run = {}, on = () => chat.run === run && chat.voice;
  chat.voice = 'listening';
  let turns = 0;
  while (on()) {
    chat.ready = false;
    setVoice('listening');
    let text;
    try {
      text = await listenOnce(on, () => { chat.ready = true; ui.refresh(); }, () => setVoice('hearing'));
    } catch (e) {
      if (on()) chat.msgs.push({ role: 'assistant', content: e === 'no-model' ? `${NO_MODEL} Get it in Settings, under Voice.` : String(e), error: true });
      break;
    }
    if (!on()) break;
    if (!text.trim()) {
      if (!turns) chat.msgs.push({ role: 'assistant', content: NOTHING, error: true });
      break;
    }
    turns++;
    setVoice('thinking');
    if (!(await send(text.trim(), true)) || !on()) break;
    if (speaking) { setVoice('speaking'); await new Promise((r) => { quiet = r; }); quiet = null; }
  }
  if (chat.run === run) setVoice('');
}

const ask = {
  title: 'Ask', height: 312, small: 236, compact() { return this.render(); }, busy: () => chat.busy || !!chat.voice,
  render() {
    const ai = S.settings.ai, any = Object.keys(SOURCES).some(usable);
    if (!any) return h('div', { class: 'empty' }, h('strong', {}, 'Choose who answers'), 'Use your Claude, ChatGPT or Google plan, or connect FreeLLMAPI.', h('button', { class: 'btn main', onclick: () => ui.go('settings') }, 'Open settings'));
    const box = h('input', { class: 'field', id: 'askbox', placeholder: chat.msgs.length ? 'Ask a follow-up' : 'Ask anything, or plan your day', 'aria-label': 'Your question', value: chat.draft, oninput: (e) => { chat.draft = e.target.value; } });
    const last = chat.msgs.findLast((m) => m.role === 'assistant' && !m.error && m.content);
    const pick = h('select', { class: 'field', 'aria-label': 'Who answers', title: last?.model || 'Who answers', disabled: chat.busy, onchange: (e) => { ai.source = e.target.value; save(); ui.refresh(); } },
      Object.entries(SOURCES).map(([k, n]) => h('option', { value: k, disabled: !usable(k), selected: k === ai.source }, usable(k) ? n : `${n} (not set up)`)));
    const say = { listening: chat.ready ? 'Speak now' : 'Getting ready…', hearing: 'Working out the words…', thinking: 'Thinking…', speaking: 'Speaking…' }[chat.voice];
    return h('div', { class: 'ask' },
      chat.voice ? h('div', { class: `talk ${chat.voice}`, role: 'status' }, chat.voice === 'listening' && chat.ready ? bars() : h('span', { class: `eq${chat.voice === 'speaking' ? ' on' : ''}` }, h('i'), h('i'), h('i'), h('i')), h('b', { class: 'clip' }, say), chat.voice === 'listening' && chat.ready && h('button', { class: 'btn', onclick: () => invoke('voice_stop', { keep: true }) }, 'Done'), h('button', { class: 'btn main', onclick: stopAll }, 'Stop'))
        : h('form', { onsubmit: (e) => { e.preventDefault(); const t = chat.draft.trim(); if (!t || chat.busy) return; chat.draft = ''; send(t); } }, box,
          chat.busy ? h('button', { class: 'btn', type: 'button', onclick: stopAll }, 'Stop') : [h('button', { class: 'ico', type: 'button', title: 'Talk (Alt+Shift+V)', 'aria-label': 'Talk', onclick: talk }, icon('mic')), h('button', { class: 'btn main' }, 'Ask')]),
      h('div', { class: 'chat scroll' }, chat.msgs.length ? chat.msgs.flatMap((m) => [h('div', { class: `msg ${m.role}${m.error ? ' error' : ''}` }, m.role === 'user' || m.error ? m.content : shown(m).text || (m.content ? 'Done.' : 'Thinking…')),
        m.changes && h('div', { class: 'row chip' }, icon('check'), h('span', {}, m.changes.note), h('button', { class: 'btn', onclick: () => ui.go('tasks') }, 'See tasks'), h('button', { class: 'btn', onclick: () => undoActions(m) }, 'Undo'))])
        : h('div', { class: 'empty' }, `Try “Plan my afternoon and add it to my tasks”. Chats are not saved in Topu.`)),
      h('div', { class: 'row muted', style: { 'justify-content': 'space-between', 'font-size': '12px', 'min-height': '27px' } }, pick,
        chat.msgs.length > 0 && !chat.busy && !chat.voice && h('div', { class: 'row' }, last && h('button', { class: 'btn', onclick: (e) => navigator.clipboard.writeText(shown(last).text).then(() => { e.target.textContent = 'Copied'; }) }, 'Copy'), h('button', { class: 'btn', onclick: () => { chat.msgs = []; ui.refresh(); } }, 'New chat'))));
  },
  after(el) { const c = el.querySelector('.chat'); if (c) c.scrollTop = 1e9; el.querySelector('#askbox')?.focus(); },
};

async function connect(key) {
  ui.modelMsg = { text: 'Connecting…' };
  ui.refresh();
  try {
    if (key) { await invoke('ai_key_set', { key }); ui.key = true; }
    ui.models = (await invoke('ai_models', { base: S.settings.ai.base })).filter((m) => !/embed|whisper|tts|speech|image|flux|rerank|guard|video/i.test(m));
    if (!ui.models.includes(S.settings.ai.model)) S.settings.ai.model = ui.models.find(L.isOpenModel) || ui.models[0] || '';
    ui.modelMsg = ui.models.length ? { text: `Connected. ${ui.models.length} models available.`, cls: 'ok' } : { text: 'Connected, but the provider lists no chat models.', cls: 'bad' };
    if (S.settings.ai.model && !usable(S.settings.ai.source)) S.settings.ai.source = 'api';
    save();
  } catch (e) { ui.modelMsg = { text: String(e), cls: 'bad' }; }
  ui.refresh();
}
const settings = {
  title: 'Settings', height: 322,
  render() {
    const s = S.settings;
    const set = (o, k, v) => { o[k] = v; save(); ui.apply(); };
    const opt = (label, ctl, note) => h('label', { class: 'opt' }, h('span', {}, label, note && h('small', {}, note)), ctl);
    const sw = (o, k) => h('input', { type: 'checkbox', class: 'sw', checked: o[k], onchange: (e) => set(o, k, e.target.checked) });
    const num = (o, k, min, max) => h('input', { type: 'number', class: 'field n', min, max, value: o[k], onchange: (e) => { const v = Math.round(Math.min(max, Math.max(min, +e.target.value || min))); e.target.value = v; set(o, k, v); if (o === s.focus && !S.focus.running) { S.focus = L.freshFocus(o); save(); } } });
    const sel = (o, k, list, conv = String) => h('select', { class: 'field', onchange: (e) => set(o, k, conv(e.target.value)) }, list.map(([v, n]) => h('option', { value: v, selected: String(v) === String(o[k]) }, n)));
    const group = (t, ...x) => h('fieldset', {}, h('h2', {}, t), x);
    const approve = h('input', { type: 'checkbox', class: 'sw', checked: ui.approvals, onchange: async (e) => { const on = e.target.checked; try { ui.approvals = await invoke('approvals_set', { on }); set(s, 'approve', on); } catch (x) { e.target.checked = !on; ui.toast({ title: "Couldn't change Claude's settings", body: String(x), long: true }); } } });
    const auto = h('input', { type: 'checkbox', class: 'sw', onchange: async (e) => { try { e.target.checked = await invoke('autostart_set', { on: e.target.checked }); } catch (x) { e.target.checked = !e.target.checked; ui.toast({ title: "Couldn't change startup", body: String(x) }); } } });
    invoke('autostart_get').then((v) => { auto.checked = v; });
    const key = h('input', { class: 'field', type: 'password', autocomplete: 'off', placeholder: ui.key ? 'Saved. Type to replace' : 'freellmapi-…' });
    const model = h('select', { class: 'field', onchange: (e) => set(s.ai, 'model', e.target.value) },
      [['Open-weight models', ui.models.filter(L.isOpenModel)], ['Other', ui.models.filter((m) => !L.isOpenModel(m))]].map(([label, list]) => list.length ? h('optgroup', { label }, list.map((m) => h('option', { value: m, selected: m === s.ai.model }, m))) : null),
      !ui.models.includes(s.ai.model) && h('option', { value: s.ai.model, selected: true }, s.ai.model || 'Connect first'));
    const googleSel = h('select', { class: 'field', onchange: (e) => set(s.ai.plan, 'google', e.target.value) });
    const fillGoogle = () => googleSel.replaceChildren(...['', ...new Set([s.ai.plan.google, ...(ui.google || [])].filter(Boolean))].map((m) => h('option', { value: m, selected: m === s.ai.plan.google }, m || 'Default')));
    fillGoogle();
    if (ui.plans.google && !ui.google) { ui.google = []; invoke('plan_models').then((m) => { ui.google = m; if (googleSel !== document.activeElement) fillGoogle(); }, () => { ui.google = null; }); }
    const cities = h('div', { class: 'cities' });
    const find = async () => {
      if (ui.city.trim().length < 2) return;
      cities.replaceChildren(h('p', { class: 'hint muted' }, 'Searching…'));
      try {
        const r = await invoke('find_city', { name: ui.city.trim() });
        cities.replaceChildren(...(r?.length ? r.map((c) => h('button', { type: 'button', onclick: () => { s.city = { name: c.name, lat: c.latitude, lon: c.longitude }; ui.city = ''; save(); ui.refresh(); } }, [c.name, c.admin1, c.country].filter(Boolean).join(', '))) : [h('p', { class: 'hint bad' }, 'No city by that name.')]));
      } catch (e) { cities.replaceChildren(h('p', { class: 'hint bad' }, String(e))); }
    };
    return h('div', { class: 'set scroll' }, h('div', {},
      group('Assistant',
        opt('Who answers', sel(s.ai, 'source', Object.entries(SOURCES).map(([k, n]) => [k, usable(k) ? n : `${n} (not set up)`])), 'Plans use the tool you are signed in to and count towards its limits'),
        ui.plans.claude && opt('Claude model', sel(s.ai.plan, 'claude', [['haiku', 'Haiku, fastest'], ['sonnet', 'Sonnet'], ['opus', 'Opus, strongest']])),
        ui.plans.google && opt('Google model', googleSel),
        opt('Share open tasks', sw(s.ai, 'useTasks'), 'Lets it plan around what is already there')),
      group('Voice',
        opt('Speech recognition', ui.voice.ready ? h('span', { class: 'muted' }, 'Ready') : ui.voice.progress !== null ? h('b', { class: 'vp num' }, `${Math.round(ui.voice.progress * 100)}%`) : h('button', { class: 'btn main', type: 'button', onclick: getVoice }, 'Download'), ui.voice.ready ? 'English. Runs on this PC; your voice is never sent' : 'One-time 190 MB. Then runs on this PC, offline'),
        opt('Names you use', h('input', { class: 'field', placeholder: 'Dina, Rahul, Impex', value: s.ai.words, maxLength: 400, onchange: (e) => set(s.ai, 'words', e.target.value.trim()) }), 'Helps it spell people, places and products'),
        opt('Reply accent', sel(s.ai, 'lang', [['en-IN', 'English (India)'], ['en-US', 'English (US)']])),
        opt('It speaks', sel(s.ai, 'voice', [['', 'Automatic'], ...(synth?.getVoices() || []).map((v) => [v.name, v.name.replace(/^Microsoft | - .*$/g, '')])]))),
      group('FreeLLMAPI',
        opt('Address', h('input', { class: 'field', value: s.ai.base, spellcheck: false, onchange: (e) => set(s.ai, 'base', e.target.value.trim()) })),
        opt('Key', key, 'Kept in Windows Credential Manager'),
        opt('Model', model),
        h('div', { class: 'row', style: { 'margin-top': '6px' } }, h('button', { class: 'btn main', onclick: () => connect(key.value.trim()) }, 'Connect'), ui.key && h('button', { class: 'btn', onclick: async () => { await invoke('ai_key_set', { key: '' }); ui.key = false; ui.modelMsg = { text: 'Key removed.' }; ui.refresh(); } }, 'Remove key')),
        ui.modelMsg && h('p', { class: `hint ${ui.modelMsg.cls || 'muted'}`, role: 'status' }, ui.modelMsg.text)),
      group('Prayer',
        opt('City', h('input', { class: 'field', id: 'city', placeholder: s.city?.name || 'Search, then Enter', value: ui.city, oninput: (e) => { ui.city = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') find(); } })), cities,
        opt('Method', sel(s, 'method', Object.entries(METHODS).map(([k, m]) => [k, m.name]))),
        opt('Asr', sel(s, 'asr', [[1, 'Standard'], [2, 'Hanafi']], Number)),
        opt('Reminders', sw(s, 'prayer')), opt('Minutes before', num(s, 'prayerLead', 0, 60), '0 alerts only at the time itself')),
      group('Notch', opt('Start with Windows', auto), opt('Minimal notch', sw(s, 'minimal'), 'A thin tab until you point at it'), opt('Open large', sw(s, 'large'), 'Off keeps the panel small'),
        opt('Position', h('input', { type: 'range', class: 'plain', min: -1, max: 1, step: 0.05, value: s.offset, onchange: (e) => set(s, 'offset', +e.target.value) })), opt('Sounds', sw(s, 'sound')), opt('AI tool alerts', sw(s, 'agentAlerts'), 'When one finishes or needs you'), opt('Answer Claude here', approve, 'Allow or deny its requests from the notch. Adds a hook to Claude Code for new sessions'), opt('Lyrics', sw(s, 'lyrics'), 'Sends the track name to lrclib.net')),
      group('Water', opt('Reminders', sw(s.water, 'on')), opt('Daily goal (ml)', num(s.water, 'goal', 250, 8000)), opt('Glass (ml)', num(s.water, 'glass', 50, 1000)), opt('Every (minutes)', num(s.water, 'every', 10, 360)), opt('From hour', num(s.water, 'from', 0, 23)), opt('To hour', num(s.water, 'to', 1, 24))),
      group('Focus timer (minutes)', opt('Focus', num(s.focus, 'work', 1, 180)), opt('Short break', num(s.focus, 'short', 1, 60)), opt('Long break', num(s.focus, 'long', 1, 120)), opt('Rounds', num(s.focus, 'rounds', 1, 8)))));
  },
};

export const pages = { home, agents, music, focus, tasks, shelf, water, prayer, ask, settings };
