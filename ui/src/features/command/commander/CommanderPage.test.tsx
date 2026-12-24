// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommanderExchange, CommanderFile, CommanderFileId, CommanderState } from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../preferences";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY = { id: "company-1", name: "Acme", issuePrefix: "ACM", status: "active" };
const company = vi.hoisted(() => ({ companies: [] as unknown[] }));
const breadcrumbs = vi.hoisted(() => ({ set: vi.fn() }));
const api = vi.hoisted(() => ({
  state: vi.fn(), files: vi.fn(), updateFile: vi.fn(), restoreFile: vi.fn(), fileVersions: vi.fn(), fileVersion: vi.fn(),
  updateSettings: vi.fn(), conversation: vi.fn(), startFresh: vi.fn(),
}));

vi.mock("@/api/commander", () => ({ commanderApi: api }));
vi.mock("@/context/CompanyContext", () => {
  const value = () => ({ companies: company.companies, selectedCompany: company.companies[0] ?? null, selectedCompanyId: (company.companies[0] as { id?: string } | undefined)?.id ?? null, loading: false });
  return { useCompany: value, useOptionalCompany: value };
});
vi.mock("@/context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: breadcrumbs.set }) }));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false }) }));
vi.mock("../hud/TopBar", () => ({
  TopBar: () => <div data-top-bar />,
  interfaceSettingsPath: (hasCompany: boolean) => hasCompany ? "/company/settings/interface" : "/instance/settings/interface",
}));
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: string }) => <div data-markdown>{children}</div> }));
vi.mock("@/components/host-login/HostLoginCard", () => ({ HostLoginCard: () => <div data-host-login /> }));
vi.mock("@/components/host-login/useHostAiLogin", () => ({ useHostAiLogin: () => ({}), useHostAiLoginSupported: () => true }));

const { CommanderPage } = await import("./CommanderPage");
const { setDraft } = await import("./drafts");

const file = (id: CommanderFileId, content: string, patch: Partial<CommanderFile> = {}): CommanderFile => ({
  id, path: { "soul-wisp": "wisp/SOUL.md", "soul-ultron": "ultron/SOUL.md", agents: "AGENTS.md", memory: "MEMORY.md" }[id], content,
  hash: `${id}-1`, isOriginal: false, updatedAt: "2026-12-20T10:00:00.000Z", ...patch,
});
const FILES = () => ({
  folder: "C:\\WispOS\\commander",
  files: [file("soul-wisp", "# Wisp"), file("soul-ultron", "# Ultron"), file("agents", "# The commander"), file("memory", "# Memory", { isOriginal: true, updatedAt: null })],
});
const STATE = (patch: Partial<CommanderState> = {}): CommanderState => ({
  unavailable: null,
  settings: { engine: "claude", level: "balanced" },
  engines: [
    { engine: "claude", name: "Claude", installed: true, models: { quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" } },
    { engine: "codex", name: "Codex", installed: false, models: { quick: "GPT-5.5 mini", balanced: "GPT-5.5", thorough: "GPT-5.5 high" } },
  ],
  open: [], confirmations: [], ...patch,
});
const ORIGINALS = { agents: "AGENTS.md", memory: "MEMORY.md", "soul-wisp": "wisp/SOUL.md", "soul-ultron": "ultron/SOUL.md" } as const;
const original = (id: CommanderFileId) =>
  readFileSync(join(__dirname, "../../../../../server/src/onboarding-assets/commander", ORIGINALS[id as keyof typeof ORIGINALS]), "utf8");
const exchange = (id: string, question: string, patch: Partial<CommanderExchange> = {}): CommanderExchange => ({
  id, persona: "wisp", question, answer: `Answer to ${question}`, status: "done", steps: [], confirmations: [], failure: null, companyId: null,
  startedAt: "2026-12-20T10:00:00.000Z", finishedAt: "2026-12-20T10:00:05.000Z", ...patch,
});

let root: Root;
let container: HTMLDivElement;
let where = "";
let opened = 0;

function Where() {
  const location = useLocation();
  where = location.pathname + location.hash;
  return null;
}

async function settle() {
  await act(async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function open(at: string, { standalone = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter key={++opened} initialEntries={[at]}>
          <Where />
          <Routes>
            <Route path="/instance/commander" element={<CommanderPage standalone />} />
            <Route path="/:companyPrefix/commander" element={<CommanderPage standalone={standalone} />} />
            <Route path="*" element={<p>Elsewhere</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

const editor = (label: string) => container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
const button = (name: string, scope: ParentNode = document.body) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === name);
const text = () => document.body.textContent ?? "";

async function type(label: string, value: string) {
  const area = editor(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(element: Element | undefined) {
  expect(element).toBeDefined();
  await act(async () => { (element as HTMLElement).click(); });
  await settle();
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  company.companies = [COMPANY];
  updateCommandPreferences({ ...DEFAULT_COMMAND_PREFERENCES, persona: "wisp" });
  for (const fn of Object.values(api)) fn.mockReset();
  api.state.mockResolvedValue(STATE());
  api.files.mockResolvedValue(FILES());
  api.fileVersions.mockResolvedValue([]);
  api.conversation.mockResolvedValue({ exchanges: [], more: false });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  for (const { id } of FILES().files) setDraft(id, undefined);
});

describe("the commander's page", () => {
  it("says who this is and leads to Interface & voice for the choice of persona", async () => {
    updateCommandPreferences({ persona: "ultron" });
    await open("/ACM/commander");
    expect(container.querySelector("h1")?.textContent).toBe("Ultron");
    expect(breadcrumbs.set).toHaveBeenLastCalledWith([{ label: "Commander" }]);
    expect(text()).toContain("Commander of all your organizations, above every CEO");
    expect(container.querySelector('a[href="/ACM/company/settings/interface"]')).not.toBeNull();
    expect(text()).not.toMatch(/delete/i);
  });

  it("shows the soul in use first, and the other persona's soul on request", async () => {
    updateCommandPreferences({ persona: "ultron" });
    await open("/ACM/commander#soul");
    const choices = [...container.querySelectorAll('[aria-label="Whose soul"] button')].map((element) => element.textContent);
    expect(choices).toEqual(["Ultron, in use now", "Wisp"]);
    expect(editor("Ultron's soul").value).toBe("# Ultron");
    await click(button("Wisp", container.querySelector('[aria-label="Whose soul"]')!));
    expect(editor("Wisp's soul").value).toBe("# Wisp");
  });

  it("leads each address to its part", async () => {
    await open("/ACM/commander#memory");
    expect(editor("Memory").value).toBe("# Memory");
    expect(text()).toContain("Wisp and Ultron share one memory");
    expect(text()).toContain("C:\\WispOS\\commander");
    await open("/ACM/commander#thinking");
    expect(text()).toContain("How long it thinks");
  });

  it("saves an edit with the hash it was based on, shows the footer only while unsaved, and says when it counts", async () => {
    api.updateFile.mockImplementation(async (id: CommanderFileId, input: { content: string }) => file(id, input.content, { hash: "agents-2" }));
    await open("/ACM/commander#instructions");
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).toBeNull();
    await type("Instructions", "# The commander\nBe brief.");
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).not.toBeNull();
    await click(button("Save changes"));
    expect(api.updateFile).toHaveBeenCalledWith("agents", { content: "# The commander\nBe brief.", baseHash: "agents-1" });
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).toBeNull();
    expect(text()).toContain("Saved. It counts from the next question on.");
    expect(editor("Instructions").value).toBe("# The commander\nBe brief.");
  });

  it("saves with Ctrl+S, and typing back to the saved text leaves nothing unsaved", async () => {
    api.updateFile.mockImplementation(async (id: CommanderFileId, input: { content: string }) => file(id, input.content, { hash: "memory-2" }));
    await open("/ACM/commander#memory");
    await type("Memory", "# Memory\n- Mornings start at eight.");
    await type("Memory", "# Memory");
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).toBeNull();
    await type("Memory", "# Memory\n- Mornings start at eight.");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true })); });
    await settle();
    expect(api.updateFile).toHaveBeenCalledWith("memory", { content: "# Memory\n- Mornings start at eight.", baseHash: "memory-1" });
  });

  it("shows when the file changed meanwhile, and lets the person keep theirs or take the other", async () => {
    const theirs = file("agents", "# Changed in an editor", { hash: "agents-9" });
    api.updateFile.mockRejectedValueOnce(new ApiError("The file was changed in the meantime.", 409, { error: "The file was changed in the meantime.", file: theirs }));
    api.updateFile.mockImplementationOnce(async (id: CommanderFileId, input: { content: string }) => file(id, input.content, { hash: "agents-10" }));
    await open("/ACM/commander#instructions");
    await type("Instructions", "# Mine");
    await click(button("Save changes"));
    expect(text()).toContain("AGENTS.md was changed while you were editing it.");
    expect(text()).toContain("# Changed in an editor");
    // Until a version is chosen, a plain save is not offered: it would only meet the same conflict again.
    expect(button("Save changes")).toBeUndefined();
    expect(button("Discard")).toBeUndefined();
    expect(text()).toContain("Not saved yet. Choose a version above.");
    await click(button("Keep mine"));
    expect(api.updateFile).toHaveBeenLastCalledWith("agents", { content: "# Mine", baseHash: "agents-9" });
    expect(text()).not.toContain("was changed while you were editing it");

    api.updateFile.mockRejectedValueOnce(new ApiError("The file was changed in the meantime.", 409, { error: "The file was changed in the meantime.", file: theirs }));
    await type("Instructions", "# Mine again");
    await click(button("Save changes"));
    await click(button("Take the other version"));
    expect(editor("Instructions").value).toBe("# Changed in an editor");
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).toBeNull();
  });

  it.each(Object.keys(ORIGINALS) as CommanderFileId[])("saves the original %s with one typed word as the only difference", async (id) => {
    const words = original(id);
    const lines = words.split("\n");
    const at = lines.findIndex((line) => line.startsWith("- ") || line.startsWith("Wisp") || line.length > 20);
    const typed = [...lines.slice(0, at), `${lines[at]} Friday`, ...lines.slice(at + 1)].join("\n");
    api.files.mockResolvedValue({ ...FILES(), files: FILES().files.map((other) => other.id === id ? file(id, words) : other) });
    api.updateFile.mockImplementation(async (fileId: CommanderFileId, input: { content: string }) => file(fileId, input.content, { hash: `${id}-2` }));
    await open(`/ACM/commander#${id === "agents" ? "instructions" : id === "memory" ? "memory" : "soul"}`);
    const label = { agents: "Instructions", memory: "Memory", "soul-wisp": "Wisp's soul", "soul-ultron": "Ultron's soul" }[id];
    if (id === "soul-ultron") await click(button("Ultron", container.querySelector('[aria-label="Whose soul"]')!));
    expect(editor(label).value).toBe(words);
    expect(editor(label).getAttribute("spellcheck")).toBe("false");
    await type(label, typed);
    await click(button("Save changes"));
    expect(api.updateFile).toHaveBeenCalledWith(id, { content: typed, baseHash: `${id}-1` });
    expect(words.match(/^- /gm)?.length ?? 0).toBe(typed.match(/^- /gm)?.length ?? 0);
  });

  it("keeps the line endings a file came with, also where they are mixed", async () => {
    // A text area hands back every line break as \n, whatever the file had.
    const words = original("agents").replace(/\n/g, "\r\n").replace("\r\n\r\n## ", "\n\n## ");
    api.files.mockResolvedValue({ ...FILES(), files: FILES().files.map((other) => other.id === "agents" ? file("agents", words) : other) });
    api.updateFile.mockImplementation(async (id: CommanderFileId, input: { content: string }) => file(id, input.content, { hash: "agents-2" }));
    await open("/ACM/commander#instructions");
    const plain = words.replace(/\r\n/g, "\n");
    await type("Instructions", plain);
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).toBeNull();
    await type("Instructions", `${plain}Ada keeps the books.\nAnd the keys.`);
    await click(button("Save changes"));
    expect(api.updateFile).toHaveBeenCalledWith("agents", { content: `${words}Ada keeps the books.\r\nAnd the keys.`, baseHash: "agents-1" });
  });

  it("shows a refusal in place and keeps what was typed", async () => {
    api.updateFile.mockRejectedValue(new ApiError("MEMORY.md cannot be blank.", 422, { error: "MEMORY.md cannot be blank." }));
    await open("/ACM/commander#memory");
    await type("Memory", " ");
    await click(button("Save changes"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("MEMORY.md cannot be blank. Your changes are still here.");
    expect(editor("Memory").value).toBe(" ");
  });

  it("lists earlier versions by who made them, shows one, and restores it", async () => {
    api.fileVersions.mockResolvedValue([
      { id: "v4", savedAt: "2026-12-20T10:00:00.000Z", bytes: 2048, source: "commander" },
      { id: "v3", savedAt: "2026-12-19T10:00:00.000Z", bytes: 1900, source: "disk" },
      { id: "v2", savedAt: "2026-12-18T10:00:00.000Z", bytes: 1800, source: "editor" },
      { id: "v1", savedAt: "2026-12-01T10:00:00.000Z", bytes: 1500, source: "original" },
    ]);
    api.fileVersion.mockResolvedValue({ content: "# Older words" });
    api.restoreFile.mockResolvedValue(file("agents", "# Older words", { hash: "agents-3" }));
    await open("/ACM/commander#instructions");
    await click(button("Earlier versions"));
    const rows = [...container.querySelectorAll('[aria-label="Earlier versions of AGENTS.md"] li')].map((row) => row.textContent ?? "");
    expect(rows.map((row) => row.split(" · ")[0])).toEqual(["Written by Wisp", "Edited on this computer", "You", "Original"]);
    expect(rows[0]).toContain("2 KB");
    await click(button("Look"));
    expect(text()).toContain("# Older words");
    await click(button("Restore", container.querySelectorAll('[aria-label="Earlier versions of AGENTS.md"] li')[2]!));
    expect(api.restoreFile).toHaveBeenCalledWith("agents", { version: "v2", baseHash: "agents-1" });
    expect(editor("Instructions").value).toBe("# Older words");
    expect(text()).toContain("Restored. It counts from the next question on.");
  });

  it("restores the original only after a confirmation", async () => {
    api.restoreFile.mockResolvedValue(file("agents", "# The original", { hash: "agents-0", isOriginal: true }));
    await open("/ACM/commander#instructions");
    await click(button("Restore the original"));
    expect(api.restoreFile).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Restore the original text?");
    await click(button("Restore", document.querySelector('[role="alertdialog"]')!));
    expect(api.restoreFile).toHaveBeenCalledWith("agents", { version: "original", baseHash: "agents-1" });
    expect(button("Restore the original")).toBeUndefined();
  });

  it("keeps unsaved text while another page is open, and asks before the window closes with it", async () => {
    const closing = () => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      return unload.defaultPrevented;
    };
    api.updateFile.mockImplementation(async (id: CommanderFileId, input: { content: string }) => file(id, input.content, { hash: "agents-2" }));
    await open("/ACM/commander#instructions");
    expect(closing()).toBe(false);
    await type("Instructions", "# Unsaved");
    await click(container.querySelector('a[href="/ACM/company/settings/interface"]')!);
    expect(where).toBe("/ACM/company/settings/interface");
    expect(text()).toContain("Elsewhere");
    expect(closing()).toBe(true);

    await open("/ACM/commander#instructions");
    expect(editor("Instructions").value).toBe("# Unsaved");
    await click(button("Save changes"));
    expect(api.updateFile).toHaveBeenCalledWith("agents", { content: "# Unsaved", baseHash: "agents-1" });
    expect(closing()).toBe(false);
  });

  it("does not let a save that finishes late drop what was typed after coming back", async () => {
    let finish = (_file: CommanderFile) => {};
    api.updateFile.mockReturnValueOnce(new Promise<CommanderFile>((resolve) => { finish = resolve; }));
    await open("/ACM/commander#instructions");
    await type("Instructions", "# First");
    await click(button("Save changes"));
    await click(container.querySelector('a[href="/ACM/company/settings/interface"]')!);
    await open("/ACM/commander#instructions");
    await type("Instructions", "# First and more");
    await act(async () => { finish(file("agents", "# First", { hash: "agents-2" })); });
    await settle();
    expect(editor("Instructions").value).toBe("# First and more");
    expect(container.querySelector('footer[aria-label="Unsaved changes"]')).not.toBeNull();
  });

  it("changes engine and level at once, names the model of each level, and says when a program is missing", async () => {
    api.updateSettings.mockResolvedValue({ engine: "claude", level: "thorough" });
    await open("/ACM/commander#thinking");
    const codex = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((element) => element.textContent?.includes("Codex"))!;
    expect(codex.disabled).toBe(true);
    expect(codex.textContent).toContain("Codex is not on this computer");
    const thorough = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((element) => element.textContent?.startsWith("Thorough"))!;
    expect(thorough.textContent).toContain("Opus 5.5");
    await click(thorough);
    expect(api.updateSettings).toHaveBeenCalledWith({ level: "thorough" });
    expect(thorough.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector("[data-host-login]")).not.toBeNull();
  });

  it("tells what to run in a terminal for the sign-in when there is no organization to reach it through", async () => {
    company.companies = [];
    await open("/instance/commander#thinking");
    expect(container.querySelector("[data-host-login]")).toBeNull();
    expect(text()).toContain("open a terminal on this computer, run claude and type /login");
  });

  it("says why there is nothing to see where the commander does not exist", async () => {
    api.state.mockResolvedValue(STATE({ unavailable: "not_local" }));
    await open("/ACM/commander#memory");
    expect(text()).toContain("Wisp only works on the computer WispOS runs on");
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(api.files).not.toHaveBeenCalled();
  });

  it("shows what was said, newest first, older on request, and starts fresh", async () => {
    api.conversation.mockResolvedValueOnce({
      exchanges: [
        exchange("e2", "Pause the designer", {
          steps: [{ id: "s1", label: "Reading the agents of Acme", status: "done" }],
          confirmations: [{ id: "c1", action: "Delete the project Website in Acme?", detail: null, dangerous: true, decision: "refused" }],
        }),
        exchange("e1", "What needs me?", { status: "failed", answer: "", failure: { code: "signed_out", engine: "claude", message: "Claude is signed out on this computer.", retryAt: null } }),
      ],
      more: true,
    });
    api.conversation.mockResolvedValueOnce({ exchanges: [exchange("e0", "Good morning")], more: false });
    api.startFresh.mockResolvedValue(undefined);
    await open("/ACM/commander#conversation");
    const items = () => [...container.querySelectorAll('[aria-label="Conversation, newest first"] > li')].map((item) => item.textContent ?? "");
    expect(items()).toHaveLength(2);
    expect(items()[0]).toContain("Pause the designer");
    expect(items()[0]).toContain("Reading the agents of Acme");
    expect(items()[0]).toContain("Delete the project Website in Acme? You said no.");
    expect(items()[1]).toContain("Claude is signed out on this computer.");
    await click(button("Show older"));
    expect(api.conversation).toHaveBeenLastCalledWith({ before: "e1", limit: 20 });
    expect(items()[2]).toContain("Good morning");
    expect(button("Show older")).toBeUndefined();
    await click(button("Start fresh"));
    expect(api.startFresh).toHaveBeenCalled();
    expect(text()).toContain("The next question begins a new conversation.");
  });

  it("says so when nothing has been said yet", async () => {
    await open("/ACM/commander#conversation");
    expect(text()).toContain("Nothing has been said yet.");
  });

  it("stands alone without an organization, and moves into one once there is one", async () => {
    company.companies = [];
    await open("/instance/commander#soul");
    expect(container.querySelector("h1")?.textContent).toBe("Wisp");
    company.companies = [COMPANY];
    await open("/instance/commander#memory");
    expect(where).toBe("/ACM/commander#memory");
  });
});
