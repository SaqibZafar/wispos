import type {
  AskCommander,
  CommanderConversation,
  CommanderDecision,
  CommanderEvent,
  CommanderExchange,
  CommanderFile,
  CommanderFileId,
  CommanderFiles,
  CommanderFileVersion,
  CommanderSettings,
  CommanderState,
  DecideCommanderConfirmations,
  PrepareCommander,
  RestoreCommanderFile,
  UpdateCommanderFile,
  UpdateCommanderSettings,
} from "@paperclipai/shared";
import { isCommanderExchangeOver } from "@paperclipai/shared";
import { api, requestResponse } from "./client";

const BASE = "/commander";
const file = (id: CommanderFileId) => `${BASE}/files/${id}`;
const exchange = (id: string) => `${BASE}/exchanges/${id}`;

/** The commander above all companies, so none of these addresses names a company. */
export const commanderApi = {
  state: () => api.get<CommanderState>(BASE),
  updateSettings: (input: UpdateCommanderSettings) => api.patch<CommanderSettings>(`${BASE}/settings`, input),

  files: () => api.get<CommanderFiles>(`${BASE}/files`),
  /** 409 when the file has changed since `baseHash`; the error's body holds the current `file`. */
  updateFile: (id: CommanderFileId, input: UpdateCommanderFile) => api.put<CommanderFile>(file(id), input),
  restoreFile: (id: CommanderFileId, input: RestoreCommanderFile) => api.post<CommanderFile>(`${file(id)}/restore`, input),
  fileVersions: (id: CommanderFileId) => api.get<CommanderFileVersion[]>(`${file(id)}/versions`),
  fileVersion: (id: CommanderFileId, version: string) =>
    api.get<{ content: string }>(`${file(id)}/versions/${encodeURIComponent(version)}`),

  conversation: ({ before, limit }: { before?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (before) query.set("before", before);
    if (limit) query.set("limit", String(limit));
    return api.get<CommanderConversation>(`${BASE}/conversation${query.size ? `?${query}` : ""}`);
  },
  /** What was said stays in the history, but the commander starts from a clean slate. */
  startFresh: () => api.post<void>(`${BASE}/conversation/fresh`, {}),

  prepare: (input: PrepareCommander) => api.post<void>(`${BASE}/prepare`, input),
  ask: (input: AskCommander) => api.post<CommanderExchange>(`${BASE}/exchanges`, input),
  decide: (input: DecideCommanderConfirmations) => api.post<CommanderDecision>(`${BASE}/confirmations/decide`, input),
  /** Resolves with the exchange as it ended. One that is over already stays as it is. */
  stop: (id: string) => api.post<CommanderExchange>(`${exchange(id)}/stop`, {}),
  follow: followExchange,
};

/**
 * Reports what happens in an exchange until it is over, beginning with all of
 * it so far. Rejects when the connection breaks before that; following it again
 * picks up everything, because the first event is always the whole exchange.
 */
async function followExchange(id: string, onEvent: (event: CommanderEvent) => void, signal: AbortSignal): Promise<void> {
  const response = await requestResponse(`${exchange(id)}/events`, { headers: { Accept: "application/x-ndjson" }, cache: "no-store", signal });
  if (!response.body) throw new Error("The answer cannot be followed in this window.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let over = false;
  const read = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as CommanderEvent;
    over = event.type === "exchange" && isCommanderExchangeOver(event.exchange.status);
    onEvent(event);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (pending + value).split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(read);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  // Every line ends with a newline, so what is left was cut off: a server that stops ends the stream as if it were complete.
  if (!over) throw new Error("The connection to WispOS broke before the answer was complete.");
}
