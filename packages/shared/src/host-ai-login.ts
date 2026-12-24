import { z } from "zod";

/**
 * The sign-in that Claude Code or Codex already keeps on the computer that runs
 * WispOS. An agent without an AI connection uses it as it is: WispOS reads its
 * state and can start the CLI's own sign-in, but never copies or refreshes it.
 */
export const HOST_AI_LOGIN_ADAPTER_TYPES = ["claude_local", "codex_local"] as const;
export type HostAiLoginAdapterType = (typeof HOST_AI_LOGIN_ADAPTER_TYPES)[number];

export function isHostAiLoginAdapterType(value: unknown): value is HostAiLoginAdapterType {
  return HOST_AI_LOGIN_ADAPTER_TYPES.includes(value as HostAiLoginAdapterType);
}

/** One sign-in that WispOS started. "idle" means none was started since the server came up. */
export interface HostAiLoginSignIn {
  state: "idle" | "running" | "succeeded" | "failed" | "cancelled";
  /** The page to open by hand when the browser did not open. Null until the CLI has prepared it. */
  url: string | null;
  /** That page ends with a code to paste back. False when it finishes by itself. */
  acceptsCode: boolean;
  /** Why the sign-in failed, ready to show. */
  error: string | null;
}

export interface HostAiLoginStatus {
  adapterType: HostAiLoginAdapterType;
  /** Null when the CLI could not be asked. */
  signedIn: boolean | null;
  method: "subscription" | "api_key" | "other" | null;
  /** E-mail address or organisation of the account. Only for the person at this computer: never log it. */
  account: string | null;
  /** The plan as people know it, such as "Max" or "Plus". */
  plan: string | null;
  /** Why the state is unknown, ready to show. */
  error: string | null;
  signIn: HostAiLoginSignIn;
}

export const submitHostAiLoginCodeSchema = z.object({ code: z.string().trim().min(1).max(4096) }).strict();
export type SubmitHostAiLoginCode = z.infer<typeof submitHostAiLoginCodeSchema>;
