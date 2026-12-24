// Stand-in for Windows when the page is opened in an ordinary browser, for design work only.
import { dayKey } from './logic.js';
const now = Date.now();
const q = new URLSearchParams(location.search);
document.documentElement.style.background = 'linear-gradient(160deg,#dfe6ee,#b9c7d6)';
if (q.has('still')) document.head.append(Object.assign(document.createElement('style'), { textContent: '*,*::before,*::after{transition:none!important}' }));
const on = {};
export const listen = async (n, f) => { on[n] = f; };
const lrc = Array.from({ length: 60 }, (_, i) => `[${String(Math.floor(i * 4 / 60)).padStart(2, '0')}:${String(i * 4 % 60).padStart(2, '0')}.00]Sample lyric line number ${i + 1}`).join('\n');
const replies = {
  load_state: () => (q.has('fresh') ? null : JSON.stringify({
    settings: { large: q.has('large'), city: { name: 'Mumbai', lat: 19.08, lon: 72.88 }, ai: { model: 'llama-3.3-70b' } },
    water: { day: dayKey(), ml: 1250, last: now },
    focusLog: { [dayKey()]: 75 }, shelf: ['C:\\a\\Report.pdf', 'C:\\a\\Project files', 'C:\\a\\gone.txt'],
    tasks: [{ id: 1, text: 'Design review with the kitchen team', day: dayKey(), time: '11:00' }, { id: 2, text: 'Weekly update', day: dayKey(), done: true }, { id: 3, text: 'Reply to Dina', day: dayKey() }],
  })),
  approvals_on: () => false, approvals_set: ({ on }) => on, approval_answer: ({ id, yes }) => { demo.answered = [id, yes]; },
  battery: () => ({ present: true, percent: 82, charging: true }),
  ai_key_present: () => true, autostart_get: () => false,
  ai_models: () => ['auto', 'gemini-2.5-flash', 'llama-3.3-70b', 'qwen3-32b'],
  find_city: () => [{ name: 'Mumbai', admin1: 'Maharashtra', country: 'India', latitude: 19.07, longitude: 72.88 }],
  lyrics: () => ({ syncedLyrics: lrc }),
  shelf_info: ({ paths }) => paths.map((path) => ({ path, name: path.split('\\').pop(), exists: !path.includes('gone'), dir: !path.includes('.'), size: 880640 })),
  ai_chat: async ({ onText, messages }) => { for (const w of `You asked: ${messages.at(-1).content}. Here is a short sample answer that streams in word by word.`.split(' ')) { await new Promise((r) => setTimeout(r, 30)); onText.onmessage(w + ' '); } return 'llama-3.3-70b'; },
  plan_tools: () => ({ claude: true, chatgpt: true, google: true }), plan_models: () => ['gemini-helium-low'],
  plan_chat: async ({ onText, messages }) => { for (const w of [`About "${messages.at(-1).content}": `, 'I set up two things for you.\n', '[[task|', `${dayKey()}|16:00|Call the supplier]]\n`, '[[task|||Write the brief]]']) { await new Promise((r) => setTimeout(r, 120)); onText.onmessage(w); } return 'sonnet'; },
  voice_ready: () => !q.has('novoice'), voice_download: async ({ onProgress }) => { for (let i = 1; i <= 10; i++) { await new Promise((r) => setTimeout(r, 150)); onProgress.onmessage(i / 10); } },
  voice_listen: async ({ onHeard }) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    if (q.has('novoice')) throw 'no-model';
    await wait(400); onHeard.onmessage('ready');
    for (let i = 0; i < 12; i++) { await wait(100); onHeard.onmessage({ level: Math.random() }); }
    onHeard.onmessage('closed'); await wait(400);
    return q.has('mute') || demo.spoke++ ? '' : 'Plan my afternoon';
  },
  ready: () => setTimeout(() => {
    on.media({ title: 'Paper Sky', artist: 'Lumen Coast', album: 'Demo', app: 'Spotify', playing: true, duration: 256000, position: 60000, at: Date.now() });
    on.agents({ tools: ['claude', 'chatgpt', 'antigravity'].map((id) => ({ id, installed: true, running: id !== 'antigravity' })), jobs: [
      { tool: 'chatgpt', id: 'b', title: 'Refactor the invoice importer', folder: 'elkitch', status: 'waiting', since: now - 40000 },
      { tool: 'claude', id: 'a', title: 'Build the notch app', folder: 'topu', status: 'working', since: now - 260000 },
      { tool: 'antigravity', id: 'c', title: 'Landing page draft', folder: 'site', status: 'done', since: now - 900000 }] });
    if (!q.has('closed')) on.open(q.get('page') || 'home');
  }, 50),
};
export const invoke = async (name, args) => replies[name]?.(args || {});
window.demo = on;
on.spoke = 0;
