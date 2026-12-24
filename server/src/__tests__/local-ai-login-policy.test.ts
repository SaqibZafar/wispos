import { describe, expect, it } from "vitest";
import { supportsHostAiLogin, supportsHostedGoogleAiLogin, supportsLocalAiLogin } from "../services/local-ai-login-policy.js";
describe("server-host subscription login policy", () => {
  it("permits private self-hosted instances and explicit trusted hosts", () => {
    expect(supportsLocalAiLogin({ deploymentMode: "local_trusted", deploymentExposure: "private" })).toBe(true);
    expect(supportsLocalAiLogin({ deploymentMode: "authenticated", deploymentExposure: "private" })).toBe(true);
    expect(supportsLocalAiLogin({ deploymentMode: "authenticated", deploymentExposure: "public", trustedLocalStdioRuntimeHost: "trusted-host" })).toBe(true);
    expect(supportsLocalAiLogin({ deploymentMode: "authenticated", deploymentExposure: "public", trustedLocalStdioRuntimeHost: "" })).toBe(false);
  });

  it("permits hosted Google Antigravity sign-in even on authenticated public deployments", () => {
    expect(supportsHostedGoogleAiLogin({ deploymentMode: "authenticated", deploymentExposure: "public", trustedLocalStdioRuntimeHost: "" })).toBe(true);
    expect(supportsHostedGoogleAiLogin({ deploymentMode: "local_trusted", deploymentExposure: "private" })).toBe(true);
  });

  it("uses the PC's own CLI sign-ins only for a trusted local board on native Windows", () => {
    expect(supportsHostAiLogin({ deploymentMode: "local_trusted", platform: "win32" })).toBe(true);
    expect(supportsHostAiLogin({ deploymentMode: "authenticated", platform: "win32" })).toBe(false);
    expect(supportsHostAiLogin({ deploymentMode: "local_trusted", platform: "linux" })).toBe(false);
    expect(supportsHostAiLogin({ deploymentMode: "local_trusted", platform: "darwin" })).toBe(false);
  });
});
