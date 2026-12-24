import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../ui/logic.js';

const cfg = { work: 25, short: 5, long: 15, rounds: 4 };

test('lrc: multi-stamp lines, order, lookup', () => {
  const l = L.parseLrc('[ar:X]\n[00:10.50]b\n[00:01.00][00:20.00]a');
  assert.deepEqual(l.map((x) => [x.t, x.words]), [[1000, 'a'], [10500, 'b'], [20000, 'a']]);
  assert.equal(L.lineAt(l, 500), -1);
  assert.equal(L.lineAt(l, 10500), 1);
  assert.deepEqual(L.parseLrc(null), []);
});
test('focus: four rounds then a long break, then round one', () => {
  let f = L.freshFocus(cfg), seen = [];
  for (let i = 0; i < 9; i++) { seen.push(f.phase[0] + f.round); f = L.focusNext(f, cfg); }
  assert.deepEqual(seen, ['w1', 's1', 'w2', 's2', 'w3', 's3', 'w4', 'l4', 'w1']);
  assert.equal(L.focusLeft({ running: true, endsAt: 5000 }, 9000), 0);
});
test('water: hours, goal and spacing', () => {
  const s = { on: true, from: 9, to: 21, every: 60, goal: 2000 };
  const at = (h, m = 0) => new Date(2026, 0, 5, h, m);
  assert.equal(L.waterDue(at(8, 59), { ml: 0 }, s), false);
  assert.equal(L.waterDue(at(9, 30), { ml: 0 }, s), false);
  assert.equal(L.waterDue(at(10), { ml: 0 }, s), true);
  assert.equal(L.waterDue(at(12), { ml: 0, last: +at(11, 30) }, s), false);
  assert.equal(L.waterDue(at(12), { ml: 0, nudged: +at(11, 30) }, s), false);
  assert.equal(L.waterDue(at(12), { ml: 2000 }, s), false);
  assert.equal(L.waterDue(at(21), { ml: 0 }, s), false);
});
test('agents: only real transitions alert', () => {
  const j = (id, status) => ({ tool: 'claude', id, status });
  assert.deepEqual(L.agentNews(null, [j('a', 'waiting')]), []);
  assert.equal(L.agentNews([j('a', 'working')], [j('a', 'done')]).length, 1);
  assert.equal(L.agentNews([j('a', 'done')], [j('a', 'done')]).length, 0);
  assert.equal(L.agentNews([], [j('a', 'done')]).length, 0);
  assert.equal(L.agentNews([], [j('a', 'waiting')]).length, 1);
  assert.equal(L.agentNews([j('a', 'done')], [j('a', 'working')]).length, 0);
});
test('calendar grids', () => {
  assert.equal(L.week(new Date(2026, 11, 27))[0].getDate(), 21); // Sunday belongs to Monday's week
  const m = L.month(new Date(2026, 1, 10));
  assert.equal(m.length, 35);
  assert.equal(m[0].getDate(), 26);
  assert.equal(L.month(new Date(2027, 1, 1)).length, 28);
});
test('formatting and model families', () => {
  assert.equal(L.clock(65000), '01:05');
  assert.equal(L.clock(3661000), '1:01:01');
  assert.equal(L.span(68 * 60000), '1 h 8 min');
  assert.equal(L.span(1000), 'under 1 min');
  assert.ok(L.isOpenModel('meta/llama-3.3-70b') && L.isOpenModel('openai/gpt-oss-120b'));
  assert.ok(!L.isOpenModel('gemini-2.5-flash') && !L.isOpenModel('gpt-4o') && !L.isOpenModel('auto'));
});
test('assistant to-dos: parsed, checked and hidden from the reply', () => {
  const r = L.takeActions('Planned.\n[[task|2026-12-25|15:30|Call Dina]]\n- [[task|||Buy milk | bread]]\n[[task|2026-02-31|25:00|Odd]]\n[[done|42]]\nBye', '2026-12-24');
  assert.equal(r.text, 'Planned.\nBye');
  assert.deepEqual(r.actions, [
    { text: 'Call Dina', day: '2026-12-25', time: '15:30' }, { text: 'Buy milk|bread', day: '2026-12-24', time: undefined },
    { text: 'Odd', day: '2026-12-24', time: undefined }, { done: 42 }]);
  for (const cut of ['OK\n[', 'OK\n[[ta', 'OK\n[[task|2026-12-25|15:30|Call Di']) assert.deepEqual(L.takeActions(cut, 'x'), { text: 'OK', actions: [] });
  const inline = L.takeActions('Added both. [[task|2026-12-25|16:00|Call]] [[task|||Brief]]\nBye', '2026-12-24');
  assert.equal(inline.text.replace(/ +\n/, '\n'), 'Added both.\nBye');
  assert.equal(inline.actions.length, 2);
  assert.equal(L.takeActions('Added. [[task|2026-1', 'x').text, 'Added.');
  assert.equal(L.takeActions('Use a[0] and [[x]] here', 'x').text, 'Use a[0] and [[x]] here');
});
test('speech goes out sentence by sentence', () => {
  assert.deepEqual(L.sentences('One. Two', 0, false), { say: 'One.', to: 4 });
  assert.equal(L.sentences('One. Two', 4, false), null);
  assert.equal(L.sentences('One. Two', 4, true).say, 'Two');
  assert.equal(L.sentences('Costs 3.5', 0, false), null);
});
test('permission requests are shown whole and without tricks', () => {
  const d = L.describeRequest;
  assert.deepEqual(d('Bash', { command: 'rm -rf x', description: 'List files' }), { what: 'run a command', detail: 'rm -rf x' });
  assert.match(d('Bash', { command: 'ls', dangerouslyDisableSandbox: true }).detail, /dangerouslyDisableSandbox/);
  assert.match(d('Bash', { command: 'echo a\u202egnp.exe\u200b\u001b[8m' }).detail, /⟨U\+202E⟩.*⟨U\+200B⟩⟨U\+001B⟩/);
  assert.equal(d('Bash', { command: 'a\r\n\tb' }).detail, 'a\n\tb');
  assert.match(d('Edit', { file_path: 'C:\\x\\a.js', old_string: 'one', new_string: 'two', replace_all: true }).detail, /- one\n\+ two[\s\S]*replace_all/);
  assert.equal(d('Write', { file_path: '/x/b.txt', content: 'hi' }).what, 'write b.txt');
  assert.match(d('mcp__gmail__send_message', { to: 'a@b.c' }).detail, /mcp__gmail__send_message[\s\S]*a@b\.c/);
  assert.ok(d('Odd', null).detail && d('Bash', {}).detail);
});
test('a card closes when the request was answered in Claude', () => {
  const a = { at: 100 }, j = (status, since = 0) => ({ status, since });
  assert.equal(L.answeredElsewhere(a, undefined), false);
  assert.equal(L.answeredElsewhere(a, j('working')), false); // status not caught up yet
  assert.equal(L.answeredElsewhere(a, j('done', 50)), false); // an older turn
  assert.equal(L.answeredElsewhere(a, j('waiting')), false);
  assert.equal(L.answeredElsewhere(a, j('working')), true);
  assert.equal(L.answeredElsewhere({ at: 100 }, j('done', 200)), true);
});
