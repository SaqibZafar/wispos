# The commander: Wisp and Ultron

The commander stands above every organization of one installation. The operator
speaks or types to it on the command screen, and it answers, reads the state of
every organization, and acts for them. Wisp and Ultron are two personas of the
same commander: each has its own soul and voice, and they share instructions,
memory, settings and conversation.

The code lives in `server/src/modules/commander/`, the HTTP routes in
`server/src/routes/commander.ts`, the contract in `packages/shared/src/commander.ts`.

## Who can reach it

Only in `local_trusted` mode, and only for the local board operator
(`local_implicit`). `GET /api/commander` answers anyone else with
`unavailable: "not_local"`; every other route gives 403. An agent, a board API
key and the commander's own tools (`actingThrough()` is set) are all "anyone
else". The commander is not created at all in other modes.

It acts with the operator's own authority. Every tool call goes through the
regular API routes in-process, as the operator, so route checks, approval gates,
budgets and activity entries all apply; `actingThrough` lets those entries say
that Wisp or Ultron made the change. See `rules/company-scope-exceptions.mdc`.

## Engines

An engine is a CLI that is already signed in on this computer: Claude Code
(`adapters/claude-engine.ts`) or Codex (`adapters/codex-engine.ts`). The
commander never uses an API key; `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`
are removed from the engine's environment, along with the server's own
variables.

| Level | Claude |
| --- | --- |
| quick | Haiku, low effort |
| balanced | Sonnet, low effort |
| thorough | Opus, medium effort |

Codex picks the model and effort for each level from the models its sign-in
offers; see `LEVELS` in `codex-engine.ts`.

One engine process is the session. `prepare` (sent when the command screen
opens) starts it so the first answer does not wait. The session is renewed when
the engine, level, persona, soul or instructions change, when the memory was
changed by anyone other than the commander, when its context passes about 60k
tokens, or when the process died. It closes after 30 minutes without a question
and when the server stops. A new session's first message carries the last 12
exchanges since the last "start afresh". A process that dies before it produced
anything is replaced once.

Each message to the engine starts with a frame: the time with weekday and zone,
what is on screen, the situation of all organizations (only when it changed,
and skipped when it takes over 1.5 s), the outcomes of earlier confirmations,
and then the operator's words.

## Exchanges

One question is answered at a time; up to 5 wait, then 429. The id comes from
the page, so the same id twice is the same exchange. `GET
/api/commander/exchanges/:id/events` streams NDJSON: the whole exchange, then
each event, then the final exchange, with an `alive` line every 15 s. An
exchange that is over gives that one final line. The headers
`Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no` keep
compression and proxies from holding lines back.

A step that only looks something up has `looksUp`: a tool that changes nothing,
`call_operation` with a `GET`, or the engine's own web search. At the first one
the page says a short word such as "Let me look.", unless the answer has begun
or something else is being said. Without a lookup a request gets such a word
only when nothing of the answer has appeared after 2.5 s. There is one word per
request.

Hands-free, the microphone waits 8 s after a spoken answer, so that the operator
can go on without the name. What it hears then may just as well be talk in the
room, so the page sends it with `named: false`, and the engine is told to answer
`[not for me]` when the words were not for it (`domain/overheard.ts`). Until its
answer shows that they were, or something it opens, stops or puts before the
operator, its text is held back, no waiting confirmation lapses and nothing is
written to the log. A lookup is no such sign, but the engine is told to use no
tool for words that were not for it, so the page says its word at one here, too.
It says none after 2.5 s. Words that were not for it end the exchange as
`overheard`, and the page takes them off the screen again. After a typed
question the microphone waits only when the answer asks something back.

Such words change nothing by themselves. The tools of that exchange read
everything and stop work, but refuse any other change, so the commander asks
first. Only words that begin with a yes to what it just asked may change
something at once.

Stop interrupts the engine and kills the process if the answer has not ended
after 5 s. What a stopped answer still wanted to do is dropped with it. 120 s
without anything from the engine ends the exchange as failed.

## Tools and confirmations

The engine reaches the commander's tools over MCP at `POST /mcp/commander` on
the loopback address. The request must come from this computer (loopback
address, a loopback `Host`, no `Origin`) and carry the open session's secret as
a bearer token; otherwise a bare 404 or 401. The secret reaches the CLI only
through its environment (`WISPOS_COMMANDER_TOKEN`), never a file or command
line. Each call has 45 s; results are compact JSON, cut at 24,000 characters.

A tool that would change something important calls `plan`: the action waits as
a confirmation and nothing happens yet. When the operator agrees, the planned
requests run in order and stop at the first failure, and a report exchange
(`question: null`) tells how it went; if the engine cannot, the server writes
the report. A refusal starts no exchange. Asking something new lets undecided
confirmations lapse, and the next message tells the engine they were not
carried out. The same decision sent twice, with the same id, is carried out
once and gives the same report; deciding a confirmation that no longer waits
otherwise gives 409. When the server stops, it first lets actions that are being
carried out finish, for up to 10 s, and writes their report.

On the page, the two buttons answer every action they stand next to. A spoken or
typed yes or no answers only the actions the last question was about; when that
question was about something else, or nobody knows what it was (after a reload),
the words go to the engine like any others.

`domain/action-policy.ts` says what runs at once. Ordinary work does, as long as
the request only has fields that are known to be ordinary: anything else in the
body makes it wait, so a field added to a route later is never carried out
unasked. The words of a confirmation come from the server and show what is
unusual first; the engine cannot word them.

## Files

Everything is in `<instance root>/commander/`:

| Path | What |
| --- | --- |
| `wisp/SOUL.md`, `ultron/SOUL.md` | Each persona's character and voice |
| `AGENTS.md` | Instructions both personas follow |
| `MEMORY.md` | What the commander keeps between conversations |
| `history/<file>/` | Every version of each file, the newest 200 |
| `settings.json` | Engine and level |
| `conversation/YYYY-MM.jsonl` | The conversation log, one file per month |
| `work/` | The engine's empty working folder; not backed up |

The originals ship in `server/src/onboarding-assets/commander/`. People may edit
the files in any editor: reading notices a change on disk and records it as a
version, and a missing or emptied file is written back from its last version.
Line endings and a byte order mark are not a change. Saving from the app needs
the hash it started from, and gives 409 with the current file when someone
changed it in the meantime; blank content is refused with 422. A file nobody
has changed follows a new original after an upgrade. Every save and restore, and
every line the commander adds to its memory or takes out of it, is logged to
every organization's activity with the file name and size, never the text.

The log has a line when an exchange starts, ends, or has a confirmation
decided; the last line of each exchange wins. An exchange that started and never
ended (the server stopped) reads as interrupted, and a line cut off by a crash is
skipped.

The full backup copies `commander/` without `work/`; restoring is copying it
back into the instance folder.
