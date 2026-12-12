# Wispos desktop (Windows)

An Electron app that runs Wispos in its own window instead of a browser tab.

It starts the server from a Wispos checkout in the background, the same way
`pnpm dev` does but with the prebuilt UI and no file watching. It then opens
the UI. Closing the window shuts the server and its embedded PostgreSQL down
in order. If a Wispos server is already running on port 3100, the app
connects to that one and leaves it running when you quit.

The installer contains only the app shell. The server, UI build and database
stay in the checkout that the installer was built for (recorded in
`app-root.json`).

## Prepare the checkout

```powershell
pnpm install
node scripts/agent-preflight.mjs --deps-only
pnpm --filter @paperclipai/ui build
```

Rebuild the UI after pulling changes that touch `ui/`.

## Run or package the app

```powershell
cd desktop
npm install
npm start                       # run without installing
npm run dist                    # build release\Wispos Setup <version>.exe
$env:WISPOS_ROOT = "D:\path\to\checkout"; npm run dist   # build for another checkout
```

Logs are written to `%APPDATA%\Wispos\logs` (`desktop.log`, `server.log`).
Node.js 24.11+ must be installed; the server runs on the system Node, not on
Electron's.
