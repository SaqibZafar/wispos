import { execFile } from "node:child_process";
import path from "node:path";

// The system names Windows programs need to start. Without SystemRoot,
// PowerShell cannot load (8009001d), node aborts seeding its CSPRNG and curl
// cannot connect; npm, gh and PowerShell modules also need their folders.
export const WINDOWS_SYSTEM_ENV_KEYS: readonly string[] = [
  "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ALLUSERSPROFILE", "PUBLIC", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
  "COMMONPROGRAMFILES", "PSMODULEPATH", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
];

// CreateProcess refuses a working folder that no longer fits MAX_PATH once it
// appends a backslash. Node then reports ENOENT, and the child's piped stdio
// raises an uncaught "read ENOTCONN" that ends the whole server, so callers
// must check before they start the process.
export const WINDOWS_MAX_WORKING_FOLDER_LENGTH = 258;
export const WINDOWS_WORKING_FOLDER_TOO_LONG_CODE = "WINDOWS_WORKING_FOLDER_TOO_LONG";

export function windowsWorkingFolderError(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): Error | null {
  if (platform !== "win32") return null;
  const folder = path.win32.resolve(cwd);
  if (folder.length <= WINDOWS_MAX_WORKING_FOLDER_LENGTH) return null;
  return Object.assign(new Error(
    `The working folder is ${folder.length} characters long, and Windows cannot start a program in a folder longer than ${WINDOWS_MAX_WORKING_FOLDER_LENGTH} characters. Use a shorter folder: "${folder}"`,
  ), { code: WINDOWS_WORKING_FOLDER_TOO_LONG_CODE });
}

export function assertWindowsWorkingFolderLength(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const error = windowsWorkingFolderError(cwd, platform);
  if (error) throw error;
}

/**
 * Windows refuses file symlinks unless Developer Mode is on. Codex's sign-in
 * file must stay a link, never a copy: its refresh token rotates, and a stale
 * copy signs the person out of their own Codex.
 */
export function windowsSymlinkPermissionError(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): Error | null {
  if (platform !== "win32" || (error as NodeJS.ErrnoException | null)?.code !== "EPERM") return null;
  return new Error(
    "Windows did not allow WispOS to link Codex's sign-in file (auth.json). WispOS links it instead of copying it, because a copy would sign you out of Codex at its next refresh. Turn on Developer Mode in Windows Settings (System > For developers), then run the agent again.",
    { cause: error },
  );
}

/**
 * Ends a Windows process and every process it started. Killing only the pid
 * leaves claude.exe or codex.exe running under a cmd.exe wrapper, and a soft
 * taskkill does nothing to hidden console programs, so this always forces.
 * Resolves once taskkill has finished, true when it reported success.
 */
export function killWindowsProcessTree(pid: number): Promise<boolean> {
  const taskkill = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((resolve) => {
    execFile(taskkill, ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => resolve(!error));
  });
}

// The quoting acpx's buildAgentSpawnCommand uses for cmd.exe: quote each
// argument for the program, then caret-escape every cmd.exe metacharacter so
// cmd.exe sees no quoted regions it could misread. A .cmd or .bat file expands
// its arguments again (%*, %1), so their metacharacters need a second escape,
// wherever the file lives. Spawn the result as `cmd.exe /d /s /c "<line>"`
// with windowsVerbatimArguments.
const CMD_META_CHAR_RE = /([()\][%!^"`<>&|;, *?])/gu;
const CMD_SCRIPT_RE = /\.(cmd|bat)$/iu;

function escapeBackslashesForQuoting(value: string): string {
  let result = "";
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    result += "\\".repeat(char === "\"" ? backslashes * 2 + 1 : backslashes) + char;
    backslashes = 0;
  }
  return result + "\\".repeat(backslashes * 2);
}

export function quoteWindowsCmdCommandLine(command: string, args: readonly string[]): string {
  const doubleEscapeMeta = CMD_SCRIPT_RE.test(command);
  const escapeArgument = (value: string) => {
    const escaped = `"${escapeBackslashesForQuoting(value)}"`.replace(CMD_META_CHAR_RE, "^$1");
    return doubleEscapeMeta ? escaped.replace(CMD_META_CHAR_RE, "^$1") : escaped;
  };
  return [command.replace(CMD_META_CHAR_RE, "^$1"), ...args.map(escapeArgument)].join(" ");
}
