# WispOS desktop (Windows)

An Electron app that runs WispOS in its own window instead of a browser tab.

It starts the server from a WispOS checkout in the background, the same way
`pnpm dev` does but with the prebuilt UI and no file watching. It then opens
the UI. Closing the window shuts the server and its embedded PostgreSQL down
in order. If a WispOS server is already running on port 3100, the app
connects to that one and leaves it running when you quit.

The installer contains only the app shell and the voice engine. The server, UI
build and database stay in the checkout that the installer was built for
(recorded in `app-root.json`). The speech models are downloaded on first use.

## Prepare the checkout

```powershell
pnpm install
node scripts/agent-preflight.mjs --deps-only
pnpm --filter @paperclipai/ui build
```

Rebuild the UI after pulling changes that touch `ui/`.

## Run or package the app

```powershell
cd desktop
npm install
npm start                       # run without installing
npm test                        # unit tests
npm run voice-check             # hear and speak once, without a microphone
npm run dist                    # build release\WispOS Setup <version>.exe
$env:WISPOS_ROOT = "D:\path\to\checkout"; npm run dist   # build for another checkout
```

Logs are written to `%APPDATA%\WispOS\logs` (`desktop.log`, `server.log`).
Node.js 24.11+ must be installed; the server runs on the system Node, not on
Electron's.

## Agents

Setup uses the Claude Code and Codex sign-ins that are already on this
computer (`~/.claude`, `~/.codex`). Agents run the bundled `claude.exe` and
`codex.exe` on that login; WispOS never copies, stores or refreshes those
tokens. If a tool is not signed in yet, setup signs it in through the browser.

Before the server starts, `src/server-host.mjs` makes sure the instance `.env`
(`~/.paperclip/instances/default/.env`, or wherever `PAPERCLIP_HOME`,
`PAPERCLIP_INSTANCE_ID` or `PAPERCLIP_CONFIG` point) holds
`PAPERCLIP_AGENT_JWT_SECRET` and `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET`. The
first is what gives each agent run its API key; without it every agent call is
refused. Existing values are kept, a value set in the environment wins, and
installs from before 0.4.1 get theirs on the next start. If the file cannot be
written, the server starts with temporary secrets and `server.log` says so.

The app writes a `paperclipai` command to `%APPDATA%\WispOS\bin`
(`paperclipai.cmd` for cmd and PowerShell, `paperclipai` for Git Bash) and puts
that folder first on the server's `PATH`, which agents inherit. It runs the
checkout's own CLI (`cli/src/index.ts`), so agents never download a different
release with `npx`.

## Voice

The command interface can listen and talk. Both happen on this computer: no
sound and no text leaves it for that.

| Model | Does | Size | Licence |
| --- | --- | --- | --- |
| Nemotron 3.5 ASR streaming 0.6B (Q8) | speech to text | 751 MB | OpenMDW-1.1 |
| Silero VAD 6.2 | notices a voice | 1 MB | MIT |
| Smart Turn 3.2 (Q8) | notices the end of a sentence | 11 MB | BSD-2-Clause |
| Kokoro-82M 1.0 with its British lexicon | text to speech | 360 MB | Apache-2.0 |
| graphemes_to_phonemes_en_gb | pronounces unknown words | 3 MB | Apache-2.0 |

`src/voice/models.js` pins the exact files. They go to
`%APPDATA%\WispOS\voice-models`, and the installer never contains them. If
another app, such as Handy, already keeps one of the first three in the Hugging
Face cache, that copy is used where it is and never changed. "Install" and
"Repair" in the app check every file, download what is missing or damaged, and
go on where an interrupted download stopped.

The engine starts when a page of the command interface asks for it, and stops a
minute after the last one is gone. It runs on the graphics card, through Vulkan
for hearing and DirectML for speaking, and takes about 1.1 GB of its memory. When
that fails, it falls back to the processor.

| File in `src/voice` | Part |
| --- | --- |
| `engine.js` | starts, watches and restarts the two processes below; answers `preload.js` |
| `hear.mjs`, `utterances.mjs` | voice detection, end of turn, recognition |
| `speak.mjs`, `kokoro.mjs`, `onnx-split.mjs` | sentences to sound; the voice of each persona is set in `speak.mjs` |
| `text.mjs`, `phonemes.mjs`, `speller.mjs` | numbers, money, dates and acronyms to words, words to British phonemes |
| `install.mjs`, `download.mjs` | the models |

What the page and the engine say to each other is defined in
`ui/src/features/command/contract.ts`. Sound goes from one to the other directly,
past the main process.

`npm run voice-check` lets both personas say a sentence and has it recognised
again, with timings. It fails when something was not understood. It uses the
installed models (add `-- --install` to download them) and never the microphone.
After `npm run dist:dir`, `npm run voice-check -- release/win-unpacked` checks
the packaged engine. Child processes and native libraries cannot be read from
`app.asar`, so a new native package has to be added to `asarUnpack` in
`package.json`.

Only the app's own page may use the microphone. The camera, the location and
everything else the UI does not need are refused; the list is in `src/main.js`.
