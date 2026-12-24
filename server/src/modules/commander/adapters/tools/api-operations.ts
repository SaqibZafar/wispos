import type { ApiMethod } from "../../application/ports.js";
import { classifyAction } from "../../domain/action-policy.js";
import { record, type Row, rows, text } from "./directory.js";
import { fold } from "./match.js";

/** One operation of this server's API, as its OpenAPI document describes it. */
export interface Operation {
  method: ApiMethod;
  /** Without "/api", such as /issues/{id}. */
  template: string;
  summary: string;
  description: string;
  words: string;
  parameters: Array<{ name: string; in: string; required: boolean; schema: unknown }>;
  body: unknown;
  document: Row;
}

const METHODS: ApiMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** The operations of the API router. */
export function operationsOf(document: unknown): Operation[] {
  const doc = record(document);
  return Object.entries(record(doc.paths)).filter(([path]) => path.startsWith("/api/")).flatMap(([path, entry]) =>
    METHODS.filter((method) => record(entry)[method.toLowerCase()]).map((method): Operation => {
      const operation = record(record(entry)[method.toLowerCase()]);
      const summary = text(operation.summary) ?? "";
      return {
        method, template: path.slice(4), summary, description: text(operation.description) ?? "",
        words: fold(`${summary} ${path.slice(4).replace(/\{[^}]+\}/g, " ")} ${Array.isArray(operation.tags) ? operation.tags.join(" ") : ""}`),
        parameters: rows(operation.parameters).map((parameter) => ({ name: String(parameter.name), in: String(parameter.in), required: parameter.required === true, schema: parameter.schema })),
        body: record(record(record(operation.requestBody).content)["application/json"]).schema ?? null,
        document: doc,
      };
    }));
}

/** People say task and organization; the API says issue and company. */
const SYNONYMS: Record<string, string> = {
  task: "issue", tasks: "issues", organization: "company", organisation: "company", organizations: "companies", organisations: "companies",
  run: "heartbeat", runs: "heartbeat", fire: "terminate", dismiss: "terminate", remove: "delete",
};

export function findOperations(list: Operation[], query: string): Operation[] {
  const asked = fold(query).split(" ").filter((word) => word.length > 1);
  if (!asked.length) return [];
  return list.map((operation) => {
    const about = fold(operation.description);
    let score = 0, hits = 0;
    for (const word of asked) {
      const forms = [word, SYNONYMS[word], word.replace(/s$/, "")].filter((form): form is string => Boolean(form));
      const inWords = forms.some((form) => operation.words.includes(form));
      const inAbout = forms.some((form) => about.includes(form));
      if (inWords || inAbout) hits++;
      score += inWords ? 3 : inAbout ? 1 : 0;
    }
    return { operation, score: hits * 2 >= asked.length ? score : 0 };
  }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score || a.operation.template.length - b.operation.template.length)
    .slice(0, 8).map((entry) => entry.operation);
}

/** A JSON schema as a short line, such as { title: string, status?: backlog|todo }. */
export function shape(schema: unknown, doc: Row, depth = 0): string {
  let node = record(schema);
  if (typeof node.$ref === "string") node = record(record(record(doc.components).schemas)[node.$ref.split("/").pop()!]);
  const alternatives = rows(node.oneOf ?? node.anyOf);
  if (alternatives.length) return alternatives.slice(0, 3).map((alternative) => shape(alternative, doc, depth)).join(" | ");
  if (Array.isArray(node.allOf)) node = Object.assign({}, ...rows(node.allOf).map(record), { properties: Object.assign({}, ...rows(node.allOf).map((part) => record(part.properties))) });
  if (Array.isArray(node.enum)) return node.enum.slice(0, 10).join("|");
  if (node.type === "array") return `${shape(node.items, doc, depth + 1)}[]`;
  const properties = Object.entries(record(node.properties));
  if (node.type === "object" || properties.length) {
    if (!properties.length) return "object";
    if (depth >= 2) return "{…}";
    const required = new Set((node.required as string[] | undefined) ?? []);
    const fields = properties.slice(0, 25).map(([name, value]) => `${name}${required.has(name) ? "" : "?"}: ${shape(value, doc, depth + 1)}`);
    return `{ ${fields.join(", ")}${properties.length > 25 ? ", …" : ""} }`;
  }
  return `${node.type ?? "any"}${node.format ? `(${node.format})` : ""}`;
}

export function happens(operation: Operation): string {
  const verdict = classifyAction(operation.method, operation.template.replace(/\{[^}]+\}/g, "x1"));
  return verdict.class === "now" ? "at once" : verdict.class === "ask" ? "after the operator agrees" : `never: ${verdict.reason}`;
}
