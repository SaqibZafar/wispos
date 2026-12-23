import type { TranscriptEntry } from "@/adapters";
import type { LiveRunForIssue } from "@/api/heartbeats";
import type { EngineEvent, EngineRequest, PersonaId, VoiceAssistant, VoiceTurn, WisposDesktopBridge } from "../contract";
import { getCommandPreferences, updateCommandPreferences } from "../preferences";
import { AssistantStore, Observable, type AssistantState } from "./assistant-store";
import { createLevelReader } from "./audio/levels";
import type { Microphone, MicrophoneEvents } from "./audio/microphone";
import type { Speaker, SpeakerEvents } from "./audio/speaker";
import { AgentChat, type AgentReply, type AskOutcome, type ChatGateway } from "./brain/agent-chat";
import { answerLocally, currentCopy, missingSetup, type AssistantApp, type LocalAnswer } from "./brain/local-commands";
import { ENGINE_COPY, MICROPHONE_COPY, PERSONA_COPY, vary, type MicrophoneProblem, type PersonaCopy } from "./copy";
import { NO_ENGINE, type EngineLink, type EngineLinkEvents, type EngineState } from "./engine-link";
import { Hearing } from "./hearing";
import { matchConsent, matchIntent, type LocalIntent } from "./logic/intents";
import { isStopPhrase } from "./logic/listening";
import { replySegments, speakWhileWriting, type RemarkPace } from "./logic/reply-stream";
import { planReply, speechSentences, SpokenLedger } from "./logic/speech-text";
import { matchWakeWord } from "./logic/wake-word";
import { SpeechOutput } from "./speech-output";

/** What the assistant is built on; tests bring their own. */
export interface AssistantParts {
  link: (events: EngineLinkEvents) => Pick<EngineLink, "start" | "stop" | "install" | "send">;
  microphone: (events: MicrophoneEvents) => Pick<Microphone, "open" | "close" | "finish" | "isOpen" | "analyser">;
  speaker: (events: SpeakerEvents) => Pick<Speaker, "prepare" | "play" | "finish" | "stop" | "rest" | "setDucked" | "setVolume" | "analyser">;
  chat: ChatGateway;
}

/** A run whose answer is shown and spoken while it is written. */
export interface FollowedRun {
  companyId: string;
  run: LiveRunForIssue;
}

/** A request that went to the agent. */
interface Ask {
  readonly id: string;
  readonly companyId: string;
  readonly agentId: string;
  readonly agentName: string;
  /** Requests from before the last interruption are still answered on screen, but not aloud. */
  readonly epoch: number;
  readonly ledger: SpokenLedger;
  readonly pace: RemarkPace;
  sent: boolean;
  /** So much time has passed that a word is due. */
  overdue: boolean;
  /** The operator is not kept waiting for it. */
  background: boolean;
  /** The operator was told why nothing is happening yet. */
  excused: boolean;
  replied: boolean;
  /** Its answer was cut short, so the rest of it stays unspoken. */
  silenced: boolean;
  followed: FollowedRun | null;
  /** The turn in which the answer is appearing. */
  turnId: string | null;
  /** The agent's latest words, in Markdown. */
  written: string;
  acknowledgement: ReturnType<typeof setTimeout> | undefined;
  patience: ReturnType<typeof setTimeout> | undefined;
}

const TURNS_KEPT = 50;
/** An answer that takes longer is announced with a word. */
const ACKNOWLEDGE_MS = 1_200;
/** After this the agent simply works in the background; its answer is still spoken when it comes. */
const PATIENCE_MS = 45_000;
const TRANSCRIPT_INTERVAL_MS = 60;
/** Time for a last line, such as the one about the interface it is leaving. */
const FAREWELL_MS = 1_500;

const isQuestion = (text: string) => /\?["'”’)*_]*\s*$/.test(text);

/** One conversation: what is heard or typed, what is answered here, what the agent answers, and how it is said. */
export class Assistant {
  readonly followedRuns = new Observable<readonly FollowedRun[]>([]);
  private readonly store: AssistantStore;
  private readonly link: ReturnType<AssistantParts["link"]>;
  private readonly speech: SpeechOutput;
  private readonly hearing: Hearing;
  private readonly chat: AgentChat;

  private app: AssistantApp | null = null;
  private engine: EngineState = NO_ENGINE;
  private mounted = false;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  private microphoneProblem: string | null = null;
  private engineProblem: string | null = null;
  private stats: VoiceAssistant["stats"] = { sttMs: null, firstAudioMs: null, sttDevice: null, ttsDevice: null };
  private speakReplies = getCommandPreferences().speakReplies;

  private turns: readonly VoiceTurn[] = [];
  private count = 0;
  private readonly asks = new Map<string, Ask>();
  private epoch = 0;
  private localCommands = 0;
  /** What a "yes" would do. */
  private offer: LocalIntent | null = null;
  /** The agent's last message ended with a question. */
  private agentAsked = false;

  /** Requests whose answer is being read aloud. */
  private readonly reading = new Set<Ask>();
  /** Once everything is said, the operator may go on without saying the name. */
  private yields = false;
  /** Answers that came while the operator was speaking. */
  private heldAnswers: Array<() => void> = [];

  private readonly transcripts = new Map<string, readonly TranscriptEntry[]>();
  private transcriptTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(parts: AssistantParts) {
    let speaker!: ReturnType<AssistantParts["speaker"]>;
    let microphone!: ReturnType<AssistantParts["microphone"]>;
    this.link = parts.link({ onState: (state) => this.receiveState(state), onEvent: (event) => this.receiveEvent(event) });
    const send = (request: EngineRequest) => this.link.send(request);

    this.speech = new SpeechOutput(send, {
      onChange: () => this.store.touch(),
      onFinished: () => {
        this.reading.clear();
        this.yieldFloor();
      },
      onCancelled: () => {
        for (const ask of this.reading) ask.silenced = true;
        this.reading.clear();
        this.yields = false;
      },
      onFirstAudio: (firstAudioMs) => {
        this.engineProblem = null;
        this.stats = { ...this.stats, firstAudioMs };
      },
    }, (events) => speaker = parts.speaker(events));

    const getLevels = createLevelReader(() => microphone.analyser, () => speaker.analyser);
    this.hearing = new Hearing({
      send,
      speech: this.speech,
      persona: () => getCommandPreferences().persona,
      busy: () => this.speech.busy || this.waiting,
      micLevel: () => getLevels().mic,
      onChange: () => {
        if (this.hearing.micOn) this.microphoneProblem = null;
        // Not at once: what was just said comes first, and may be "stop".
        if (this.heldAnswers.length) queueMicrotask(() => this.readHeldAnswers());
        this.store.touch();
      },
      onCommand: (text) => this.command(text),
      onStop: () => this.interrupt(),
      onAttention: () => this.attention(),
      onNotHeard: () => this.remark(currentCopy().notHeard),
      onMicrophoneProblem: (problem) => this.reportMicrophone(problem),
      onTranscribed: (sttMs) => {
        this.engineProblem = null;
        this.stats = { ...this.stats, sttMs };
      },
    }, (events) => microphone = parts.microphone(events));

    this.chat = new AgentChat(parts.chat, {
      onSent: (id, chatId) => this.messageSent(id, chatId),
      onRun: (ids, run) => this.followRun(ids, run),
      onReply: (ids, reply) => this.receiveReply(ids, reply),
      onNotStarted: (id) => this.keepWaiting(id, (copy, agent) => copy.notStarted(agent)),
      onSettled: (id, outcome) => this.settle(id, outcome),
    }, () => this.app?.liveEvents ?? false);

    this.store = new AssistantStore(() => this.state(), {
      getLevels,
      install: () => this.link.install(),
      startListening: () => {
        const { availability } = this.engine;
        if (availability === "ready") this.hearing.press();
        else this.notice(ENGINE_COPY[availability]);
      },
      stopListening: () => this.hearing.release(),
      submit: (text) => this.typed(text),
      preview: (persona) => this.preview(persona),
      interrupt: () => this.interrupt(),
    });
  }

  // ------------------------------------------------------------ for the provider

  get view(): Observable<VoiceAssistant> {
    return this.store.view;
  }

  start(bridge: WisposDesktopBridge | null): void {
    clearTimeout(this.leaving);
    this.mounted = true;
    this.link.start(bridge);
    this.hearing.setConnected(this.engine.availability === "ready");
    this.configure();
    this.chat.resume();
  }

  /**
   * Lets go of the microphone at once, and of the engine when the last line has
   * been said. Answers that come meanwhile are shown after the next `start()`.
   */
  stop(): void {
    this.mounted = false;
    this.hearing.setConnected(false);
    if (this.reading.size) this.speech.cancel();
    this.abandon();
    this.chat.pause();
    const leave = () => {
      if (this.speech.busy) this.leaving = setTimeout(leave, FAREWELL_MS);
      else this.link.stop();
    };
    clearTimeout(this.leaving);
    this.leaving = setTimeout(leave, FAREWELL_MS);
  }

  setApp(app: AssistantApp): void {
    const previous = this.app;
    this.app = app;
    if (previous?.accountId && previous.accountId !== app.accountId) {
      // Somebody else uses this window now.
      this.interrupt();
      this.dropAsks();
      this.turns = [];
    }
    if (previous?.microphoneInUse !== app.microphoneInUse) this.configure();
    this.store.touch();
  }

  /** Applies the settings of this device. */
  configure(): void {
    const { interfaceMode, handsFree, microphoneId, volume, speakReplies } = getCommandPreferences();
    this.speech.setVolume(volume);
    if (this.speakReplies && !speakReplies) this.speech.cancel();
    this.speakReplies = speakReplies;
    this.hearing.configure(handsFree && interfaceMode === "command" && !this.app?.microphoneInUse, microphoneId);
  }

  readonly devicesChanged = (): void => this.hearing.retry();

  readonly receiveLiveEvent: AgentChat["receiveLiveEvent"] = (event) => this.chat.receiveLiveEvent(event);

  /** A followed run has written something. */
  readonly receiveTranscript = (runId: string, entries: readonly TranscriptEntry[]): void => {
    this.transcripts.set(runId, entries);
    this.transcriptTimer ??= setTimeout(() => {
      this.transcriptTimer = undefined;
      const latest = [...this.transcripts];
      this.transcripts.clear();
      for (const [id, written] of latest) this.readTranscript(id, written);
    }, TRANSCRIPT_INTERVAL_MS);
  };

  // ------------------------------------------------------------ state on screen

  private state(): AssistantState {
    const { availability, detail, installProgress } = this.engine;
    return {
      availability, installProgress, phase: this.phase(), stats: this.stats, turns: this.turns,
      detail: this.microphoneProblem ?? this.engineProblem ?? detail,
      micOn: this.hearing.micOn, partial: this.hearing.partial, agentName: this.app?.agent?.name ?? null,
    };
  }

  private phase(): VoiceAssistant["phase"] {
    if (this.speech.audible) return "speaking";
    if (this.hearing.listening) return "listening";
    return this.hearing.transcribing || this.speech.busy || this.waiting ? "thinking" : "idle";
  }

  /** Something is being worked on, and the operator is waiting for it. */
  private get waiting(): boolean {
    return this.localCommands > 0 || [...this.asks.values()].some((ask) => this.isAwaited(ask));
  }

  private isCurrent(ask: Ask): boolean {
    return ask.epoch === this.epoch;
  }

  private isAwaited(ask: Ask): boolean {
    return this.isCurrent(ask) && !ask.replied && !ask.background;
  }

  private addTurn(role: VoiceTurn["role"], text: string, live = false): string {
    const id = `t${++this.count}`;
    this.turns = [...this.turns, { id, role, text, at: Date.now(), live }].slice(-TURNS_KEPT);
    this.store.touch();
    return id;
  }

  /** Shows an answer as it comes: first an acknowledgement, then the agent's words. */
  private write(ask: Ask, text: string) {
    if (!ask.turnId) {
      ask.turnId = this.addTurn("assistant", text, true);
      return;
    }
    this.turns = this.turns.map((turn) => turn.id === ask.turnId ? { ...turn, text } : turn);
    this.store.touch();
  }

  /** The turn is complete. It goes to the end, as in any chat, however long it took. */
  private conclude(ask: Ask, text: string) {
    const { turnId } = ask;
    ask.turnId = null;
    const others = this.turns.filter((turn) => turn.id !== turnId);
    this.turns = [...others, { id: turnId ?? `t${++this.count}`, role: "assistant" as const, text, at: Date.now(), live: false }].slice(-TURNS_KEPT);
    this.store.touch();
  }

  /** Another request got the answer to this one, and it is shown once. */
  private withdraw(ask: Ask) {
    if (!ask.turnId) return;
    this.turns = this.turns.filter((turn) => turn.id !== ask.turnId);
    ask.turnId = null;
    this.store.touch();
  }

  // ------------------------------------------------------------ speaking

  /** Returns whether it will be heard. `yields`: the operator may go on afterwards without saying the name. */
  private say(sentences: readonly string[], { yields, ask }: { yields: boolean; ask?: Ask }): boolean {
    const { persona, speakReplies, speechRate } = getCommandPreferences();
    const heard = speakReplies && sentences.length > 0 && !this.hearing.attending && this.speech.say(sentences, persona, speechRate);
    this.yields = yields;
    if (heard && ask) this.reading.add(ask);
    if (!this.speech.busy) this.yieldFloor();
    return heard;
  }

  private yieldFloor() {
    if (this.yields) this.hearing.openConversation(this.offer !== null || this.agentAsked);
    this.yields = false;
  }

  /** A passing word: heard, or shown when it cannot be heard. */
  private remark(line: string) {
    if (!this.say([line], { yields: true })) this.addTurn("assistant", line);
  }

  /** Something nobody asked for. Repeating it would not help. */
  private notice(text: string) {
    if (this.turns[this.turns.length - 1]?.text === text) return;
    this.addTurn("assistant", text);
    this.say(speechSentences(text), { yields: false });
  }

  private preview(persona: PersonaId) {
    this.speech.cancel();
    this.speech.say(speechSentences(PERSONA_COPY[persona].sample), persona, getCommandPreferences().speechRate);
  }

  // ------------------------------------------------------------ the engine

  private receiveState(state: EngineState) {
    const ready = state.availability === "ready";
    if (ready && this.engine.availability !== "ready") {
      this.engineProblem = null;
      // The first word should not have to wait for the audio device.
      this.speech.prepare();
    }
    this.engine = state;
    const { sttDevice, ttsDevice } = state;
    if (sttDevice !== this.stats.sttDevice || ttsDevice !== this.stats.ttsDevice) this.stats = { ...this.stats, sttDevice, ttsDevice };
    this.hearing.setConnected(ready && this.mounted);
    if (!ready) this.speech.abandon();
    this.store.touch();
  }

  private receiveEvent(event: EngineEvent) {
    if (event.type === "audio" || event.type === "speak-done") this.speech.receive(event);
    else if (event.type !== "error") this.hearing.receive(event);
    else {
      this.engineProblem = event.message;
      // Rather no voice than a long silence: the words are on screen.
      if (!this.speech.audible) this.speech.abandon();
      this.store.touch();
    }
  }

  private reportMicrophone(problem: MicrophoneProblem) {
    this.microphoneProblem = MICROPHONE_COPY[problem];
    this.notice(this.microphoneProblem);
  }

  private async setHandsFree(on: boolean): Promise<boolean> {
    updateCommandPreferences({ handsFree: on });
    this.configure();
    if (on && this.app?.microphoneInUse) this.reportMicrophone("busy");
    return on && this.hearing.microphoneOpened();
  }

  // ------------------------------------------------------------ the conversation

  private typed(raw: string) {
    const text = raw.trim();
    if (!text) return;
    const address = matchWakeWord(text, getCommandPreferences().persona);
    if (address && !address.command) return this.attention();
    const meaning = address?.command ?? text;
    if (isStopPhrase(meaning)) return this.interrupt();
    // Only a name in front is how the assistant is addressed: "Rename the agent Jarvis" keeps it.
    this.command(text.toLowerCase().endsWith(meaning.toLowerCase()) ? meaning : text, meaning);
  }

  private attention() {
    this.speech.cancel();
    this.remark(vary(currentCopy().attention));
  }

  /** `meaning` is the text without the persona's name. */
  private command(text: string, meaning = text) {
    this.speech.cancel();
    this.hearing.closeConversation();
    this.addTurn("operator", text);
    const { offer, agentAsked } = this;
    this.offer = null;
    this.agentAsked = false;
    if (offer) {
      const agreed = matchConsent(meaning);
      if (agreed) return void this.run(offer);
      if (agreed === false) return this.answer({ text: currentCopy().declined, closes: true });
    }
    const intent = matchIntent(meaning, { answering: agentAsked });
    if (intent) void this.run(intent);
    else this.ask(text);
  }

  private async run(intent: LocalIntent) {
    const { app, epoch } = this;
    if (!app) return;
    let answer: LocalAnswer | null = null;
    this.localCommands += 1;
    this.store.touch();
    try {
      answer = await answerLocally(intent, app, { availability: this.engine.availability, setHandsFree: (on) => this.setHandsFree(on) });
    } finally {
      this.localCommands -= 1;
      this.store.touch();
    }
    if (!answer) return;
    if (epoch === this.epoch) this.answer(answer);
    else this.addTurn("assistant", answer.text);
  }

  private answer({ text, offer, closes = false, afterwards }: LocalAnswer) {
    this.addTurn("assistant", text);
    this.offer = offer ?? null;
    this.say(speechSentences(text), { yields: !closes });
    afterwards?.();
  }

  private interrupt() {
    this.abandon();
    this.hearing.cancel();
    this.speech.cancel();
  }

  /** Lets go of everything asked so far. Answers that still come are shown, but not spoken. */
  private abandon() {
    this.epoch += 1;
    this.offer = null;
    this.agentAsked = false;
    this.yields = false;
    this.heldAnswers = [];
    if (this.turns.some((turn) => turn.live)) this.turns = this.turns.map((turn) => turn.live ? { ...turn, live: false } : turn);
    this.publishFollowed();
    this.store.touch();
  }

  // ------------------------------------------------------------ the agent

  private ask(text: string) {
    const { app } = this;
    if (!app) return;
    const missing = missingSetup(app);
    if (missing) return this.answer(missing);
    const { company, agent } = app;
    if (!company || !agent) return;
    const ask: Ask = {
      id: `a${++this.count}`, companyId: company.id, agentId: agent.id, agentName: agent.name, epoch: this.epoch,
      ledger: new SpokenLedger(), pace: { spoken: 0, lastAt: 0 },
      sent: false, overdue: false, background: false, excused: false, replied: false, silenced: false,
      followed: null, turnId: null, written: "",
      acknowledgement: setTimeout(() => {
        ask.overdue = true;
        this.acknowledge(ask);
      }, ACKNOWLEDGE_MS),
      patience: undefined,
    };
    this.asks.set(ask.id, ask);
    this.store.touch();
    void this.chat.ask(ask.id, { companyId: ask.companyId, agentId: ask.agentId }, text);
  }

  /** A word that the request is on its way; never before it really is. */
  private acknowledge(ask: Ask) {
    if (!ask.sent || !ask.overdue || ask.turnId || !this.isAwaited(ask)) return;
    const line = vary(currentCopy().acknowledge);
    this.write(ask, line);
    this.say([line], { yields: false });
  }

  private messageSent(id: string, chatId: string) {
    const ask = this.asks.get(id);
    if (!ask) return;
    ask.sent = true;
    this.app?.messageSent(ask, chatId);
    const agent = this.app?.agent;
    if (agent?.id === ask.agentId && agent.paused) this.keepWaiting(id, (copy, name) => copy.paused(name));
    else {
      this.startPatience(ask);
      this.acknowledge(ask);
    }
  }

  private startPatience(ask: Ask) {
    clearTimeout(ask.patience);
    ask.background = false;
    ask.patience = setTimeout(() => {
      ask.background = true;
      this.store.touch();
    }, PATIENCE_MS);
  }

  /** Nothing is happening yet. Says why, and goes on watching for the answer. */
  private keepWaiting(id: string, reason: (copy: PersonaCopy, agent: string) => string) {
    const ask = this.asks.get(id);
    if (!ask || ask.excused) return;
    clearTimeout(ask.acknowledgement);
    clearTimeout(ask.patience);
    ask.background = true;
    ask.excused = true;
    const text = reason(currentCopy(), ask.agentName);
    this.conclude(ask, text);
    if (this.isCurrent(ask)) this.say(speechSentences(text), { yields: true });
  }

  private followRun(ids: readonly string[], run: LiveRunForIssue) {
    for (const id of ids) {
      const ask = this.asks.get(id);
      if (!ask) continue;
      const known = ask.followed?.run;
      if (known?.id !== run.id) this.startPatience(ask);
      if (known?.id !== run.id || known.status !== run.status) ask.followed = { companyId: ask.companyId, run };
    }
    this.publishFollowed();
    this.store.touch();
  }

  private publishFollowed() {
    const runs = new Map<string, FollowedRun>();
    for (const ask of this.asks.values()) {
      const { followed } = ask;
      if (followed && !ask.replied && this.isCurrent(ask) && !runs.has(followed.run.id)) runs.set(followed.run.id, followed);
    }
    const next = [...runs.values()];
    const shown = this.followedRuns.get();
    if (next.length !== shown.length || next.some((item, index) => item.run !== shown[index]?.run)) this.followedRuns.set(next);
  }

  private readTranscript(runId: string, entries: readonly TranscriptEntry[]) {
    const ask = [...this.asks.values()].find((item) => item.followed?.run.id === runId && !item.replied && this.isCurrent(item));
    const segments = ask ? replySegments(entries) : [];
    const newest = segments[segments.length - 1];
    if (!ask || !newest) return;
    if (newest.text !== ask.written) {
      ask.written = newest.text;
      this.write(ask, newest.text);
    }
    // One answer at a time; whatever is left out here is spoken with the complete answer.
    if (ask.silenced || this.hearing.attending || [...this.reading].some((other) => other !== ask)) return;
    const sentences = speakWhileWriting(segments, ask.ledger, ask.pace, Date.now());
    if (sentences.length && this.say(sentences, { yields: false, ask })) for (const sentence of sentences) ask.ledger.add(sentence);
  }

  private receiveReply(ids: readonly string[], { body }: AgentReply) {
    const asks = ids.flatMap((id) => this.asks.get(id) ?? []);
    const lead = asks.find((ask) => this.isCurrent(ask) && !ask.silenced) ?? asks[0];
    if (!lead) return;
    for (const ask of asks) {
      ask.replied = true;
      clearTimeout(ask.acknowledgement);
      clearTimeout(ask.patience);
      if (ask !== lead) this.withdraw(ask);
    }
    this.publishFollowed();
    this.deliver(lead, body);
  }

  /** The agent's words are complete: shows all of them, and reads out what was not heard yet. */
  private deliver(ask: Ask, markdown: string) {
    this.conclude(ask, markdown);
    this.offer = null;
    this.agentAsked = isQuestion(markdown);
    const read = () => {
      if (!this.isCurrent(ask) || ask.silenced) return;
      const sentences = speechSentences(markdown);
      const { speak, more } = planReply(sentences, ask.ledger, true);
      const copy = currentCopy();
      this.say([...speak, ...(more ? [copy.restOnScreen] : sentences.length ? [] : [copy.onScreen])], { yields: true, ask });
      for (const sentence of speak) ask.ledger.add(sentence);
    };
    if (this.hearing.attending) this.heldAnswers.push(read);
    else read();
  }

  private readHeldAnswers() {
    if (this.hearing.attending) return;
    const answers = this.heldAnswers;
    this.heldAnswers = [];
    for (const read of answers) read();
  }

  private settle(id: string, outcome: AskOutcome) {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.release(ask);
    this.publishFollowed();
    this.store.touch();
    if (outcome.kind === "answered") return this.withdraw(ask);
    // Without a message of its own, the agent's last words are the answer.
    if (outcome.kind === "no-reply" && ask.written) return this.deliver(ask, ask.written);
    if (ask.written && ask.turnId) this.conclude(ask, ask.written);
    const text = this.explain(outcome, ask.agentName);
    this.conclude(ask, text);
    if (this.isCurrent(ask)) this.say(speechSentences(text), { yields: true });
  }

  private explain(outcome: Exclude<AskOutcome, { kind: "answered" }>, agent: string): string {
    const copy = currentCopy();
    switch (outcome.kind) {
      case "unsent": return outcome.certain ? copy.unsent(agent, outcome.reason) : copy.maybeSent(agent);
      case "failed": return copy.failed(agent, outcome.reason);
      case "needs-answer": return copy.needsAnswer(agent);
      case "no-reply": return copy.noReply(agent);
      case "lost": return copy.lostTrack(agent);
    }
  }

  private release(ask: Ask) {
    clearTimeout(ask.acknowledgement);
    clearTimeout(ask.patience);
    this.asks.delete(ask.id);
  }

  private dropAsks() {
    this.chat.clear();
    for (const ask of [...this.asks.values()]) this.release(ask);
    this.publishFollowed();
  }
}
