import { ToolProblem } from "../../application/ports.js";
import { unusualFields } from "../../domain/action-policy.js";
import { cut, money, record } from "./directory.js";

/** Names of values that may hold a secret; what lies below such a name counts too. */
const SECRETISH = /secret|token|password|passwd|api_?key|credential|private_?key|authorization|envVars|^env$/i;

/** A result small enough for the model: lists shortened, long texts cut, secret-looking values and agents' set-ups hidden. */
export function shrink(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return cut(value, 500) ?? value;
  if (Array.isArray(value)) {
    const kept = value.slice(0, 20).map((item) => shrink(item, depth + 1));
    return value.length > 20 ? [...kept, `… ${value.length - 20} more`] : kept;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= 4) return "{…}";
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, SECRETISH.test(key) || key === "adapterConfig" ? "[hidden]" : shrink(item, depth + 1)]));
}

/** Each value by its path, so that a command inside a workspace is seen too. */
function valuesOf(value: unknown, path: string): Array<[path: string, value: unknown]> {
  const isPlain = value === null || typeof value !== "object" || (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object"));
  const inner = isPlain ? [] : Object.entries(value).flatMap(([key, item]) => valuesOf(item, path ? `${path}.${key}` : key));
  return inner.length ? inner : [[path, value]];
}

function shownValue(path: string, value: unknown, longest: number): string {
  if (path.split(".").some((part) => SECRETISH.test(part))) return `${path}: •••`;
  const amount = path.endsWith("Cents") ? money(value) : null;
  if (amount) return `${path.slice(0, -"Cents".length)}: ${amount}`;
  const shown = cut(typeof value === "string" ? value : JSON.stringify(value), longest) ?? "";
  return `${path}: ${typeof value === "string" ? `"${shown}"` : shown}`;
}

/** The values of an object as people read them: each by its path, amounts as money, secret-looking ones masked. */
export const shownValues = (value: unknown, longest = 600): string[] =>
  Object.entries(record(value)).flatMap(([key, item]) => valuesOf(item, key)).map(([path, inner]) => shownValue(path, inner, longest));

/** So many ordinary values are shown; of those that made the request wait, every one. */
const ORDINARY_SHOWN = 12;
const MOST_SHOWN = 60;

/** What a request says, for the operator to see: first every value that made it wait, then the ordinary ones. */
export function describeBody(body: unknown): string | null {
  const fields = record(body);
  const unusual = new Set(unusualFields(fields));
  const pick = (wanted: boolean) => Object.fromEntries(Object.entries(fields).filter(([field]) => unusual.has(field) === wanted));
  const weighty = shownValues(pick(true)), ordinary = shownValues(pick(false), 120);
  if (weighty.length > MOST_SHOWN) {
    throw new ToolProblem(`This holds ${weighty.length} values that the operator must see before they agree. Split it into requests of at most ${MOST_SHOWN}.`);
  }
  if (!weighty.length && !ordinary.length) return null;
  const more = ordinary.length - ORDINARY_SHOWN;
  return `With ${[...weighty, ...ordinary.slice(0, ORDINARY_SHOWN)].join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

const RUNS_ON_THIS_COMPUTER = /^(adapterType|adapterConfig|runtimeConfig|env|envVars|permissions|\w*command)$/i;
/** Whether a request changes what runs on this computer, or what somebody may do. */
export const changesWhatRuns = (body: unknown): boolean =>
  Object.entries(record(body)).some(([field, item]) => valuesOf(item, field).some(([path]) => path.split(".").some((part) => RUNS_ON_THIS_COMPUTER.test(part))));
