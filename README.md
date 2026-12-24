# Topu

A living notch for Windows. It rests at the top centre of the screen, shows what your AI tools are doing, and opens when you point at it.

## Pages

| Page | What it does |
| --- | --- |
| Today | AI tool activity, week, tasks, next prayer, water, focus, battery |
| AI tools | Live status of Claude Code, ChatGPT/Codex and Antigravity; click a tool to open it |
| Now playing | Any Windows media app: cover, controls, seek, synced lyrics |
| Focus timer | Rounds with short and long breaks |
| Tasks | Per-day list with a calendar and optional reminder time |
| Shelf | Drop files in, drag them out. Files stay where they are |
| Water | Glasses, daily goal, reminders inside set hours |
| Prayer | Times worked out on this PC, with a reminder before and at each prayer |
| Ask | Type or talk to Claude, ChatGPT, Google or FreeLLMAPI; it can edit your tasks |

The panel opens small. Move between pages with the side arrows, the dots, the mouse wheel or the arrow keys. The arrows icon at the top right switches to the large view, with the calendar, full lyrics and all tabs, and back; Topu remembers your choice. Settings always opens large.

**Alt+Shift+Space** opens Ask. **Alt+Shift+V** starts talking. **Esc** closes. The tray icon has Start with Windows, Minimal notch, Settings and Exit.

## Who answers in Ask

Pick one under the chat, or in Settings under Assistant.

| Choice | Needs | Notes |
| --- | --- | --- |
| Claude plan | Claude Code, signed in | Fastest here |
| ChatGPT plan | The ChatGPT app, signed in | Reply appears all at once |
| Google plan | Antigravity CLI (`agy`), signed in | Slowest to start; keeps a copy of the chat in its own history |
| FreeLLMAPI | Address and key | Any OpenAI-compatible provider |

For the plans, Topu starts the vendor's own tool in an empty folder with shell access off or sandboxed. It never reads the login. Questions count towards that plan's limits. This is for your own use on your own PC: vendors do not allow an app given to other people to run on their users' plans, so share Topu with FreeLLMAPI only.

## To-dos and voice

Ask for tasks in plain words, such as "remind me to call the supplier tomorrow at 4". Each change shows an Undo button. Your open tasks are sent along with a question so it can plan around them; turn that off with Share open tasks.

On the Tasks page, press the microphone and say your tasks, such as "call Dina tomorrow at 4 and buy milk". The AI you chose under Assistant splits them up and sets dates; without one, your words become a single task.

In Ask, press the microphone, or **Alt+Shift+V** anywhere, to talk. It listens, answers aloud and listens again until you stay silent or press Stop. Speech is recognised on this PC by Whisper (English), after a one-time 190 MB download from huggingface.co. Add the names you use under Settings, Voice, so they are spelled right. Replies are read by the Windows voices. Vendors do not open their own voice modes, or Claude Duet, to other apps.

## Connect FreeLLMAPI

1. Start FreeLLMAPI and copy its unified key (`freellmapi-...`) from the Keys page.
2. In Topu, open Settings and paste the key. The address is already `http://localhost:3001/v1`.
3. Press **Connect**. An open-weight model is chosen for you; change it in the list.

Any OpenAI-compatible provider works. `auto` lets the router choose, and it may choose a closed model.

## How AI tool status works

Topu reads files each tool already keeps on this PC. SQLite files are opened read-only, and nothing read from them is sent anywhere.

| Tool | Source |
| --- | --- |
| Claude Code (terminal, IDE, desktop) | `~/.claude/sessions/*.json` |
| ChatGPT app, Codex | `~/.codex` turn history, active chats and session logs |
| Antigravity | `~/.gemini/antigravity*/conversations/*.db` |

These are internal formats, not public APIs. If an update changes one, that tool stops showing work until `app/src-tauri/src/agents.rs` is adjusted.

Not covered: chats on claude.ai, chatgpt.com in a browser, and the older "ChatGPT Classic" app.

## Answer Claude from the notch

Turn on **Settings, Notch, Answer Claude here**. When Claude Code asks for permission, the notch shows the complete command or change with **Allow once**, **Deny** and **Answer in Claude**. Claude's own question stays open too; answer in either place.

- Works for Claude Code sessions started after you turn it on. Claude in auto mode approves routine steps itself, so few cards appear there.
- Topu never allows anything by itself. If it is closed, hidden or slow, Claude asks in its own window as usual. Your deny rules in Claude still win.
- Questions and plans that need a real answer stay in Claude's window.
- The switch adds one `PermissionRequest` hook to `~/.claude/settings.json` and first saves a copy as `settings.json.before-topu`. Turn the switch off before uninstalling Topu, so the hook is removed too.

## What leaves the PC

- Your questions, and your open tasks unless you turn that off, to the plan or provider you chose.
- Not your voice: it is turned into text on this PC and never saved. The text then goes to the AI you chose.
- Track name, artist, album and length, to lrclib.net. Turn off under Settings, Lyrics.
- The city name you type, to open-meteo.com.

The key is kept in Windows Credential Manager. Everything else is in `%APPDATA%\app.topu.notch\topu.json`.

## Build

Needs Node.js, Rust, the Visual Studio C++ build tools with CMake on the PATH, and libclang (for example `pip install libclang`, with `LIBCLANG_PATH` set to the folder holding `libclang.dll`).

```powershell
cd app
npm install
npm test
npm run build
```

The installer is written to `app/src-tauri/target/release/bundle/nsis/`. It is not code-signed, so SmartScreen may warn the first time.

To work on the look without building, serve `app/ui` with any static server and open it in a browser; it fills in sample data.
