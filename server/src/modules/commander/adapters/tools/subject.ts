import { type ApiAnswer, type ApiMethod, type OperatorApi, ToolProblem } from "../../application/ports.js";
import { type Directory, type Organization, record, type Row, rows, text, UUID } from "./directory.js";
import { closeness, pickOne } from "./match.js";

const bare = (template: string) => template.replace(/\{[^}]+\}/g, "{}");
const parameterAt = (template: string[], index: number) => /^\{(.+)\}$/.exec(template[index] ?? "")?.[1] ?? null;

/** Query parameters that name a thing by its id. */
const QUERY_KINDS: Record<string, string> = {
  companyId: "companies", agentId: "agents", assigneeAgentId: "agents", projectId: "projects", goalId: "goals", issueId: "issues",
};

/** A thing's name for people, such as "ACM-1 Fix the login page". */
function nameOf(thing: Row): string | null {
  const name = [thing.name, thing.title, thing.label, thing.displayName, record(thing.user).name, record(thing.agent).name, thing.key].map(text).find(Boolean);
  return [text(thing.identifier), name].filter(Boolean).join(" ") || null;
}
const isCalled = (thing: Row, value: string) => thing.id === value || thing.key === value || thing.slug === value;

/** Answers that do not say that a thing is not there. */
const REFUSALS = new Set([401, 403, 409]);

/** The templates of everything that can be read. */
export const readableOf = (templates: string[]): ReadonlySet<string> => new Set(templates.map(bare));

/**
 * The API knows things by their id; people, and the model after them, by their
 * name. Finds the one for the other in the path of a request.
 */
export function subjects(api: OperatorApi, look: Directory, readable: ReadonlySet<string>, method: ApiMethod, operation: string) {
  const template = operation.split("/");
  const answers = new Map<string, Promise<ApiAnswer>>();
  const get = (path: string) => {
    if (!answers.has(path)) answers.set(path, api.request("GET", path));
    return answers.get(path)!;
  };
  /** A PUT may make what is not there yet. */
  const makes = (end: number) => method === "PUT" && end === template.length;

  /** Everything that the thing at a place of the path is one of, or null when no list gives that. */
  async function others(parts: string[], end: number): Promise<Row[] | null> {
    const lists = readable.has(bare(template.slice(0, end - 1).join("/"))) ? [parts.slice(0, end - 1).join("/")]
      : end === 3 && readable.has(`/companies/{}/${template[1]}`) ? (await look.scope(undefined)).map((org) => `/companies/${org.id}/${template[1]}`) : [];
    const found = await Promise.all(lists.map(get));
    if (!found.length || found.some((answer) => answer.status >= 400)) return null;
    return found.flatMap(({ body }) => rows(Array.isArray(body) ? body : Object.values(record(body)).find(Array.isArray)));
  }

  /** Puts the id of an organization, agent, project, task or anything listed where a name was given for it. */
  async function withIds(given: Row): Promise<Row> {
    const ids: Row = { ...given };
    let scope: Organization[] | undefined;
    const known = async (kind: string | undefined, value: string): Promise<unknown> => {
      if (kind === "companies") {
        const { item } = await look.organization(value);
        scope = [item];
        return item.id;
      }
      if (UUID.test(value)) return value;
      scope ??= await look.scope(undefined);
      if (kind === "agents") return (await look.agent(scope, value)).item.agent.id;
      if (kind === "projects") return (await look.project(scope, value)).item.project.id;
      if (kind === "goals") return (await look.goal(scope, value)).item.goal.id;
      if (kind === "issues") return (await look.task(scope, value)).item.task.id;
      return undefined;
    };
    const parts = [...template];
    for (const index of template.keys()) {
      const parameter = parameterAt(template, index), value = parameter && text(ids[parameter]);
      if (!parameter || !value) continue;
      const id = await known(template[index - 1], value) ?? (makes(index + 1) ? value : await inList(parts, index + 1, parameter, value));
      ids[parameter] = id;
      parts[index] = encodeURIComponent(String(id));
    }
    // After the path, whose organization is where these are looked up.
    for (const [name, kind] of Object.entries(QUERY_KINDS)) {
      const value = template.includes(`{${name}}`) ? null : text(ids[name]);
      if (value) ids[name] = await known(kind, value);
    }
    return ids;
  }

  /** The id of something the operator named that only a list holds, such as a label or a secret. */
  async function inList(parts: string[], end: number, parameter: string, value: string): Promise<unknown> {
    const all = await others(parts, end);
    if (!all || all.some((thing) => isCalled(thing, value))) return value;
    const kind = template[end - 2]!.replace(/-/g, " ").replace(/ies$/, "y").replace(/s$/, "");
    const isId = /(^i|I)d$/.test(parameter) && !readable.has(bare(template.slice(0, end).join("/")));
    if (!isId && !all.some((thing) => closeness(value, nameOf(thing) ?? "") !== null)) return value;
    const { item } = look.noted(pickOne(all, (thing) => [nameOf(thing)], value, kind, (thing) => nameOf(thing) ?? String(thing.id)), value, (thing) => `the ${kind} ${nameOf(thing)}`);
    return item[parameter] ?? item.id;
  }

  /**
   * What the request is about, in the names people use, such as "Website in Acme".
   * What nothing gives a name for appears with its id. The operator must never
   * be asked about something that is not there, so that is a `ToolProblem`.
   */
  async function subject(path: string): Promise<string | null> {
    const parts = path.split("/");
    const names: string[] = [];
    let organization: string | null = null;
    for (let end = parts.length; end > 2; end--) {
      const parameter = parameterAt(template, end - 1);
      if (!parameter) continue;
      const value = decodeURIComponent(parts[end - 1]!);
      const place = bare(template.slice(0, end).join("/"));
      if (place === "/companies/{}") {
        organization = (await look.organization(value)).item.name;
        continue;
      }
      let thing: Row | null = null;
      if (readable.has(place)) {
        const answer = await get(parts.slice(0, end).join("/"));
        if (answer.status < 400) thing = record(answer.body);
        else if (!REFUSALS.has(answer.status) && !makes(end)) {
          throw new ToolProblem(`Nothing was asked or done: there is no ${parameter} "${value}". Look up the right one first.`);
        }
      } else thing = (await others(parts, end))?.find((candidate) => isCalled(candidate, value)) ?? null;
      if (thing?.companyId) organization ??= (await look.organizations().catch(() => [])).find((candidate) => candidate.id === thing.companyId)?.name ?? null;
      names.push((thing && nameOf(thing)) ?? (UUID.test(value) ? `${parameter} ${value}` : value));
    }
    if (!names.length) return organization;
    return `${names.join(" of ")}${organization ? ` in ${organization}` : ""}`;
  }

  return { withIds, subject };
}
