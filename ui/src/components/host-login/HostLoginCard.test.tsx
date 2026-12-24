// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostLoginCard } from "./HostLoginCard";
import type { HostAiLogin } from "./useHostAiLogin";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function status(overrides: Omit<Partial<HostAiLoginStatus>, "signIn"> & { signIn?: Partial<HostAiLoginStatus["signIn"]> } = {}): HostAiLoginStatus {
  const { signIn, ...rest } = overrides;
  return {
    adapterType: "claude_local",
    signedIn: true,
    method: "subscription",
    account: "owner@example.test",
    plan: "Max",
    error: null,
    ...rest,
    signIn: { state: "idle", url: null, acceptsCode: false, error: null, ...signIn },
  };
}

function login(overrides: Partial<HostAiLogin> = {}): HostAiLogin {
  const current = overrides.status === undefined && !("status" in overrides) ? status() : overrides.status;
  return {
    status: current,
    signedIn: current?.signedIn === true && current.signIn.state !== "running",
    signedInHere: false,
    checking: false,
    busy: false,
    startingAdapter: null,
    starting: false,
    rechecking: false,
    error: null,
    signIn: vi.fn(),
    submitCode: vi.fn(),
    cancel: vi.fn(),
    recheck: vi.fn(),
    ...overrides,
  };
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

function render(value: HostAiLogin, props: { refused?: boolean; disabled?: boolean } = {}) {
  flushSync(() => root.render(<HostLoginCard adapterType="claude_local" login={value} {...props} />));
}

function button(label: string) {
  return Array.from(host.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === label);
}

const liveRegion = () => host.querySelector<HTMLElement>('p[role="status"].sr-only');

describe("HostLoginCard", () => {
  it("shows who is signed in, keeps a long address on one line with the full text on hover, and announces it", () => {
    const account = `${"a".repeat(120)}@example.test`;
    render(login({ status: status({ account }) }));

    const line = Array.from(host.querySelectorAll("p")).find((p) => p.textContent === account)!;
    expect(line.className).toContain("truncate");
    expect(line.title).toBe(account);
    expect(host.textContent).toContain("Max plan");
    expect(liveRegion()?.textContent).toBe(`Claude is signed in on this PC as ${account}.`);
  });

  it("announces an account change once, in the same live region", () => {
    render(login());
    const region = liveRegion();
    render(login({ status: status({ account: "someone-else@example.test" }) }));
    expect(liveRegion()).toBe(region);
    expect(region?.textContent).toBe("Claude is signed in on this PC as someone-else@example.test.");
    expect(host.querySelectorAll('[role="status"]').length).toBe(1);
  });

  it("asks before replacing the account and moves keyboard focus to the next control", () => {
    render(login());
    const change = button("Use a different account")!;
    change.focus();
    flushSync(() => change.click());
    expect(host.textContent).toContain("replaces this account for Claude everywhere on this PC");
    expect(document.activeElement?.textContent?.trim()).toBe("Sign in");

    flushSync(() => button("Keep this account")!.click());
    expect(document.activeElement?.textContent?.trim()).toBe("Use a different account");
  });

  it("does not take focus when nothing in the card had it", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    render(login({ status: status({ signedIn: false, account: null }) }));
    render(login({ status: status({ signedIn: false, signIn: { state: "running" } }) }));
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("takes a pasted code while the browser sign-in runs and offers the page and a named cancel", () => {
    const value = login({ status: status({ signedIn: false, signIn: { state: "running", url: "https://claude.ai/oauth?x=1", acceptsCode: true } }) });
    render(value);

    expect(liveRegion()?.textContent).toContain("finish signing in to Claude");
    const link = host.querySelector<HTMLAnchorElement>('a[href="https://claude.ai/oauth?x=1"]')!;
    expect(link.target).toBe("_blank");
    expect(link.relList.contains("noopener")).toBe(true);

    const field = host.querySelector<HTMLInputElement>('input[aria-label="Claude sign-in code"]')!;
    expect(field.type).toBe("password");
    expect(button("Submit code")?.disabled).toBe(true);
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "  code-123  ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    flushSync(() => button("Submit code")!.click());
    expect(value.submitCode).toHaveBeenCalledWith("code-123");

    flushSync(() => button("Cancel sign-in")!.click());
    expect(value.cancel).toHaveBeenCalledOnce();
  });

  it("keeps a failed sign-in's reason on screen", () => {
    render(login({ status: status({ signedIn: false, account: null, signIn: { state: "failed", error: "Couldn't log in: invalid code" } }) }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't log in: invalid code");
    expect(button("Sign in")).toBeDefined();
  });

  it("shows why the state is unknown and lets the person check again", () => {
    const value = login({ status: status({ signedIn: null, account: null, error: "Claude Code isn’t installed on this PC." }) });
    render(value);
    expect(host.textContent).toContain("Claude Code isn’t installed on this PC.");
    flushSync(() => button("Check again")!.click());
    expect(value.recheck).toHaveBeenCalledOnce();
  });

  it("lets the person check again after signing in elsewhere, and shows that it is checking", () => {
    const signedOut = status({ signedIn: false, account: null, plan: null });
    const value = login({ status: signedOut });
    render(value);
    flushSync(() => button("Check again")!.click());
    expect(value.recheck).toHaveBeenCalledOnce();

    for (const current of [signedOut, status({ signedIn: null, account: null, error: "Claude Code did not answer." })]) {
      render(login({ status: current, rechecking: true }));
      expect(button("Checking…")?.disabled).toBe(true);
      expect(liveRegion()?.textContent).toBe("Checking the Claude sign-in on this PC again.");
    }
  });

  it("shows that the sign-in page is on its way and lets the person cancel", () => {
    const value = login({ status: status({ signedIn: false, account: null }), busy: true, starting: true, startingAdapter: "claude_local" });
    render(value);
    expect(host.textContent).toContain("Opening the sign-in page…");
    expect(liveRegion()?.textContent).toBe("Opening the Claude sign-in page.");
    flushSync(() => button("Cancel sign-in")!.click());
    expect(value.cancel).toHaveBeenCalledOnce();
  });

  it("shows a server error over the last known state", () => {
    render(login({ error: "WispOS could not reach its server." }));
    expect(host.textContent).toContain("owner@example.test");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("WispOS could not reach its server.");
  });

  it("disables its controls while the host is busy", () => {
    render(login(), { disabled: true });
    expect(button("Use a different account")?.disabled).toBe(true);
  });

  it("asks for a fresh sign-in when the provider refused the current one", () => {
    const value = login();
    render(value, { refused: true });
    expect(host.textContent).toContain("turned the last request away");
    flushSync(() => button("Sign in again")!.click());
    expect(value.signIn).toHaveBeenCalledOnce();
  });
});
