import { z } from "zod";
import { type CommanderTool, ToolProblem } from "../../application/ports.js";
import { classifyAction } from "../../domain/action-policy.js";
import { findOperations, happens, type Operation, operationsOf, shape } from "./api-operations.js";
import { call, cut, directory, record } from "./directory.js";
import { changesWhatRuns, describeBody, shrink } from "./shown.js";
import { readableOf, subjects } from "./subject.js";

const FINAL = /terminate|purge|delete|remove|reset|revoke|wipe/i;

/** Archiving is a change like any other to the API, but not to the operator. */
function archiving(method: string, body: unknown): string | null {
  const [[field, value] = [], more] = Object.entries(record(body));
  if (method !== "PATCH" || more) return null;
  if (field === "archivedAt") return value ? "Archive" : "Take out of the archive:";
  return field === "status" && value === "archived" ? "Archive" : null;
}

export function operationTools(openApi: () => unknown): CommanderTool[] {
  // Building the document takes a while, and it does not change while the server runs.
  let index: { operations: Operation[]; readable: ReadonlySet<string> } | undefined;
  const all = () => {
    if (!index) {
      const operations = operationsOf(openApi());
      index = { operations, readable: readableOf(operations.filter((operation) => operation.method === "GET").map((operation) => operation.template)) };
    }
    return index;
  };
  const lookup = (operation: string) => {
    const match = /^\s*(GET|POST|PUT|PATCH|DELETE)\s+(\S+)\s*$/i.exec(operation);
    if (!match) throw new ToolProblem("Name the operation as find_operation gives it, such as \"PATCH /issues/{id}\".");
    const template = match[2]!.replace(/^\/api(?=\/)/, "");
    const found = all().operations.find((candidate) => candidate.method === match[1]!.toUpperCase() && candidate.template === template);
    if (!found) throw new ToolProblem(`There is no operation ${match[1]!.toUpperCase()} ${template}. Use find_operation to look it up.`);
    return found;
  };

  return [
    {
      name: "find_operation", readOnly: true,
      description: "Look up anything else the app can do that no other tool covers, by words, such as \"archive project\" or \"agent instructions\". Gives each operation with its parameters, its body and whether it happens at once or after the operator agrees. Then use call_operation.",
      schema: z.object({ words: z.string().trim().min(1).max(200) }).strict(),
      label: (args) => `Looking up how to ${String(args.words ?? "do that")}`,
      async run(args) {
        const found = findOperations(all().operations, String(args.words));
        if (!found.length) throw new ToolProblem(`No operation fits "${args.words}". Try other words.`);
        return {
          operations: found.map((operation) => ({
            operation: `${operation.method} ${operation.template}`, summary: operation.summary, about: cut(operation.description, 300),
            happens: happens(operation),
            parameters: operation.parameters.map((parameter) => `${parameter.name} (${parameter.in}${parameter.required ? ", required" : ""}: ${shape(parameter.schema, operation.document)})`).join("; ") || null,
            body: operation.body ? cut(shape(operation.body, operation.document), 1500) : null,
          })),
        };
      },
    },
    {
      name: "call_operation", readOnly: false, looksUp: (args) => /^\s*GET\s/i.test(String(args.operation)),
      description: "Carry out an operation that find_operation gave. Path and query parameters go in parameters, by name; the JSON body in body. For the id of an organization, agent, project, goal or task in parameters, its name will do. Reading happens at once; ordinary work too; anything weightier waits for the operator, who is asked to confirm.",
      schema: z.object({
        operation: z.string().min(1).max(300).describe("As find_operation gives it, such as \"PATCH /issues/{id}\"."),
        parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
        body: z.record(z.string(), z.unknown()).optional(),
      }).strict(),
      label: (args) => {
        try {
          return lookup(String(args.operation)).summary || "Carrying it out";
        } catch {
          return "Carrying it out";
        }
      },
      async run(args, context) {
        const operation = lookup(String(args.operation));
        const inQuery = operation.parameters.filter((parameter) => parameter.in === "query").map((parameter) => parameter.name);
        const wrong = Object.keys(record(args.parameters)).find((name) => !inQuery.includes(name) && !operation.template.includes(`{${name}}`));
        if (wrong) throw new ToolProblem(`${operation.method} ${operation.template} has no parameter ${wrong}.${inQuery.length ? ` It takes: ${inQuery.join(", ")}.` : ""}`);
        const missing = [...operation.template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!).find((name) => (record(args.parameters)[name] ?? "") === "");
        if (missing) throw new ToolProblem(`The parameter ${missing} is needed.`);

        const look = directory(context.api);
        const about = subjects(context.api, look, all().readable, operation.method, operation.template);
        const given = await about.withIds(record(args.parameters));
        const path = operation.template.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(String(given[name])));
        const query = new URLSearchParams(Object.entries(given).filter(([name]) => !operation.template.includes(`{${name}}`)).map(([name, value]) => [name, String(value)]));
        const target = query.size ? `${path}?${query}` : path;
        const body = operation.method === "GET" || operation.method === "DELETE" ? undefined : args.body ?? {};
        const verdict = classifyAction(operation.method, target, body);
        if (verdict.class === "never") throw new ToolProblem(`This cannot be done by you: ${verdict.reason}`);
        if (verdict.class === "now") return { result: shrink(await call(context.api, operation.method, target, body)), ...look.understood() };

        const what = operation.summary || `${operation.method} ${operation.template}`;
        const subject = await about.subject(path);
        const plainly = subject && archiving(operation.method, body);
        const statement = plainly ? `${plainly} ${subject}` : subject ? `${what}: ${subject}` : what;
        context.plan({
          action: `${statement}?`,
          detail: plainly ? null : describeBody(body),
          dangerous: operation.method === "DELETE" || FINAL.test(`${operation.template} ${operation.summary}`) || changesWhatRuns(body),
          requests: [{ method: operation.method, path: target, ...(body === undefined ? {} : { body }) }],
        });
        return { planned: statement, ...look.understood() };
      },
    },
  ];
}
