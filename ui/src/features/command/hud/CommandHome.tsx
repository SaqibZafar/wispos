import { lazy } from "react";
import { describeError } from "@/api/errors";
import { PaperclipLoading } from "@/components/AnimatedPaperclipIcon";
import { QueryErrorState } from "@/components/QueryView";
import { Button } from "@/components/ui/button";
import { useCompanyHomePath } from "@/hooks/useCompanyHomePath";
import { Navigate, useParams } from "@/lib/router";
import { useCommandPreferences } from "../preferences";
import { Contained, type Failure } from "./Contained";
import { useFullScreen } from "./full-screen";
import { setInterfaceMode } from "./interface-switch";

// Only this route's shell is in the main bundle, so the way back to classic
// works even when the screen itself cannot be loaded.
const CommandScreen = lazy(() => import("./CommandScreen"));

/** The switch was thrown on this screen: go to the home of the original interface. */
function ClassicHome() {
  const { companyPrefix } = useParams<{ companyPrefix?: string }>();
  const { path, loaded, error, retry } = useCompanyHomePath();
  if (error) return <QueryErrorState error={error} size="page" action="load your settings" onRetry={retry} />;
  if (!loaded) return null;
  return <Navigate to={companyPrefix ? `/${companyPrefix}${path}` : "/"} replace />;
}

function Failed({ error, reloading, retry }: Failure) {
  const fullScreen = useFullScreen();
  if (reloading) return <PaperclipLoading />;
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-3 bg-background px-6 text-center text-foreground">
      <h1 className="text-lg font-semibold">The command screen stopped working</h1>
      <p className="max-w-md text-sm text-pretty text-muted-foreground">Your agents are not affected. Try again, or go on in the classic view.</p>
      <p className="max-w-md font-mono text-xs break-words text-muted-foreground">{describeError(error).body}</p>
      <div className="mt-3 flex gap-2">
        {/* The top bar with its button is gone, and in full screen so is Windows' title bar. */}
        {fullScreen?.on ? <Button variant="outline" onClick={fullScreen.toggle}>Leave full screen</Button> : null}
        <Button variant="outline" onClick={() => setInterfaceMode("classic")}>Classic view</Button>
        <Button onClick={retry}>Try again</Button>
      </div>
    </main>
  );
}

export function CommandHome() {
  if (useCommandPreferences().interfaceMode !== "command") return <ClassicHome />;
  return <Contained fallback={(failure) => <Failed {...failure} />}><CommandScreen /></Contained>;
}
