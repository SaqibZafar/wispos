// Records which WispOS checkout the desktop app runs. The installer bundles only
// the Electron shell; the server, UI build and database live in this checkout.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = process.env.WISPOS_ROOT ? path.resolve(process.env.WISPOS_ROOT) : path.resolve(desktopDir, "..");
writeFileSync(path.join(desktopDir, "app-root.json"), `${JSON.stringify({ root }, null, 2)}\n`);
console.log(`[wispos-desktop] app root: ${root}`);
