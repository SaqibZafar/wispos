import { afterEach, expect, it } from "vitest";
import { startWindowsProcessTree, waitForWindowsPidExit } from "./test-support/windows-process-tree.js";
import {
  killWindowsProcessTree,
  quoteWindowsCmdCommandLine,
  WINDOWS_MAX_WORKING_FOLDER_LENGTH,
  windowsWorkingFolderError,
} from "./windows-process.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

it("names the Windows working folder limit only on Windows", () => {
  const atLimit = `C:\\${"a".repeat(WINDOWS_MAX_WORKING_FOLDER_LENGTH - 3)}`;
  expect(windowsWorkingFolderError(atLimit, "win32")).toBeNull();
  expect(windowsWorkingFolderError(`${atLimit}\\`, "win32")).toBeNull();
  const tooLong = `${atLimit}b`;
  expect(windowsWorkingFolderError(tooLong, "win32")?.message).toContain(`longer than ${WINDOWS_MAX_WORKING_FOLDER_LENGTH} characters`);
  expect(windowsWorkingFolderError(`/${"a".repeat(400)}`, "linux")).toBeNull();
});

it("quotes cmd.exe arguments so each one reaches the program unchanged", () => {
  expect(quoteWindowsCmdCommandLine("C:\\tools\\run.exe", ["a b", ""])).toBe('C:\\tools\\run.exe ^"a^ b^" ^"^"');
  expect(quoteWindowsCmdCommandLine("C:\\npm\\codex.cmd", ["a&b"])).toBe('C:\\npm\\codex.cmd ^^^"a^^^&b^^^"');
  expect(quoteWindowsCmdCommandLine("C:\\x\\node_modules\\.bin\\agent.cmd", ["a&b"])).toBe(
    'C:\\x\\node_modules\\.bin\\agent.cmd ^^^"a^^^&b^^^"',
  );
});

it.skipIf(process.platform !== "win32")("ends cmd.exe and every program it started", async () => {
  const tree = await startWindowsProcessTree();
  cleanups.push(tree.cleanup);
  const exited = new Promise((resolve) => tree.wrapper.once("exit", resolve));
  expect(await killWindowsProcessTree(tree.wrapper.pid!)).toBe(true);
  await exited;
  expect(await waitForWindowsPidExit(tree.grandchildPid, 5_000)).toBe(true);
});
