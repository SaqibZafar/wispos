import {
  isCommanderExchangeOver, type CommanderConfirmation, type CommanderEngine, type CommanderEngineOption, type CommanderExchange, type CommanderFailure,
  type CommanderState,
} from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import { describeError } from "@/api/errors";
import type { EngineEvent, EngineRequest, PersonaId, VoiceAssistant, VoiceTurn, WisposDesktopBridge } from "../contract";
import { getCommandPreferences, updateCommandPreferences } from "../preferences";
import { AssistantStore, type AssistantState } from "./assistant-store";
import { createLevelReader } from "./audio/levels";
import type { Microphone, MicrophoneEvents } from "./audio/microphone";
import type { Speaker, SpeakerEvents } from "./audio/speaker";
import { CommanderLink, type CommanderApi } from "./brain/commander-link";
import { answerLocally, currentCopy, type AssistantApp, type LocalAnswer } from "./brain/local-commands";
import { ENGINE_COPY, MICROPHONE_COPY, PERSONA_COPY, spokenMoment, vary, type MicrophoneProblem } from "./copy";
import { NO_ENGINE, type EngineLink, type EngineLinkEvents, type EngineState } from "./engine-link";
import { Hearing } from "./hearing";
import { matchConsent, matchIntent, matchNamed, type LocalIntent } from "./logic/intents";
import { meansEverything, stopOrder, type StopOrder } from "./logic/listening";
import { planReply, sayWhileWriting, speechSentences, SpokenLedger } from "./logic/speech-text";
import { matchWakeWord } from "./logic/wake-word";
import { SpeechOutput } from "./speech-output";

/** What the assistant is built on; tests bring their own. */
export interface AssistantParts {
  link: (events: EngineLinkEvents) => Pick<EngineLink, "start" | "stop" | "install" | "send">;
  microphone: (events: MicrophoneEvents) => Pick<Microphone, "open" | "close" | "finish" | "isOpen" | "analyser">;
  speaker: (events: SpeakerEvents) => Pick<Speaker, "prepare" | "play" | "finish" | "stop" | "rest" | "setDucked" | "setVolume" | "analyser">;
  commander: CommanderApi;
}

/** An exchange with the commander, from the question until its answer is over. */
interface Ask {
  /** The exchange's id, made here. */
  readonly id: string;
  /** The operator's words it answers. */
  question: string | undefined;
  /** The turn with these words, which goes again when they were meant for somebody else. */
  asking: string | null;
  /** The words came with the name, by the button or typed; otherwise they may have been meant for somebody else. */
  readonly named: boolean;
  /** Nobody knows yet whether they were meant for the commander. Until then nothing of what was open before lapses. */
  doubtful: boolean;
  /** Answers from before the last interruption, or from before a reload, are shown but not spoken. */
  readonly epoch: number;
  readonly ledger: SpokenLedger;
  exchange: CommanderExchange | null;
  /** The answer so far, in Markdown. */
  written: string;
  /** The turn in which the answer is appearing. */
  turnId: string | null;
  /** Its answer was cut short, so the rest of it stays unspoken. */
  silenced: boolean;
  /** The Stop that is under way for it. */
  stopping: StopJob | null;
  acknowledgement: ReturnType<typeof setTimeout> | undefined;
  /** Ends the attempts to send it. */
  readonly controller: AbortController;
  /** Null when the server has it; else whether it got it, once that is known. A question it never got needs no Stop there. */
  arrival: Promise<boolean> | null;
}

/** One Stop: its exchanges, and the line that says how it went. */
interface StopJob {
  asks: Set<string>;
  turnId: string | null;
  stopped: number;
  /** Why one of them could not be stopped. */
  failure: string | undefined;
  /** The order, when its words may have meant the agents as well. */
  everything: string | null;
  epoch: number;
}

type Confirmations = VoiceAssistant["confirmations"];
const NONE: Confirmations = [];

const TURNS_KEPT = 50;
/** Most answers begin sooner; only a slower one is announced with a word, unless it has to look something up. */
const ACKNOWLEDGE_MS = 2_500;
/** Time for a last line, such as the one about the interface it is leaving. */
const FAREWELL_MS = 1_500;
/** Never spoken: an answer that comes from before a reload was heard then. */
const BEFORE_RELOAD = -1;

const isQuestion = (text: string) => /\?["'”’)*_]*\s*$/.test(text);
const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;
/** The server words its refusals for people; anything else gets the app's own words. */
const reasonOf = (error: unknown) => error instanceof ApiError ? error.message : describeError(error).body;

/** One conversation: what is heard or typed, what is answered here, what the commander answers, and how it is said. */
export class Assistant {
  private readonly store: AssistantStore;
  private readonly link: ReturnType<AssistantParts["link"]>;
  private readonly speech: SpeechOutput;
  private readonly hearing: Hearing;
  private readonly api: CommanderApi;
  private readonly commander: CommanderLink;

  private app: AssistantApp | null = null;
  private engine: EngineState = NO_ENGINE;
  private mounted = false;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  private microphoneProblem: string | null = null;
  private engineProblem: string | null = null;
  private stats: VoiceAssistant["stats"] = { sttMs: null, firstAudioMs: null, sttDevice: null, ttsDevice: null };
  private speakReplies = getCommandPreferences().speakReplies;

  /** Null until the commander's state has been read. */
  private unavailable: boolean | null = null;
  private engines: readonly CommanderEngineOption[] = [];
  /** The persona the commander was last made ready for. */
  private prepared: PersonaId | null = null;
  private reachable = true;

  private turns: readonly VoiceTurn[] = [];
  private count = 0;
  private readonly asks = new Map<string, Ask>();
  private confirmations: Confirmations = NONE;
  /** Decided or dropped here, so that an older line of the stream does not bring them back. */
  private readonly settled = new Set<string>();
  private epoch = 0;
  private localCommands = 0;
  /** What a "yes" would do. */
  private offer: (() => void) | null = null;
  /** The commander's last answer ended with a question. */
  private asked = false;
  /** The operator's last turn was spoken, so they may go on speaking; who types goes on typing. */
  private byVoice = false;
  private calledAt = 0;
  /**
   * The actions the last question put to the operator was about, which a yes or no decides.
   * Empty when it was about something else, or when nobody knows what it was, as after a reload: then the commander hears the words.
   */
  private askedAbout: readonly string[] = [];

  /** Exchanges whose answer is being read aloud. */
  private readonly reading = new Set<Ask>();
  /** All that is being said is the word that a request is on its way. */
  private ackOnly = false;
  private readonly stopJobs = new Set<StopJob>();
  /** Once everything is said, the operator may go on without saying the name. */
  private yields = false;
  private passing: string | null = null;
  /** Answers that came while the operator was speaking. */
  private heldAnswers: Array<() => void> = [];

  constructor(parts: AssistantParts) {
    let speaker!: ReturnType<AssistantParts["speaker"]>;
    let microphone!: ReturnType<AssistantParts["microphone"]>;
    this.link = parts.link({ onState: (state) => this.receiveState(state), onEvent: (event) => this.receiveEvent(event) });
    const send = (request: EngineRequest) => this.link.send(request);

    this.speech = new SpeechOutput(send, {
      onChange: () => this.store.touch(),
      onFinished: () => {
        this.reading.clear();
        this.ackOnly = false;
        this.passing = null;
        this.yieldFloor();
      },
      onCancelled: () => {
        this.ackOnly = false;
        this.passing = null;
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
      expectsAnswer: () => this.offer !== null || this.asked,
      micLevel: () => getLevels().mic,
      onChange: () => {
        if (this.hearing.micOn) this.microphoneProblem = null;
        // Not at once: what was just said comes first, and may be "stop".
        if (this.heldAnswers.length) queueMicrotask(() => this.readHeldAnswers());
        this.store.touch();
      },
      onCommand: (text, named) => {
        this.byVoice = true;
        this.command(text, { named: named || this.isCalled });
      },
      onStop: (heard) => {
        this.byVoice = true;
        this.ordered(heard, "situational");
      },
      onAttention: () => {
        this.byVoice = true;
        this.attention();
      },
      onNotHeard: () => {
        this.byVoice = true;
        this.calledAt = Date.now();
        this.remark(currentCopy().notHeard);
      },
      onMicrophoneProblem: (problem) => this.reportMicrophone(problem),
      onTranscribed: (sttMs) => {
        this.engineProblem = null;
        this.stats = { ...this.stats, sttMs };
      },
    }, (events) => microphone = parts.microphone(events));

    this.api = parts.commander;
    this.commander = new CommanderLink(parts.commander, {
      onExchange: (exchange) => this.receive(exchange),
      onShow: (id, path) => this.show(id, path),
      onLost: (id) => this.lose(id),
      onReachable: (reachable) => this.setReachable(reachable),
    });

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
      decide: (agreed) => this.decided(agreed),
      preview: (persona) => this.preview(persona),
      interrupt: () => void this.applyStop("situational"),
      silence: () => this.silence(),
      stopWork: () => void this.applyStop("work"),
    });
  }

  // ------------------------------------------------------------ for the provider

  get view() {
    return this.store.view;
  }

  start(bridge: WisposDesktopBridge | null): void {
    clearTimeout(this.leaving);
    this.mounted = true;
    this.link.start(bridge);
    this.hearing.setConnected(this.engine.availability === "ready");
    this.commander.start();
    this.configure();
    void this.resume();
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
    this.commander.stop();
    this.prepared = null;
    this.askedAbout = [];
    const leave = () => {
      if (this.speech.busy) this.leaving = setTimeout(leave, FAREWELL_MS);
      else this.link.stop();
    };
    clearTimeout(this.leaving);
    this.leaving = setTimeout(leave, FAREWELL_MS);
  }

  /** The commander belongs to no organization, so changing it changes nothing here; another account changes everything. */
  setApp(app: AssistantApp): void {
    const previous = this.app;
    this.app = app;
    if (previous?.accountId && previous.accountId !== app.accountId) {
      this.silence();
      this.forgetAll();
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
    this.prepare();
  }

  readonly devicesChanged = (): void => this.hearing.retry();

  // ------------------------------------------------------------ state on screen

  private state(): AssistantState {
    const { availability, detail, installProgress } = this.engine;
    return {
      availability, installProgress, phase: this.phase(), stats: this.stats, turns: this.turns,
      detail: this.microphoneProblem ?? this.engineProblem ?? detail,
      attending: this.hearing.attending, micOn: this.hearing.micOn, partial: this.hearing.partial,
      passing: this.passing, calledAt: this.calledAt, activity: this.activity(), confirmations: this.confirmations,
      // An exchange is let go of as soon as it is over.
      working: this.asks.size > 0,
      stopping: this.stopJobs.size > 0,
    };
  }

  /** The step that runs now in the newest exchange that has one. */
  private activity(): string | null {
    for (const ask of [...this.asks.values()].reverse()) {
      const step = ask.exchange?.steps.findLast((item) => item.status === "running");
      if (step) return step.label;
    }
    return null;
  }

  private phase(): VoiceAssistant["phase"] {
    if (this.speech.audible) return "speaking";
    // After words without the name the microphone still waits for an answer, but first they are thought about.
    const doubtful = !this.hearing.attending && [...this.asks.values()].some((ask) => ask.doubtful && this.isAwaited(ask));
    if (this.hearing.listening && !doubtful) return "listening";
    return this.hearing.transcribing || this.speech.busy || this.waiting ? "thinking" : "idle";
  }

  /** Something is being worked on, and the operator is waiting for it. */
  private get waiting(): boolean {
    return this.localCommands > 0 || this.stopJobs.size > 0 || [...this.asks.values()].some((ask) => this.isAwaited(ask));
  }

  private get lastTurn(): VoiceTurn | undefined {
    return this.turns.findLast((turn) => turn.role === "operator");
  }

  /** What the operator said last. */
  private get lastWords(): string | undefined {
    return this.lastTurn?.text;
  }

  /** The operator called it, or was not understood, and has said nothing since. */
  private get isCalled(): boolean {
    return this.calledAt > (this.lastTurn?.at ?? 0);
  }

  private isCurrent(ask: Ask): boolean {
    return ask.epoch === this.epoch;
  }

  private isAwaited(ask: Ask): boolean {
    return this.isCurrent(ask) && !ask.stopping;
  }

  private addTurn(role: VoiceTurn["role"], text: string, live = false, question?: string): string {
    const id = `t${++this.count}`;
    this.turns = [...this.turns, { id, role, text, at: Date.now(), live, question }].slice(-TURNS_KEPT);
    this.store.touch();
    return id;
  }

  /** Shows an answer as it comes: first an acknowledgement, then the commander's words. */
  private write(ask: Ask, text: string) {
    if (!ask.turnId) {
      ask.turnId = this.addTurn("assistant", text, true, ask.question);
      return;
    }
    this.turns = this.turns.map((turn) => turn.id === ask.turnId ? { ...turn, text } : turn);
    this.store.touch();
  }

  /** The turn is complete. It goes to the end, as in any chat, however long it took, unless it stays `inPlace`. */
  private conclude(ask: { turnId: string | null; question?: string }, text: string, inPlace = false) {
    const { turnId, question } = ask;
    ask.turnId = null;
    if (inPlace && turnId) {
      this.turns = this.turns.map((turn) => turn.id === turnId ? { ...turn, text, live: false } : turn);
      this.store.touch();
      return;
    }
    const others = this.turns.filter((turn) => turn.id !== turnId);
    this.turns = [...others, { id: turnId ?? `t${++this.count}`, role: "assistant" as const, text, at: Date.now(), live: false, question }].slice(-TURNS_KEPT);
    this.store.touch();
  }

  /** Takes back a turn that has nothing to show, such as the word that the request was on its way. */
  private withdraw(ask: { turnId: string | null }) {
    if (!ask.turnId) return;
    this.turns = this.turns.filter((turn) => turn.id !== ask.turnId);
    ask.turnId = null;
    this.store.touch();
  }

  // ------------------------------------------------------------ speaking

  /**
   * Returns whether it will be heard. `yields`: the operator may go on afterwards
   * without saying the name. `ack`: this is only the word that a request is on its way.
   */
  private say(sentences: readonly string[], { yields, ask, ack = false }: { yields: boolean; ask?: Ask; ack?: boolean }): boolean {
    const { persona, speakReplies, speechRate } = getCommandPreferences();
    const quiet = !this.speech.busy;
    const heard = speakReplies && sentences.length > 0 && !this.hearing.attending && this.speech.say(sentences, persona, speechRate);
    this.yields = yields;
    if (heard) this.ackOnly = ack && (quiet || this.ackOnly);
    if (heard && ask) this.reading.add(ask);
    if (!this.speech.busy) this.yieldFloor();
    return heard;
  }

  private yieldFloor() {
    if (this.yields && (this.byVoice || this.asked || this.offer)) this.hearing.openConversation();
    this.yields = false;
  }

  /** A passing word: heard, or kept on screen when it cannot be heard. */
  private remark(line: string) {
    if (this.say([line], { yields: true })) this.passing = line;
    else this.addTurn("assistant", line, false, "");
  }

  /** Something nobody asked for. Repeating it would not help. */
  private notice(text: string) {
    if (this.turns[this.turns.length - 1]?.text === text) return;
    this.addTurn("assistant", text, false, "");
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
    this.byVoice = false;
    const address = matchWakeWord(text, getCommandPreferences().persona);
    if (address && !address.command) return this.attention();
    const meaning = address?.command ?? text;
    if (stopOrder(meaning)) return this.ordered(text, "situational");
    // Only a name in front is how the assistant is addressed: "Rename the agent Wisp" keeps it.
    this.command(text.toLowerCase().endsWith(meaning.toLowerCase()) ? meaning : text, { meaning });
  }

  private attention() {
    // An answer that came while it was called is about to be read, and says more than "Yes?".
    if (this.heldAnswers.length) return;
    this.speech.cancel();
    this.calledAt = Date.now();
    this.remark(vary(currentCopy().attention));
  }

  /** What was said or typed is the operator's next turn: whatever it was about before is over. */
  private takeTurn(text: string) {
    this.speech.cancel();
    this.hearing.closeConversation();
    this.addTurn("operator", text);
    const { offer, asked, askedAbout } = this;
    this.offer = null;
    this.asked = false;
    this.askedAbout = [];
    return { offer, asked, askedAbout };
  }

  /** `meaning` is the text without the persona's name. `named`: false for words that may have been meant for somebody else. */
  private command(text: string, { meaning = text, named = true } = {}) {
    const agreed = matchConsent(meaning);
    if (!named && !(agreed !== null && (this.asked || this.offer)) && !matchIntent(meaning, { answering: this.asked })) {
      this.speech.cancel();
      return this.ask(text, { named, asking: this.addTurn("operator", text) });
    }
    const { offer, asked, askedAbout } = this.takeTurn(text);
    // A yes or no answers the last question only. When that was not about the actions, they lapse with what is asked now.
    const about = this.confirmations.filter((confirmation) => askedAbout.includes(confirmation.id));
    if (about.length && agreed !== null) return this.decide(about, agreed);
    if (offer && agreed) return offer();
    if (offer && agreed === false) return this.answer({ text: currentCopy().declined, closes: true });
    const intent = matchIntent(meaning, { answering: asked }) ?? matchNamed(meaning);
    if (intent) void this.run(intent, text);
    else this.ask(text);
  }

  /** `text`: what was said, for the commander when the command turns out to be a request after all. */
  private async run(intent: LocalIntent, text?: string) {
    // By the time there is an answer, something else may have been asked.
    const { app, epoch, lastWords: question } = this;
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
    if (answer.forward) {
      if (text && epoch === this.epoch) this.ask(text);
      return;
    }
    if (epoch === this.epoch) this.answer(answer, question);
    else this.addTurn("assistant", answer.text, false, question);
  }

  private answer({ text, offer, closes = false, afterwards }: LocalAnswer, question = this.lastWords) {
    this.addTurn("assistant", text, false, question);
    this.offer = offer ? () => void this.run(offer) : null;
    this.askedAbout = [];
    this.say(speechSentences(text), { yields: !closes });
    afterwards?.();
  }

  /** Only stops what is being said and heard. What was asked goes on in the background, and its answer is shown. */
  private silence() {
    this.abandon();
    this.hearing.cancel();
    this.speech.cancel();
  }

  /** Stop, said or typed: what it applies to follows from the words. */
  private ordered(heard: string, otherwise: StopOrder) {
    const meaning = (matchWakeWord(heard, getCommandPreferences().persona)?.command ?? heard).trim();
    const order = stopOrder(meaning) ?? otherwise;
    if (order === "work") this.addTurn("operator", heard.trim());
    if (this.applyStop(order, meansEverything(meaning) ? meaning : null)) return;
    if (this.confirmations.length) {
      // It answers the question that waits.
      if (order !== "work") this.addTurn("operator", heard.trim());
      this.decide(this.confirmations, false);
    } else if (order === "work") {
      // Nothing of its own runs, so this is about the agents.
      this.ask(meaning, { question: heard.trim() });
    }
  }

  /** See `StopOrder`. False when there was nothing to stop. */
  private applyStop(order: StopOrder, everything: string | null = null): boolean {
    const reading = this.speech.busy && !this.ackOnly;
    const open = [...this.asks.values()].filter((ask) => !ask.stopping);
    const awaited = open.filter((ask) => this.isAwaited(ask));
    this.silence();
    if (order === "voice" || (order === "situational" && reading)) return true;
    const targets = order === "work" || !awaited.length ? open : awaited;
    if (targets.length) this.halt(targets, everything);
    return targets.length > 0;
  }

  /** Shows "Stopping" until the server has stopped each exchange or found it over. */
  private halt(asks: readonly Ask[], everything: string | null) {
    const job: StopJob = { asks: new Set(asks.map((ask) => ask.id)), turnId: null, stopped: 0, failure: undefined, everything, epoch: this.epoch };
    for (const ask of asks) {
      clearTimeout(ask.acknowledgement);
      ask.stopping = job;
      ask.silenced = true;
      // "Right away" would only contradict the Stop; words the commander wrote stay.
      if (!ask.written) this.withdraw(ask);
    }
    job.turnId = this.addTurn("assistant", currentCopy().stopping, true);
    this.stopJobs.add(job);
    for (const ask of asks) {
      // No further attempt to send it; one under way tells whether the server got it.
      ask.controller.abort();
      if (!ask.arrival) this.stopOnServer(job, ask);
      else void ask.arrival.then((arrived) => arrived ? this.stopOnServer(job, ask) : this.gone(job, ask));
    }
  }

  private stopOnServer(job: StopJob, ask: Ask) {
    this.api.stop(ask.id).then(
      (exchange) => this.settleStop(job, ask, exchange.status === "stopped"),
      (error: unknown) => isGone(error) ? this.gone(job, ask) : this.settleStop(job, ask, false, reasonOf(error)),
    );
  }

  /** Nothing runs for it on the server, now or later. */
  private gone(job: StopJob, ask: Ask) {
    this.commander.forget(ask.id);
    this.release(ask);
    if (ask.written) this.conclude(ask, ask.written, true);
    this.settleStop(job, ask, true);
  }

  private settleStop(job: StopJob, ask: Ask, stopped: boolean, failure?: string) {
    job.asks.delete(ask.id);
    if (stopped) job.stopped += 1;
    if (failure !== undefined) {
      job.failure ??= failure;
      // The operator is told to try again, so the next Stop has to reach it.
      if (ask.stopping === job) ask.stopping = null;
    }
    this.store.touch();
    if (job.asks.size || !this.stopJobs.delete(job)) return;
    const copy = currentCopy();
    let text = job.failure !== undefined ? copy.stopFailed(job.failure) : job.stopped ? copy.stopped : copy.tooLate;
    // Only its own work has stopped. The commander stops the agents, when that is what was meant.
    const { everything } = job;
    const asks = everything !== null && job.failure === undefined && job.epoch === this.epoch;
    if (asks) {
      text += ` ${copy.agentsToo}`;
      this.offer = () => this.ask(everything);
    }
    this.conclude(job, text);
    this.say(speechSentences(text), { yields: asks });
  }

  /** Lets go of everything asked so far. Answers that still come are shown, but not spoken. */
  private abandon() {
    this.epoch += 1;
    this.offer = null;
    this.asked = false;
    this.yields = false;
    this.heldAnswers = [];
    this.store.touch();
  }

  // ------------------------------------------------------------ the commander

  /** Reads what is still open, so that a reloaded page goes on where it was. */
  private async resume() {
    let state: CommanderState;
    try {
      state = await this.commander.state();
    } catch {
      return;
    }
    if (!this.mounted) return;
    this.unavailable = state.unavailable !== null;
    this.engines = state.engines;
    if (this.unavailable) return;
    this.updateConfirmations(state.confirmations);
    for (const id of [...this.asks.keys(), ...state.open]) {
      if (!this.asks.has(id)) this.track(id, BEFORE_RELOAD);
      this.commander.follow(id);
    }
    this.prepare();
  }

  /** The engine starts while nobody has asked yet, so that the first answer does not wait for it. */
  private prepare() {
    const { persona, interfaceMode } = getCommandPreferences();
    if (!this.mounted || this.unavailable !== false || interfaceMode !== "command" || persona === this.prepared) return;
    this.prepared = persona;
    this.api.prepare({ persona }).catch(() => {
      if (this.prepared === persona) this.prepared = null;
    });
  }

  private onScreen() {
    return { persona: getCommandPreferences().persona, companyId: this.app?.company?.id ?? null, path: this.app?.place() ?? null };
  }

  private track(id: string, epoch: number, { question, named = true, asking = null }: Partial<Pick<Ask, "question" | "named" | "asking">> = {}): Ask {
    const ask: Ask = {
      id, epoch, question, named, asking, doubtful: !named,
      ledger: new SpokenLedger(), exchange: null, written: "", turnId: null, silenced: false, stopping: null, acknowledgement: undefined,
      controller: new AbortController(), arrival: null,
    };
    this.asks.set(id, ask);
    this.store.touch();
    return ask;
  }

  /** A word that the request is on its way, only when nothing of the answer has appeared after a while. */
  private acknowledgeLater(ask: Ask) {
    ask.acknowledgement = setTimeout(() => this.acknowledge(ask, currentCopy().acknowledge), ACKNOWLEDGE_MS);
  }

  /** At most one word for each request, and none once its answer has begun. */
  private acknowledge(ask: Ask, words: readonly string[]) {
    if (ask.turnId || !this.isAwaited(ask)) return;
    clearTimeout(ask.acknowledgement);
    const line = vary(words);
    this.write(ask, line);
    this.say([line], { yields: false, ack: true });
  }

  /** `question`: the words as the conversation shows them. */
  private ask(text: string, { question = text, named = true, asking }: { question?: string; named?: boolean; asking?: string } = {}) {
    if (this.unavailable) return this.answer({ text: currentCopy().notLocal, closes: true }, question);
    const ask = this.track(crypto.randomUUID(), this.epoch, { question, named, asking });
    // Talk in the room gets no word, and what waits for the operator does not lapse with it.
    if (named) {
      if (!this.reachable) this.remark(currentCopy().unreachable);
      // The server lets them lapse with a new question.
      this.dropConfirmations();
      this.acknowledgeLater(ask);
    }
    ask.arrival = this.commander.ask({ id: ask.id, text, named, ...this.onScreen() }, ask.controller.signal).then(() => {
      ask.arrival = null;
      return true;
    }, (error: unknown) => {
      this.refused(ask, error);
      return false;
    });
  }

  /** The operator's word on these actions. Agreeing starts the exchange that reports how they went. */
  private decide(list: Confirmations, agreed: boolean) {
    const ids = list.map((confirmation) => confirmation.id);
    this.dropConfirmations(list);
    const ask = agreed ? this.track(crypto.randomUUID(), this.epoch, { question: this.lastWords }) : null;
    if (ask) this.acknowledgeLater(ask);
    else this.answer({ text: currentCopy().refused, closes: true });
    const input = { id: ask?.id ?? crypto.randomUUID(), confirmationIds: ids, agreed, ...this.onScreen() };
    const arrival = this.commander.decide(input, ask?.controller.signal).then(({ exchange }) => {
      // Only a refusal has nothing to report.
      if (exchange && ask && this.asks.has(ask.id)) {
        ask.arrival = null;
        this.receive(exchange);
        this.commander.follow(exchange.id);
      }
      return true;
    }, (error: unknown) => {
      void this.notDecided(ids, ask, error);
      return false;
    });
    if (ask) ask.arrival = arrival;
  }

  /** The buttons decide exactly the actions they stand next to: those on screen. */
  private decided(agreed: boolean) {
    const shown = this.store.view.get().confirmations.map(({ id }) => id);
    const list = this.confirmations.filter(({ id }) => shown.includes(id));
    if (!list.length) return;
    this.byVoice = false;
    this.takeTurn(agreed ? "Yes, do it." : "No.");
    this.decide(list, agreed);
  }

  /**
   * The server did not take the operator's word. Since the actions may have been carried out all the same,
   * only what is known is said, and what still waits comes back.
   */
  private async notDecided(ids: readonly string[], ask: Ask | null, error: unknown) {
    for (const id of ids) this.settled.delete(id);
    // A Stop says how it went.
    const stopped = ask?.stopping != null;
    if (ask && !stopped) {
      this.release(ask);
      this.withdraw(ask);
    }
    // The view closed: what still waits is read again when it opens.
    if (isAbort(error) && !stopped) return;
    let back: Confirmations = NONE;
    try {
      this.updateConfirmations((await this.commander.state()).confirmations);
      back = this.confirmations.filter(({ id }) => ids.includes(id));
    } catch {
      return;
    }
    if (stopped) return;
    const text = currentCopy().notDecided(reasonOf(error), back.length > 0);
    this.addTurn("assistant", text);
    this.offer = null;
    this.asked = back.length > 0;
    this.askedAbout = back.map(({ id }) => id);
    this.say(speechSentences(text), { yields: true });
  }

  private dropConfirmations(list = this.confirmations) {
    for (const { id } of list) this.settled.add(id);
    const next = this.confirmations.filter(({ id }) => !this.settled.has(id));
    this.confirmations = next.length ? next : NONE;
    this.store.touch();
  }

  private updateConfirmations(list: readonly CommanderConfirmation[]) {
    let next = this.confirmations;
    for (const confirmation of list) {
      const known = next.some((item) => item.id === confirmation.id);
      if (confirmation.decision === null && !known && !this.settled.has(confirmation.id)) next = [...next, confirmation];
      else if (confirmation.decision !== null && known) next = next.filter((item) => item.id !== confirmation.id);
    }
    if (next === this.confirmations) return;
    this.confirmations = next.length ? next : NONE;
    this.store.touch();
  }

  /** The question did not reach the commander, or it refused it. */
  private refused(ask: Ask, error: unknown) {
    // A Stop says how it went.
    if (!this.asks.has(ask.id) || ask.stopping) return;
    this.release(ask);
    // The view closed before the question could be sent.
    if (isAbort(error)) return this.withdraw(ask);
    const copy = currentCopy();
    const text = error instanceof ApiError && error.status === 403 ? copy.notLocal : copy.failed(reasonOf(error));
    this.conclude(ask, text);
    if (this.isCurrent(ask)) this.say(speechSentences(text), { yields: ask.named });
  }

  private receive(exchange: CommanderExchange) {
    const ask = this.asks.get(exchange.id);
    if (!ask) return;
    // Heard before the page was reloaded: shown again, as it was.
    if (!ask.exchange && ask.epoch === BEFORE_RELOAD && exchange.question) {
      ask.question = exchange.question;
      ask.asking = this.addTurn("operator", exchange.question);
    }
    ask.exchange = exchange;
    // Looking something up does not say yet who the words were for.
    if (ask.doubtful && (exchange.answer || exchange.confirmations.length || exchange.status === "done" || exchange.status === "failed")) this.meant(ask);
    this.updateConfirmations(exchange.confirmations);
    if (isCommanderExchangeOver(exchange.status)) return this.finish(ask, exchange);
    if (exchange.answer && exchange.answer !== ask.written) {
      ask.written = exchange.answer;
      clearTimeout(ask.acknowledgement);
      this.write(ask, exchange.answer);
      this.speakSoFar(ask);
    }
    // A lookup takes a moment, so a word fills the silence at once. For talk in the room the commander looks nothing up.
    const isLooking = exchange.steps.some((step) => step.looksUp && step.status === "running");
    if (isLooking && !this.speech.busy) this.acknowledge(ask, currentCopy().look);
    this.store.touch();
  }

  /** The words were for the commander, so they are the operator's next turn after all, here as on the server. */
  private meant(ask: Ask) {
    ask.doubtful = false;
    this.dropConfirmations(this.confirmations.filter(({ id }) => !ask.exchange?.confirmations.some((own) => own.id === id)));
    if (!this.isCurrent(ask)) return;
    this.hearing.closeConversation();
    this.offer = null;
    this.asked = false;
    this.askedAbout = [];
  }

  /** The words were meant for somebody else, so nothing of them stays. */
  private takeBack(ask: Ask) {
    this.withdraw(ask);
    this.turns = this.turns.filter(({ id }) => id !== ask.asking);
    this.store.touch();
  }

  /** Speaks each sentence of the answer as soon as it is complete, one answer at a time. */
  private speakSoFar(ask: Ask) {
    if (!this.isAwaited(ask) || ask.silenced || this.hearing.attending || [...this.reading].some((other) => other !== ask)) return;
    const sentences = sayWhileWriting(ask.written, ask.ledger);
    if (sentences.length && this.say(sentences, { yields: false, ask })) for (const sentence of sentences) ask.ledger.add(sentence);
  }

  private finish(ask: Ask, exchange: CommanderExchange) {
    this.release(ask);
    if (exchange.status === "overheard") return this.takeBack(ask);
    this.app?.commanderChanged?.();
    const { answer, failure, status } = exchange;
    // Not read out: a Stop says how it went.
    if (ask.stopping || status === "stopped") return answer ? this.conclude(ask, answer, true) : this.withdraw(ask);
    if (failure) {
      if (answer) this.conclude(ask, answer);
      return this.fail(ask, failure, exchange.question);
    }
    this.deliver(ask, answer, exchange.confirmations.filter((confirmation) => confirmation.decision === null));
  }

  /** The commander's words are complete: shows all of them, and reads out what was not heard yet. */
  private deliver(ask: Ask, markdown: string, waiting: readonly CommanderConfirmation[]) {
    if (markdown) this.conclude(ask, markdown);
    else this.withdraw(ask);
    if (!this.isCurrent(ask)) return;
    this.offer = null;
    this.asked = isQuestion(markdown) || waiting.length > 0;
    // What it said last is what a yes answers; an answer that only tells something leaves that as it was.
    if (this.asked) this.askedAbout = waiting.map(({ id }) => id);
    // The commander asks about its actions itself; when it did not, they are read out.
    const actions = waiting.length && !isQuestion(markdown) ? waiting.map((confirmation) => confirmation.action) : [];
    const read = () => {
      if (!this.isCurrent(ask) || ask.silenced) return;
      const sentences = speechSentences(markdown);
      const { speak, more } = planReply(sentences, ask.ledger, true);
      const copy = currentCopy();
      const pointer = more ? [copy.restOnScreen] : markdown && !sentences.length ? [copy.onScreen] : [];
      this.say([...speak, ...pointer, ...actions], { yields: true, ask });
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

  /** Why there is no answer, in the persona's words, with a way on. */
  private fail(ask: Ask, failure: CommanderFailure, question: string | null) {
    const copy = currentCopy();
    const name = (engine: CommanderEngine) => this.engines.find((option) => option.engine === engine)?.name ?? engine;
    const openOwnPage = () => void this.run({ kind: "open", page: "commander" });
    let text: string;
    let offer: (() => void) | null = null;
    switch (failure.code) {
      case "signed_out":
        text = copy.signedOut(name(failure.engine));
        offer = openOwnPage;
        break;
      case "not_installed":
        text = copy.notInstalled(name(failure.engine));
        offer = openOwnPage;
        break;
      case "limit_reached": {
        const other = question ? this.engines.find((option) => option.engine !== failure.engine && option.installed) : undefined;
        text = copy.limitReached(name(failure.engine), failure.retryAt ? spokenMoment(new Date(failure.retryAt)) : null, other?.name ?? null);
        if (other && question) offer = () => void this.switchEngine(other.engine, question);
        break;
      }
      default:
        text = copy.failed(failure.message);
    }
    this.conclude(ask, text);
    if (!this.isCurrent(ask)) return;
    this.offer = offer;
    if (offer) this.askedAbout = [];
    this.say(speechSentences(text), { yields: ask.named });
  }

  /** Goes on with the other program, and asks the same question again. */
  private async switchEngine(engine: CommanderEngine, question: string) {
    try {
      await this.api.updateSettings({ engine });
    } catch (error) {
      return this.answer({ text: currentCopy().failed(reasonOf(error)), closes: true });
    }
    this.app?.commanderChanged?.();
    this.ask(question);
  }

  /** The commander wants a page on screen; only while the operator still waits for its answer. */
  private show(id: string, path: string) {
    const ask = this.asks.get(id);
    if (ask && this.isAwaited(ask)) this.app?.open(path);
  }

  private lose(id: string) {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.release(ask);
    // Whatever was running for it has gone with the server's memory of it.
    if (ask.stopping) return this.gone(ask.stopping, ask);
    if (ask.doubtful) return this.takeBack(ask);
    const text = currentCopy().lost;
    if (ask.written) this.conclude(ask, ask.written);
    this.conclude(ask, text);
    if (this.isCurrent(ask)) this.say([text], { yields: true });
  }

  /** Said once when WispOS stops answering while somebody waits; the answers carry on by themselves once it is back. */
  private setReachable(reachable: boolean) {
    this.reachable = reachable;
    if (!reachable && this.waiting) this.remark(currentCopy().unreachable);
  }

  private release(ask: Ask) {
    clearTimeout(ask.acknowledgement);
    this.asks.delete(ask.id);
    this.store.touch();
  }

  /** Somebody else uses this window now: nothing of before is theirs. Nothing is stopped either. */
  private forgetAll() {
    for (const ask of [...this.asks.values()]) {
      this.commander.forget(ask.id);
      this.release(ask);
    }
    this.stopJobs.clear();
    this.dropConfirmations();
  }
}
