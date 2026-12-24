// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@paperclipai/shared";
import type { OrgNode } from "../api/agents";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY = { id: "company-1", name: "Acme", issuePrefix: "ACM" };

vi.mock("../context/CompanyContext", () => {
  const value = () => ({ selectedCompanyId: COMPANY.id, selectedCompany: COMPANY, companies: [COMPANY], loading: false });
  return { useCompany: value, useOptionalCompany: value };
});
vi.mock("../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: vi.fn() }) }));
vi.mock("@/hooks/useCloudInstance", () => ({ useCloudInstance: () => null }));
vi.mock("@/hooks/useHiddenSettings", () => ({ useHiddenSettings: () => ({ hidden: new Set(), loaded: true }) }));
vi.mock("@/hooks/useResourceMemberships", () => ({
  useResourceMemberships: () => ({ data: { starredAgentIds: [] } }),
  useResourceMembershipMutation: () => ({ mutate: vi.fn(), isPending: false, isError: false, variables: undefined }),
}));
vi.mock("@/components/AgentCharacter", () => ({ AgentCharacter: () => null }));
vi.mock("@/components/AgentAvatar", () => ({ AgentAvatar: () => null }));

const { OrgChart } = await import("./OrgChart");

const org = (id: string, reports: OrgNode[] = []): OrgNode => ({ id, name: id.toUpperCase(), role: id === "ceo" ? "ceo" : "engineer", status: "idle", reports });
const agentOf = (id: string) => ({ id, companyId: COMPANY.id, name: id.toUpperCase(), role: "engineer", status: "idle", adapterType: "claude_local", adapterConfig: {} }) as unknown as Agent;

let root: Root;
let container: HTMLDivElement;
let path = "";

function Where() {
  path = useLocation().pathname;
  return null;
}

function draw(tree: OrgNode[], props: { commanderName?: string | null; matchingAgentIds?: ReadonlySet<string> } = {}) {
  const ids = (nodes: OrgNode[]): string[] => nodes.flatMap((node) => [node.id, ...ids(node.reports)]);
  act(() => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/ACM/agents/all"]}>
          <Where />
          <Routes>
            <Route path="/:companyPrefix/*" element={<OrgChart embedded orgTree={tree} agents={ids(tree).map(agentOf)} {...props} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

const commander = () => container.querySelector<HTMLElement>("[data-commander]");
const card = (name: string) => [...container.querySelectorAll<HTMLElement>("[data-org-card]")].find((element) => element.textContent?.includes(name))!;

describe("the commander in the org chart", () => {
  beforeEach(() => {
    // The chart reads its card sizes from the token layer.
    for (const [name, value] of Object.entries({ "leader-width": 280, "leader-height": 368, "manager-width": 232, "manager-height": 320, "member-width": 192, "member-height": 116, gap: 32, "level-gap": 72, padding: 48, "sparse-padding": 80, "fit-zoom-max": 1.25, "sparse-fit-zoom-max": 1 })) {
      document.documentElement.style.setProperty(`--org-${name}`, String(value));
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("stands at the very top, above the CEO, as its own kind of card with a link to its page and nothing to remove", () => {
    draw([org("ceo", [org("cto"), org("staff")])], { commanderName: "Wisp" });
    const node = commander()!;
    expect(node.textContent).toContain("Wisp");
    expect(node.textContent).toContain("Commander of all organizations");
    expect(parseFloat(node.style.top)).toBeLessThan(parseFloat(card("CEO").style.top));
    expect(node.querySelector("button")).toBeNull();
    expect(container.querySelectorAll("path.org-reporting-edge")).toHaveLength(3);
    act(() => node.click());
    expect(path).toBe("/ACM/commander");
  });

  it("opens its page from the keyboard like the other cards", () => {
    draw([org("ceo")], { commanderName: "Ultron" });
    act(() => { commander()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(path).toBe("/ACM/commander");
  });

  it("stands over several roots, and alone over an organization without agents", () => {
    draw([org("ceo", [org("cto")]), org("independent")], { commanderName: "Wisp" });
    const top = parseFloat(commander()!.style.top);
    for (const name of ["CEO", "INDEPENDENT"]) expect(parseFloat(card(name).style.top)).toBeGreaterThan(top);
    draw([], { commanderName: "Wisp" });
    expect(container.querySelectorAll("[data-org-card]")).toHaveLength(1);
    expect(container.textContent).not.toContain("No organizational hierarchy defined");
  });

  it("stays clear while a search fades the agents that do not match", () => {
    draw([org("ceo", [org("cto")])], { commanderName: "Wisp", matchingAgentIds: new Set(["ceo"]) });
    expect(commander()!.dataset.filterMatch).not.toBe("false");
    expect(card("CTO").dataset.filterMatch).toBe("false");
    const edges = [...container.querySelectorAll<SVGPathElement>("path.org-reporting-edge")].map((edge) => edge.dataset.filterMatch).sort();
    expect(edges).toEqual(["false", "true"]);
  });

  it("is not drawn where there is no commander", () => {
    draw([org("ceo")], { commanderName: null });
    expect(commander()).toBeNull();
    expect(container.querySelectorAll("[data-org-card]")).toHaveLength(1);
  });
});
