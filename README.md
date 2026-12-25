<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="doc/assets/wispos/opening-still.webp" />
    <img src="doc/assets/wispos/opening.webp" width="100%" alt="WispOS. Run companies of AI agents with your voice. Someone asks: “Hey Wisp, what needs me today?” Wisp answers: “One purchase waits for your yes. Everything else is running.” Then the light turns red, and Ultron is told: “Have the newsletter written.” Ultron answers: “It has begun. Mira is writing it now.”" />
  </picture>
</p>

<p align="center">
  <a href="#install-on-windows"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#your-first-minutes"><strong>First minutes</strong></a> &nbsp;·&nbsp;
  <a href="#keys"><strong>Keys</strong></a> &nbsp;·&nbsp;
  <a href="#what-leaves-your-pc"><strong>What leaves your PC</strong></a> &nbsp;·&nbsp;
  <a href="#limits"><strong>Limits</strong></a>
</p>

# WispOS

WispOS is a Windows app for running companies whose staff are AI agents. You talk to one commander, **Wisp** or **Ultron**, who stands above all your companies (the app calls them organizations). It knows what every agent is doing, hands out the work, and leaves the decisions that are yours to you. It hears and speaks on your own PC.

It is built on [Paperclip](https://github.com/paperclipai/paperclip), the open-source app for managing AI agents. Paperclip runs the companies. WispOS adds the command view, the commander, the voice and the Windows app.

<p align="center">
  <img src="doc/assets/wispos/wisp.webp" width="100%" alt="The command view: a ball of light in the middle with six agents around it, three of them glowing gold. At the left the overview, the agents and the active tasks. At the right one approval that waits, and the latest activity. Below, a field to type in and a microphone." />
  <br />
  <sub>The command view. Acme Studio is made up.</sub>
</p>

## What it does

- **Shows everything on one screen.** Your agents circle the light in the middle, and the ones at work glow brighter. Around it you see what is running, what it costs, what just happened and what needs you.
- **Listens and answers.** Hold <kbd>Space</kbd> and speak, or turn on hands-free and say “Hey Wisp” (or “Ultron”, when you have chosen Ultron). You hear the answer and see it on the screen.
- **Hands out the work.** Say what you want done. The commander writes the task, picks the agent and gets it started.
- **Waits for your yes.** The commander creates tasks, comments and routines without asking. Hiring, approving, deleting, spending limits and access wait until you agree.
- **Has every option.** All pages and settings are in one menu, for the mouse, the keyboard and your voice. The classic view with its lists and charts is one key away.

<p align="center">
  <img src="doc/assets/wispos/menu.webp" width="49%" alt="The menu of the command view, with every page and setting in groups." />
  <img src="doc/assets/wispos/classic.webp" width="49%" alt="The classic view: a light page with agents, figures, charts and lists." />
  <br />
  <sub>The menu, and the classic view.</sub>
</p>

## What you can say

| You say | What happens |
| --- | --- |
| “What needs me today?” | You hear which approvals, questions and stuck tasks are waiting, in all your companies. |
| “Have the newsletter written.” | It writes the task, gives it to the right agent, and the agent starts. |
| “Hire a translator.” | It prepares the new agent and asks for your yes. |
| “Stop everything.” | The agents stop, and nothing new starts until you say so. |
| “Open the budgets.” “New task.” “A bit louder.” | Done at once on your PC, without asking the commander. |

You can type all of this as well.

## One commander, two characters

<p align="center">
  <img src="doc/assets/wispos/ultron.webp" width="49%" alt="The command view as Ultron: the same screen in red, with a harder core." />
  <img src="doc/assets/wispos/commander.webp" width="49%" alt="The commander's page: tabs for its soul, instructions, memory, thinking and conversation, with the text of Wisp's soul open to edit." />
  <br />
  <sub>Ultron, and the page where the commander's texts are.</sub>
</p>

Wisp is calm and precise. Ultron is deep and metallic. Both are British, and both are the same commander: they share one memory and one conversation. You choose between them in **Settings → Interface & voice**.

The commander is not one of your agents and is in no org chart. Its character, its instructions and its memory are plain texts that you can read and change on its own page. It cannot be deleted, and the original texts can always be restored.

It thinks with the Claude Code or Codex account that is signed in on your PC, at one of three levels: quick, balanced or thorough.

## Install on Windows

You need:

- **Windows 11** and an Intel or AMD processor. Windows 10 and Windows on Arm have not been tried.
- **[Node.js](https://nodejs.org) 24.11** or newer, and **[Git](https://git-scm.com/downloads/win)**.
- **A Claude or ChatGPT account.** The agents and the commander think with it. If Claude Code or Codex is not signed in on your PC yet, the setup signs it in through your browser.
- **About 6 GB of free space**, and 1.1 GB more for the voice.

A graphics card is not needed. With one, the picture moves more smoothly and the voice answers faster.

Open the Command Prompt in the folder that should hold WispOS, and run:

```bat
npm install -g pnpm@9.15.4
git clone --depth 1 https://github.com/SaqibZafar/wispos.git
cd wispos
pnpm install
node scripts/agent-preflight.mjs --deps-only
pnpm --filter @paperclipai/ui build
cd desktop
npm install
npm run dist
```

This takes ten minutes or more, depending on your connection. Then open `desktop\release\WispOS Setup <version>.exe`. To try WispOS without installing it, run `npm start` instead of the last line.

There is no finished installer to download. Yours is made for the folder you cloned: WispOS runs its server from there, so keep that folder where it is.

In PowerShell the same lines work, if it is allowed to run scripts. If it says that running scripts is disabled, use the Command Prompt.

## Your first minutes

1. Start WispOS. The first start prepares the database, which can take a few minutes.
2. Press **Start setup**. Name your organization, create its first agent and choose the AI account it thinks with.
3. Open **Settings → Interface & voice** and press **Install** next to the speech engine. Choose Wisp or Ultron on the same page.
4. Hold <kbd>Space</kbd>, ask “What needs me today?”, and let go.

## Keys

| Key | What it does |
| --- | --- |
| Hold <kbd>Space</kbd> | Talk. While you are typing, hold <kbd>Ctrl</kbd> <kbd>Space</kbd>. |
| <kbd>Esc</kbd> | Stop the answer |
| <kbd>Ctrl</kbd> <kbd>K</kbd> | Quick search |
| <kbd>[</kbd> | Menu |
| <kbd>C</kbd> | New task |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> | Switch between the command view and the classic view |
| <kbd>F11</kbd> | Full screen |

In **Settings → Interface & voice** you can also let WispOS open in full screen every time, turn on hands-free, and set the volume and the speed of the voice.

## What leaves your PC

| Where | What |
| --- | --- |
| **Stays here** | The sound of your voice, the database with your companies, the commander's texts and conversation, logs and backups |
| **Goes to Anthropic or OpenAI** | What the agents and the commander need for thinking, which includes the words you said to them. It goes through your own account. Agents from other makers send it to theirs. |
| **Goes to the apps you connect** | What your agents do there. Nothing is connected until you do it. |
| **Goes to Paperclip Labs** | Anonymous usage statistics, without prompts, task texts or file paths. They are on by default, as in Paperclip. If you rate an answer and agree to share it, that run goes there too, with its texts. |
| **Comes from the internet** | The speech models, once, from Hugging Face; news about Paperclip; and what the commander looks up on the web |

To switch off the statistics and the news, run this once and start WispOS again:

```bat
setx PAPERCLIP_TELEMETRY_DISABLED 1
setx PAPERCLIP_ANNOUNCEMENTS_ENABLED false
```

## Limits

- The app is for Windows. While it is open, a browser on the same PC can use WispOS too, at http://localhost:9477, but without the voice.
- The voice understands and speaks English only.
- The commander speaks when it is spoken to. When work is done you see it on the screen, but it does not say so by itself.
- WispOS asks for no password. Other computers cannot reach it, but every program on your PC can.

## What comes from Paperclip

Everything about the companies themselves: agents with roles, skills and budgets; tasks, projects, goals and routines; approvals; spending limits that stop the work; a log of every change; connections to other apps. Agents can run on Claude Code, Codex, Cursor, Gemini CLI, Grok Build, Kimi Code, OpenCode, Pi, Hermes or OpenClaw, or on a program of your own.

[Paperclip's documentation](https://docs.paperclip.ing) explains these parts, and it is right for WispOS as well. Some names are still the original ones: the command `paperclipai`, the settings that begin with `PAPERCLIP_`, and the folder `%USERPROFILE%\.paperclip`, where your data is.

## Update

Close WispOS. Then, in the folder you cloned:

```bat
git pull
pnpm install
node scripts/agent-preflight.mjs --deps-only
pnpm --filter @paperclipai/ui build
```

Start WispOS again. If `git pull` listed files in `desktop/`, make a new installer as well, with the last three lines of the [install steps](#install-on-windows), and run it.

## Development

```sh
pnpm dev        # server and interface with live reload, http://localhost:3100
pnpm verify     # the tests that your change can affect
npm test        # in desktop/: the tests of the Windows app
```

The first `pnpm dev` builds a part that is written in Rust, so it also needs [Rust](https://rustup.rs) and Microsoft's C++ build tools. The Windows app does not.

What WispOS adds is mainly in four folders:

- [`ui/src/features/command`](ui/src/features/command): the command view, with the light, the panels, the menu and the page's side of the voice.
- [`server/src/modules/commander`](server/src/modules/commander): the commander, with what it may do at once and what waits for your yes. Its original texts are in [`server/src/onboarding-assets/commander`](server/src/onboarding-assets/commander).
- [`desktop`](desktop): the Windows app and the speech engine.
- [`brand`](brand): the tool that makes every logo and icon from one drawing.

Everything else is Paperclip's code, changed as little as possible, so that its newest changes can be taken over regularly. The guides are [`doc/DEVELOPING.md`](doc/DEVELOPING.md) for the server and interface, [`desktop/README.md`](desktop/README.md) for the Windows app, and [`DESIGN.md`](DESIGN.md) for how things should look.

## Licence

[MIT](LICENSE). Paperclip is made by [Paperclip Labs](https://paperclip.ing).

The speech models have licences of their own: [Nemotron 3.5 ASR](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) (OpenMDW-1.1), [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0), [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), [Smart Turn](https://huggingface.co/pipecat-ai/smart-turn-v3) (BSD-2-Clause) and a [model for the pronunciation of unknown words](https://huggingface.co/PeterReid/graphemes_to_phonemes_en_gb) (Apache-2.0).

WispOS is an independent project. It does not belong to Paperclip Labs, Anthropic, OpenAI, NVIDIA or Marvel.
