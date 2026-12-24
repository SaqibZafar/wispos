// Agents inherit the server's PATH. A paperclipai command found there runs this
// checkout's CLI, so agents never let npx fetch the upstream package instead.
const fs = require("node:fs");
const path = require("node:path");

function cliCommand(root, nodePath) {
  return [nodePath, path.join(root, "cli", "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "cli", "src", "index.ts")];
}

// Inside double quotes cmd.exe still expands %NAME%.
const cmdQuote = value => `"${value.replace(/%/g, "%%")}"`;
const shQuote = value => `'${value.replace(/\\/g, "/").replace(/'/g, `'\\''`)}'`;

/** paperclipai.cmd serves cmd.exe and PowerShell; the extensionless script serves Git Bash. */
function writeAgentShims(dir, root, nodePath) {
  const command = cliCommand(root, nodePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "paperclipai.cmd"), `@echo off\r\n${command.map(cmdQuote).join(" ")} %*\r\n`);
  fs.writeFileSync(path.join(dir, "paperclipai"), `#!/bin/sh\nexec ${command.map(shQuote).join(" ")} "$@"\n`, { mode: 0o755 });
}

/** Windows spells it Path; adding a second PATH key would leave the winner to chance. */
function withPathFirst(env, dir) {
  const key = Object.keys(env).find(name => name.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: env[key] ? `${dir}${path.delimiter}${env[key]}` : dir };
}

module.exports = { writeAgentShims, withPathFirst };
