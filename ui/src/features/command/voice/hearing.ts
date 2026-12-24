import type { EngineEvent, EngineRequest, PersonaId } from "../contract";
import { MicrophoneError, type Microphone, type MicrophoneEvents } from "./audio/microphone";
import type { MicrophoneProblem } from "./copy";
import { decideUtterance, FOLLOW_UP_MS, isStopPhrase, levelsOverEcho, LOUD_LEVEL, readPartial, VOICE_LEVEL } from "./logic/listening";
import { tidySentence } from "./logic/words";
import type { SpeechOutput } from "./speech-output";

export interface HearingHost {
  send: (request: EngineRequest) => boolean;
  speech: Pick<SpeechOutput, "audible" | "heardSince" | "cancel" | "setDucked" | "prepare">;
  persona: () => PersonaId;
  /** A reply is being spoken or awaited. */
  busy: () => boolean;
  /** The assistant's last words were a question, which a mere "yes" or "no" answers. */
  expectsAnswer: () => boolean;
  micLevel: () => number;
  /** `listening`, `micOn` or `partial` may have changed. */
  onChange: () => void;
  /** `named`: false when only the moment suggests that the words were meant for the assistant. */
  onCommand: (text: string, named: boolean) => void;
  /** `heard`: the words as recognised, which say what is to stop. */
  onStop: (heard: string) => void;
  /** Only the persona's name was said. */
  onAttention: () => void;
  /** Push to talk was held, but nothing was understood. */
  onNotHeard: () => void;
  onMicrophoneProblem: (problem: MicrophoneProblem) => void;
  onTranscribed: (milliseconds: number) => void;
}

/** People let go of the button while still saying the last syllable. */
const RELEASE_TAIL_MS = 160;
const TRANSCRIPTION_LIMIT_MS = 8_000;
/** A shorter press is a slip, and not worth a word. */
const MEANT_TO_SPEAK_MS = 900;
/** Many people pause after the name and then go on. Only when they do not is the call answered with a word. */
const GOES_ON_MS = 400;
const BARGE_IN = { sampleMs: 40, settleMs: 150, giveUpMs: 1_500 };

interface Utterance {
  startedAt: number;
  /** A reply was being spoken. */
  overSpeech: boolean;
  /** Meant for the assistant even without its name. */
  inConversation: boolean;
  /** Louder than an echo would be. */
  loud: boolean;
}

/** Decides when the microphone is open, what was meant for the assistant, and when to stop talking. */
export class Hearing {
  partial = "";
  private readonly mic: Pick<Microphone, "open" | "close" | "finish" | "isOpen">;
  private engineMode: "off" | "push-to-talk" | "hands-free" = "off";
  private connected = false;
  private handsFree = false;
  /** Hands-free failed to get the microphone; trying again needs a reason. */
  private blocked = false;
  private microphoneId: string | null = null;
  private opening: Promise<void> | null = null;

  private held = false;
  private pressedAt = 0;
  private tail: ReturnType<typeof setTimeout> | undefined;
  private awaiting: ReturnType<typeof setTimeout> | undefined;
  /** Parts of one long push-to-talk turn that the engine finished early. */
  private collected = "";

  private utterance: Utterance | null = null;
  private addressed = false;
  private conversationUntil = 0;
  private conversationEnd: ReturnType<typeof setTimeout> | undefined;
  private expectsAnswer = false;
  /** Only the name was said, and nothing came of it yet. */
  private called = false;
  private answering: ReturnType<typeof setTimeout> | undefined;
  private bargeIn: ReturnType<typeof setInterval> | undefined;
  /** How loud the microphone has been over a reply without anybody going on to talk. */
  private echoLevel = 0;

  constructor(private readonly host: HearingHost, createMicrophone: (events: MicrophoneEvents) => Hearing["mic"]) {
    this.mic = createMicrophone({
      onFrame: (pcm) => {
        if (this.held || this.tail || (this.engineMode === "hands-free" && !this.awaiting)) host.send({ type: "audio", pcm });
      },
      onLost: () => {
        host.onChange();
        setTimeout(() => this.sync(), 500);
      },
    });
  }

  get micOn(): boolean {
    return this.mic.isOpen;
  }

  /** The assistant is taking in words that are meant for it. */
  get listening(): boolean {
    return this.held || this.addressed || (this.engineMode === "hands-free" && performance.now() < this.conversationUntil);
  }

  /** The button was released and the words are being worked out. */
  get transcribing(): boolean {
    return !this.held && (this.tail !== undefined || this.awaiting !== undefined);
  }

  /** The operator is in the middle of saying something to the assistant, or has only said its name so far. */
  get attending(): boolean {
    return this.held || this.transcribing || this.addressed || this.called || this.utterance?.inConversation === true;
  }

  setConnected(connected: boolean): void {
    if (connected === this.connected) return;
    this.connected = connected;
    if (!connected) return this.cancel();
    // A new engine knows nothing of what the last one was told.
    this.engineMode = "off";
    this.sync();
  }

  configure(handsFree: boolean, microphoneId: string | null): void {
    if (handsFree === this.handsFree && microphoneId === this.microphoneId) return;
    const otherDevice = microphoneId !== this.microphoneId;
    this.handsFree = handsFree;
    this.microphoneId = microphoneId;
    this.blocked = false;
    if (!handsFree) this.closeConversation();
    if (otherDevice) {
      this.echoLevel = 0;
      if (!this.held) this.mic.close();
    }
    this.sync();
  }

  /** A microphone was plugged in or removed. */
  retry(): void {
    if (!this.blocked) return;
    this.blocked = false;
    this.sync();
  }

  /** Whether the microphone is open, once an attempt to open it has ended. */
  async microphoneOpened(): Promise<boolean> {
    await this.opening;
    return this.mic.isOpen;
  }

  press(): void {
    if (this.held || !this.connected) return;
    this.held = true;
    if (!this.tail) this.pressedAt = performance.now();
    clearTimeout(this.tail);
    this.tail = undefined;
    this.closeConversation();
    this.endUtterance();
    this.host.speech.cancel();
    this.host.speech.prepare();
    this.sync();
    this.host.onChange();
  }

  /** Lets go of the button. When it is not held, it ends the time in which no name is needed. */
  release(): void {
    if (!this.held) {
      this.closeConversation();
      this.host.onChange();
      return;
    }
    this.held = false;
    if (!this.mic.isOpen) {
      // Let go before the microphone was even open.
      this.host.send({ type: "cancel-turn" });
      this.sync();
      if (this.meantToSpeak) this.host.onNotHeard();
      return;
    }
    this.tail = setTimeout(() => void this.finishTurn(), RELEASE_TAIL_MS);
    this.host.onChange();
  }

  /** The operator may answer without saying the name for a while. */
  openConversation(): void {
    this.expectsAnswer = this.host.expectsAnswer();
    this.conversationUntil = performance.now() + FOLLOW_UP_MS;
    clearTimeout(this.conversationEnd);
    this.conversationEnd = setTimeout(() => this.host.onChange(), FOLLOW_UP_MS + 20);
    this.host.onChange();
  }

  closeConversation(): void {
    this.conversationUntil = 0;
    this.expectsAnswer = false;
    clearTimeout(this.conversationEnd);
    this.endCall();
  }

  /** Drops whatever is being said right now. */
  cancel(): void {
    this.closeConversation();
    if (this.held || this.tail || this.awaiting || this.utterance) this.host.send({ type: "cancel-turn" });
    this.reset();
    this.sync();
  }

  receive(event: Extract<EngineEvent, { type: "speech-start" | "partial" | "final" | "no-speech" }>): void {
    if (event.type === "final") this.host.onTranscribed(event.sttMs);
    if (this.held || this.tail || this.awaiting) return this.receiveHeld(event);
    if (this.engineMode !== "hands-free") return;
    switch (event.type) {
      case "speech-start":
        this.beginUtterance();
        break;
      case "partial":
        this.receivePartial(event.text);
        break;
      case "no-speech":
        this.endUtterance();
        this.answerCall();
        this.host.onChange();
        break;
      case "final":
        this.receiveUtterance(event.text);
    }
  }

  private receiveHeld(event: { type: string; text?: string }) {
    if (event.type === "partial") {
      this.partial = tidySentence(`${this.collected} ${event.text}`);
      this.host.onChange();
      return;
    }
    if (event.type === "speech-start") return;
    this.collected = `${this.collected} ${event.text ?? ""}`.trim();
    // The engine may close a sentence while the button is still down.
    if (this.awaiting) this.settleTurn();
  }

  private async finishTurn() {
    if (this.handsFree && !this.blocked) this.tail = undefined;
    else {
      await this.mic.finish();
      this.tail = undefined;
      // Pressed again while the last samples were on their way: the same turn goes on.
      if (this.held) return this.sync();
    }
    this.host.send({ type: "end-turn" });
    this.awaiting = setTimeout(() => this.settleTurn(), TRANSCRIPTION_LIMIT_MS);
    this.host.onChange();
  }

  private settleTurn() {
    clearTimeout(this.awaiting);
    this.awaiting = undefined;
    const text = this.collected;
    this.collected = "";
    this.partial = "";
    this.sync();
    const decision = decideUtterance({
      text, persona: this.host.persona(), held: true, inConversation: true, overSpeech: false, loud: true, expectsAnswer: true, busy: true, spokenMeanwhile: "",
    });
    if (decision.kind !== "ignore") this.act(decision, text);
    else if (this.meantToSpeak) this.host.onNotHeard();
    this.host.onChange();
  }

  private get meantToSpeak(): boolean {
    return performance.now() - this.pressedAt >= MEANT_TO_SPEAK_MS;
  }

  private beginUtterance(): Utterance {
    const now = performance.now();
    const overSpeech = this.host.speech.audible;
    clearTimeout(this.answering);
    this.utterance = { startedAt: now, overSpeech, inConversation: !overSpeech && now < this.conversationUntil, loud: false };
    if (overSpeech) this.watchBargeIn(this.utterance);
    this.host.speech.prepare();
    return this.utterance;
  }

  private receivePartial(text: string) {
    const { startedAt, overSpeech, inConversation } = this.utterance ?? this.beginUtterance();
    const { shown, interrupts } = readPartial({
      text, persona: this.host.persona(), inConversation, overSpeech, spokenMeanwhile: this.host.speech.heardSince(startedAt),
    });
    if (interrupts && this.host.speech.audible) this.stopSpeaking();
    this.addressed = shown !== "";
    this.partial = shown;
    this.host.onChange();
  }

  private receiveUtterance(text: string) {
    const { startedAt, overSpeech, inConversation, loud } = this.utterance ?? this.beginUtterance();
    const decision = decideUtterance({
      text, persona: this.host.persona(), held: false, inConversation, overSpeech, loud, expectsAnswer: this.expectsAnswer,
      busy: this.host.busy(), spokenMeanwhile: this.host.speech.heardSince(startedAt),
    });
    this.endUtterance();
    if (decision.kind === "attention") this.call();
    else if (decision.kind !== "ignore") this.act(decision, text);
    // "Never mind" takes the call back.
    else if (isStopPhrase(text)) this.closeConversation();
    else this.answerCall();
    this.host.onChange();
  }

  /** Hands-free, only the name was said: what comes next is the request, so nothing is said over it. */
  private call() {
    this.host.speech.cancel();
    this.openConversation();
    this.called = true;
    clearTimeout(this.answering);
    this.answering = setTimeout(() => this.answerCall(), GOES_ON_MS);
  }

  private answerCall() {
    // After a long noise nobody waits for a word any more.
    if (this.endCall() && performance.now() < this.conversationUntil) this.host.onAttention();
  }

  /** Returns whether the name was still without an answer. */
  private endCall(): boolean {
    clearTimeout(this.answering);
    if (!this.called) return false;
    this.called = false;
    // What was held back for the operator's words may be said now.
    this.host.onChange();
    return true;
  }

  private act(decision: Exclude<ReturnType<typeof decideUtterance>, { kind: "ignore" }>, heard: string) {
    // What follows the name after a pause is for it, too.
    const named = decision.kind !== "command" || decision.named || this.called;
    // Words that were meant for somebody else do not end the time for an answer.
    if (named) this.closeConversation();
    if (decision.kind === "command") this.host.onCommand(decision.text, named);
    else if (decision.kind === "stop") this.host.onStop(heard);
    else this.host.onAttention();
  }

  /** A voice is heard over the reply: turn that down at once, and stop it if a person goes on talking. */
  private watchBargeIn(utterance: Utterance) {
    clearInterval(this.bargeIn);
    let duckedAt: number | null = null;
    let before = this.echoLevel;
    let audible = VOICE_LEVEL;
    let levels: number[] = [];
    const listen = () => {
      const now = performance.now();
      const level = this.host.micLevel();
      if (duckedAt === null) {
        // An echo may begin with the pause between two sentences, which tells nothing.
        if (level < audible) return;
        duckedAt = now;
        levels = [];
        this.host.speech.setDucked(true);
      }
      // It takes a moment until the microphone hears the difference.
      if (now - duckedAt < BARGE_IN.settleMs) before = Math.max(before, level);
      else levels.push(level);
      if (level >= LOUD_LEVEL) utterance.loud = true;
      if (levelsOverEcho(levels, before) >= 3) utterance.inConversation = true;
      if (levels.length >= 6 && levelsOverEcho(levels.slice(-6), before) >= 4) this.stopSpeaking();
      else if (now - duckedAt > BARGE_IN.giveUpMs) {
        // It was the echo, or a word or two. Somebody who joins in later is louder than that.
        this.echoLevel = before;
        audible = before + 0.1;
        duckedAt = null;
        this.host.speech.setDucked(false);
      }
    };
    this.bargeIn = setInterval(listen, BARGE_IN.sampleMs);
    listen();
  }

  private stopSpeaking() {
    clearInterval(this.bargeIn);
    this.bargeIn = undefined;
    this.host.speech.cancel();
  }

  private endBargeIn() {
    if (this.bargeIn === undefined) return;
    clearInterval(this.bargeIn);
    this.bargeIn = undefined;
    this.host.speech.setDucked(false);
  }

  private endUtterance() {
    this.endBargeIn();
    this.utterance = null;
    this.addressed = false;
    this.partial = "";
  }

  private reset() {
    this.held = false;
    clearTimeout(this.tail);
    clearTimeout(this.awaiting);
    this.tail = undefined;
    this.awaiting = undefined;
    this.collected = "";
    this.endCall();
    this.endUtterance();
  }

  /** Makes the microphone and the engine match what is wanted now. */
  private sync() {
    const turn = this.held || this.tail !== undefined || this.awaiting !== undefined;
    const mode = !this.connected ? "off" : turn ? "push-to-talk" : this.handsFree && !this.blocked ? "hands-free" : "off";
    if (mode !== this.engineMode && this.host.send({ type: "listen", mode })) this.engineMode = mode;
    const needed = this.connected && (this.held || this.tail !== undefined || (this.handsFree && !this.blocked));
    if (!needed) this.mic.close();
    else if (!this.mic.isOpen) this.opening ??= this.openMicrophone();
    this.host.onChange();
  }

  private async openMicrophone() {
    let problem: MicrophoneProblem | null = null;
    try {
      await this.mic.open(this.microphoneId);
    } catch (error) {
      problem = error instanceof MicrophoneError ? error.problem : "unavailable";
    }
    this.opening = null;
    if (problem) {
      this.blocked = this.handsFree;
      this.reset();
      this.host.send({ type: "cancel-turn" });
      this.host.onMicrophoneProblem(problem);
    }
    // What was wanted may have changed while the device was opening.
    this.sync();
  }
}
