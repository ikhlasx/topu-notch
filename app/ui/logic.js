// Pure rules, kept away from the page so they can be tested.

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function parseLrc(text) {
  const out = [];
  for (const raw of (text || '').split('\n')) {
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)) out.push({ t: (m[1] * 60 + +m[2]) * 1000, words });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function lineAt(lines, ms) {
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].t <= ms) i++;
  return i;
}

export function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
}

export function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'under 1 min';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

export const size = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(1)} GB`);

/** Focus timer. phase: work | short | long. round counts from 1. */
export const freshFocus = (c) => ({ phase: 'work', round: 1, running: false, left: c.work * 60000, endsAt: 0 });
export const focusLeft = (f, now) => (f.running ? Math.max(0, f.endsAt - now) : f.left);
export function focusNext(f, c) {
  if (f.phase === 'work') {
    const phase = f.round >= c.rounds ? 'long' : 'short';
    return { ...f, phase, running: false, left: c[phase] * 60000, endsAt: 0 };
  }
  const round = f.phase === 'long' ? 1 : f.round + 1;
  return { phase: 'work', round, running: false, left: c.work * 60000, endsAt: 0 };
}

/** Is a glass of water due? Only inside the day's hours, and only until the goal is met. */
export function waterDue(now, w, s) {
  const h = now.getHours();
  if (!s.on || h < s.from || h >= s.to || w.ml >= s.goal) return false;
  const start = new Date(now).setHours(s.from, 0, 0, 0);
  return now - Math.max(w.last || 0, w.nudged || 0, start) >= s.every * 60000;
}

/** Jobs that changed in a way worth interrupting for. */
export function agentNews(before, after) {
  if (!before) return [];
  const old = new Map(before.map((j) => [j.tool + j.id, j.status]));
  return after.filter((j) => {
    const was = old.get(j.tool + j.id);
    if (was === j.status) return false;
    return j.status === 'waiting' || (was && ['done', 'failed'].includes(j.status) && ['working', 'waiting'].includes(was));
  });
}

/** Families whose weights are published. Matches the model id a provider reports. */
export const isOpenModel = (id) => /llama|qwen|qwq|deepseek|mistral|mixtral|codestral|devstral|ministral|gemma|gpt-oss|glm|kimi|nemotron|phi-|olmo|minimax|hermes|granite|command-r|falcon|yi-/i.test(id);

export function week(today) {
  const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i));
}
export function month(any) {
  const first = new Date(any.getFullYear(), any.getMonth(), 1);
  const start = week(first)[0];
  const last = new Date(any.getFullYear(), any.getMonth() + 1, 0);
  const n = Math.ceil((((last - start) / 86400000) + 1) / 7) * 7;
  return Array.from({ length: n }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

/**
 * The assistant changes the to-do list by writing these, ideally on their own lines:
 *   [[task|2026-12-25|15:30|Call Dina]]   (date and time may be empty)
 *   [[done|1767]]                         (id of an open task)
 * Returns the reply without them, plus what they ask for. Safe on a half-streamed reply.
 */
export function takeActions(raw, today) {
  const actions = [];
  const text = raw.replace(/(^[ \t>*-]*)?\[\[(task|done)\|([^\]\n]*)\]\][ \t]*(\n)?/gim, (_, lead, kind, rest, nl, at) => {
    const p = rest.split('|').map((x) => x.trim());
    if (kind.toLowerCase() === 'done') actions.push({ done: Number(p[0]) });
    else {
      const [day, time, ...t] = p, what = t.join('|').slice(0, 200);
      const real = /^\d{4}-\d\d-\d\d$/.test(day) && !isNaN(new Date(`${day}T12:00`)) && dayKey(new Date(`${day}T12:00`)) === day;
      if (what) actions.push({ text: what, day: real ? day : today, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : undefined });
    }
    return nl && at > 0 && raw[at - 1] !== '\n' ? nl : ''; // keep the break after ordinary words
  }).replace(/(^[ \t>*-]*)?\[(\[((task|done)\|[^\]\n]*\]?|t|ta|tas|task|d|do|don|done)?)?$/im, '');
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), actions: actions.slice(0, 30) };
}

/** Whole sentences ready to be read aloud, and how far into the text they reach. */
export function sentences(text, from, finished) {
  const rest = text.slice(from);
  const m = finished ? [rest] : rest.match(/^[\s\S]*[.!?。؟।](?=\s)/);
  return m?.[0].trim() ? { say: m[0].trim(), to: from + m[0].length } : null;
}

/**
 * Was this request already answered in Claude's own window? Claude doesn't say, but its session status does:
 * it leaves "waiting", or the turn ends. With no status to go by, the card stays.
 */
export function answeredElsewhere(ask, job) {
  if (!job) return false;
  if (job.status === 'waiting') { ask.waited = true; return false; }
  return !!ask.waited || (job.status === 'done' && job.since > ask.at);
}

/** Hidden or direction-changing characters could make a command read differently from what runs. */
export const plain = (s) => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu, (c) => (c === '\r' ? '' : `\u27e8U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}\u27e9`));

/** What a permission request would do, complete: `what` in words, `detail` exactly as given. */
export function describeRequest(tool, input = {}) {
  const i = input && typeof input === 'object' ? input : { value: input };
  const file = (p) => String(p || '').split(/[\\/]/).pop();
  const rest = (...used) => { const o = Object.fromEntries(Object.entries(i).filter(([k]) => !used.includes(k))); return Object.keys(o).length ? `\n\n${JSON.stringify(o, null, 2)}` : ''; };
  const out = (what, detail) => ({ what: plain(what), detail: plain(detail) });
  if ((tool === 'Bash' || tool === 'PowerShell') && typeof i.command === 'string') return out('run a command', i.command + rest('command', 'description'));
  if (tool === 'Write' && i.file_path) return out(`write ${file(i.file_path)}`, `${i.file_path}\n\n${i.content ?? ''}${rest('file_path', 'content')}`);
  if (tool === 'Edit' && i.file_path) return out(`edit ${file(i.file_path)}`, `${i.file_path}\n\n${String(i.old_string ?? '').split('\n').map((l) => `- ${l}`).join('\n')}\n${String(i.new_string ?? '').split('\n').map((l) => `+ ${l}`).join('\n')}${rest('file_path', 'old_string', 'new_string')}`);
  if (tool === 'Read' && i.file_path) return out(`read ${file(i.file_path)}`, i.file_path + rest('file_path'));
  if (tool === 'WebFetch' && i.url) return out('open a web page', i.url + rest('url'));
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return out(mcp ? `use ${mcp[2].replaceAll('_', ' ')}` : `use ${tool}`, `${mcp ? `${tool}\n\n` : ''}${JSON.stringify(i, null, 2)}`);
}
