import { describeError } from "@/api/errors";
import type { VoiceAvailability } from "../../contract";
import { getCommandPreferences, updateCommandPreferences } from "../../preferences";
import { ENGINE_COPY, PERSONA_COPY, vary, type StatusFigures } from "../copy";
import { PAGES, type LocalIntent, type Page } from "../logic/intents";

/** What the assistant sees of the app and can do in it. */
export interface AssistantApp {
  accountId: string | null;
  company: { id: string; name: string } | null;
  /** The primary agent, who gets every request that is not answered here. */
  agent: { id: string; name: string; paused: boolean } | null;
  hasAgents: boolean;
  /** Too early to say that something is missing. */
  loading: boolean;
  /** Why the companies or their agents could not be read. */
  problem: string | null;
  /** Changes in the current company arrive by themselves. */
  liveEvents: boolean;
  /** A voice call is going on in this window. */
  microphoneInUse: boolean;
  readStatus: () => Promise<StatusFigures>;
  /** The most urgent decisions first, and how many there are. */
  readWaiting: () => Promise<{ titles: readonly string[]; total: number }>;
  open: (path: string) => void;
  back: () => void;
  openSetup: () => void;
  messageSent: (target: { companyId: string; agentId: string }, chatId: string) => void;
}

/** The parts of the assistant that a command can change. */
export interface VoiceControl {
  availability: VoiceAvailability;
  /** Resolves false when there is no microphone to listen with; the reason has been given by then. */
  setHandsFree: (on: boolean) => Promise<boolean>;
}

export interface LocalAnswer {
  text: string;
  /** What a "yes" to this answer does. */
  offer?: LocalIntent;
  /** Nothing more is expected from the operator. */
  closes?: boolean;
  /** Done once the answer is on its way, because it takes the assistant away. */
  afterwards?: () => void;
}

const VOLUME_STEP = 0.15;
const PACE_STEP = 0.1;
/** Turning it down never turns it off; muting is a command of its own. */
const VOLUME_RANGE = [0.1, 1] as const;
const PACE_RANGE = [0.7, 1.4] as const;

/** Read again for every line, because a command may have changed the persona. */
export const currentCopy = () => PERSONA_COPY[getCommandPreferences().persona];

/** Null when there is no way further in that direction. The settings allow values outside the range. */
function step(value: number, by: number, [least, most]: readonly [number, number]): number | null {
  const next = Math.round(Math.min(most, Math.max(least, value + by)) * 100) / 100;
  return (next - value) * by > 0 ? next : null;
}

function partOfDay(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

/** What must be set up before a request can go to an agent, or null when nothing is missing. */
export function missingSetup(app: AssistantApp): LocalAnswer | null {
  if (app.company && app.agent) return null;
  const copy = currentCopy();
  if (app.loading) return { text: copy.notReady };
  if (app.problem) return { text: copy.unread(app.problem) };
  if (!app.company) return { text: copy.noCompany, offer: { kind: "setup" } };
  return app.hasAgents
    ? { text: copy.noPrimary(app.company.name), offer: { kind: "open", page: "agents" } }
    : { text: copy.noAgents(app.company.name), offer: { kind: "setup" } };
}

/** Carries out a command that needs no agent, and says what was done. Null when that has been said already. */
export async function answerLocally(intent: LocalIntent, app: AssistantApp, voice: VoiceControl): Promise<LocalAnswer | null> {
  const preferences = getCommandPreferences();
  const copy = currentCopy();
  const agentName = app.agent?.name ?? null;
  const withoutVoice = voice.availability === "ready" ? null : { text: ENGINE_COPY[voice.availability] };

  switch (intent.kind) {
    case "status":
    case "attention": {
      if (!app.company) return missingSetup(app);
      try {
        if (intent.kind === "status") return { text: copy.status(await app.readStatus(), intent.focus) };
        const { titles, total } = await app.readWaiting();
        return { text: total ? copy.waiting(titles, total) : copy.nothingWaiting };
      } catch (error) {
        return { text: copy.unread(describeError(error).body) };
      }
    }
    case "open": {
      const page: Page = PAGES[intent.page];
      const path = app.company ? page.path : page.withoutCompany;
      if (!path) return missingSetup(app);
      app.open(path);
      return { text: copy.opening(page.label) };
    }
    case "back":
      app.back();
      return { text: copy.back };
    case "setup":
      app.openSetup();
      return { text: copy.openingSetup };
    case "persona": {
      const persona = intent.persona ?? (preferences.persona === "jarvis" ? "ultron" : "jarvis");
      if (persona === preferences.persona) return { text: copy.alreadyHere };
      updateCommandPreferences({ persona });
      return { text: currentCopy().online };
    }
    case "interface":
      if (intent.mode === "classic") return { text: copy.classicView, closes: true, afterwards: () => updateCommandPreferences({ interfaceMode: "classic" }) };
      // Home is the command screen as soon as the interface is on.
      updateCommandPreferences({ interfaceMode: "command" });
      app.open(PAGES.home.path);
      return { text: copy.commandView };
    case "hands-free":
      if (!intent.on) {
        await voice.setHandsFree(false);
        return { text: copy.handsFree(false), closes: true };
      }
      if (withoutVoice) return withoutVoice;
      return await voice.setHandsFree(true) ? { text: copy.handsFree(true) } : null;
    case "speak-replies":
      if (intent.on && withoutVoice) return withoutVoice;
      updateCommandPreferences({ speakReplies: intent.on });
      return { text: copy.speakReplies(intent.on) };
    case "volume": {
      if (withoutVoice) return withoutVoice;
      const volume = step(preferences.volume, intent.direction === "up" ? VOLUME_STEP : -VOLUME_STEP, VOLUME_RANGE);
      if (volume === null) return { text: copy.atLimit };
      updateCommandPreferences({ volume });
      return { text: copy.adjusted };
    }
    case "pace": {
      if (withoutVoice) return withoutVoice;
      const speechRate = step(preferences.speechRate, intent.direction === "up" ? PACE_STEP : -PACE_STEP, PACE_RANGE);
      if (speechRate === null) return { text: copy.atLimit };
      updateCommandPreferences({ speechRate });
      return { text: copy.adjusted };
    }
    case "time":
      return { text: copy.time(new Date().toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true })) };
    case "date":
      return { text: copy.date(new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })) };
    case "help":
      return { text: copy.help(agentName) };
    case "identity":
      return { text: copy.identity(agentName) };
    case "greeting":
      return { text: copy.greeting(partOfDay(new Date())) };
    case "thanks":
      return { text: vary(copy.thanks), closes: true };
  }
}
