import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BrainCircuit, Copy } from "lucide-react";
import type { CommanderFile, CommanderFileId } from "@paperclipai/shared";
import { commanderApi } from "@/api/commander";
import { PageTabBar } from "@/components/PageTabBar";
import { QueryErrorState } from "@/components/QueryView";
import { TabFilters } from "@/components/TabBar";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useCompany } from "@/context/CompanyContext";
import { copyTextToClipboard } from "@/lib/clipboard";
import { queryKeys } from "@/lib/queryKeys";
import { Link, Navigate, useLocation, useNavigate } from "@/lib/router";
import { PERSONAS, type PersonaId } from "../contract";
import { useCommandPreferences } from "../preferences";
import { interfaceSettingsPath, TopBar } from "../hud/TopBar";
import { ConversationSection } from "./ConversationSection";
import { FilePanel } from "./FilePanel";
import { ThinkingSection } from "./ThinkingSection";
import { commanderStateQuery, useCommanderName } from "./use-commander";

const SECTIONS = [
  { value: "soul", label: "Soul" },
  { value: "instructions", label: "Instructions" },
  { value: "memory", label: "Memory" },
  { value: "thinking", label: "Thinking" },
  { value: "conversation", label: "Conversation" },
] as const;
type Section = (typeof SECTIONS)[number]["value"];
const sectionOf = (hash: string): Section => SECTIONS.find((section) => `#${section.value}` === hash)?.value ?? "soul";

/** The commander's own page: its soul, its instructions, its memory, how it thinks, and what was said. */
export function CommanderPage({ standalone = false }: { standalone?: boolean }) {
  const name = useCommanderName();
  const { interfaceMode } = useCommandPreferences();
  const { companies, selectedCompany, loading } = useCompany();
  const { hash } = useLocation();
  const { setBreadcrumbs } = useBreadcrumbs();
  // What this page is; the heading below it says who.
  useEffect(() => {
    setBreadcrumbs([{ label: "Commander" }]);
  }, [setBreadcrumbs]);

  // With an organization the same page lives in its shell, with navigation around it.
  const home = selectedCompany ?? companies[0];
  if (standalone && !loading && home) return <Navigate to={`/${home.issuePrefix}/commander${hash}`} replace />;

  const page = <Commander name={name} standalone={standalone} />;
  if (!standalone) return page;
  // Without an organization there is no shell around this page, so the command view brings its own bar.
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      {interfaceMode === "command" ? <TopBar company={null} place="page" /> : null}
      <main className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-5xl px-6 py-10">{page}</div></main>
    </div>
  );
}

function Commander({ name, standalone }: { name: string; standalone: boolean }) {
  const state = useQuery(commanderStateQuery);
  const available = state.data?.unavailable === null;
  const files = useQuery({ queryKey: queryKeys.commander.files, queryFn: () => commanderApi.files(), enabled: available });
  const section = sectionOf(useLocation().hash);
  const navigate = useNavigate();
  const panel = (file: CommanderFile | undefined, label: string) => file ? <FilePanel key={file.id} file={file} name={name} label={label} /> : null;
  const fileSection = (children: (byId: (id: CommanderFileId) => CommanderFile | undefined) => ReactNode) => {
    if (files.error && !files.data) {
      return <QueryErrorState error={files.error} action="load the files" onRetry={() => void files.refetch()} retrying={files.isFetching} />;
    }
    if (!files.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
    const byId = (id: CommanderFileId) => files.data.files.find((file) => file.id === id);
    return <div className="space-y-6">{children(byId)}<Folder folder={files.data.folder} /></div>;
  };

  return (
    <div className="max-w-5xl space-y-8">
      <header className="space-y-2">
        {standalone ? (
          <Link to="/" className="mb-6 flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden="true" /> Back
          </Link>
        ) : null}
        <div className="flex items-center gap-2">
          <BrainCircuit className="size-5 text-muted-foreground" aria-hidden="true" />
          <h1 className="text-lg font-semibold">{name}</h1>
        </div>
        <p className="text-sm text-muted-foreground">Commander of all your organizations, above every CEO. It can be changed here, never removed.</p>
        <Link to={interfaceSettingsPath(!standalone)} className="block w-fit text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Wisp or Ultron, and the voice, are chosen in Interface &amp; voice
        </Link>
      </header>

      {state.error && !state.data ? (
        <QueryErrorState error={state.error} action={`load ${name}`} onRetry={() => void state.refetch()} retrying={state.isFetching} />
      ) : !state.data ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : state.data.unavailable ? (
        <section className="space-y-2 rounded-md border border-border p-6">
          <h2 className="text-sm font-semibold">{name} only works on the computer WispOS runs on</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {name} acts with the authority of the person at that computer, so its soul, instructions and memory can only be seen and changed there.
          </p>
        </section>
      ) : (
        <Tabs value={section} onValueChange={(next) => navigate({ hash: `#${next}` }, { replace: true })} className="flex min-w-0 flex-col gap-6">
          <PageTabBar items={SECTIONS} align="start" value={section} onValueChange={(next) => navigate({ hash: `#${next}` }, { replace: true })} ariaLabel={`Parts of ${name}`} />
          <TabsContent value="soul">
            {fileSection((byId) => <Soul name={name} panel={(persona) => panel(byId(`soul-${persona}`), `${PERSONAS[persona].name}'s soul`)} />)}
          </TabsContent>
          <TabsContent value="instructions">
            {fileSection((byId) => <>
              <Purpose>What the commander does and how it works with your organizations. Wisp and Ultron both follow these instructions.</Purpose>
              {panel(byId("agents"), "Instructions")}
            </>)}
          </TabsContent>
          <TabsContent value="memory">
            {fileSection((byId) => <>
              <Purpose>Standing orders and preferences it keeps from one conversation to the next. It adds to them when you ask it to remember something. Wisp and Ultron share one memory.</Purpose>
              {panel(byId("memory"), "Memory")}
            </>)}
          </TabsContent>
          <TabsContent value="thinking"><ThinkingSection state={state.data} name={name} /></TabsContent>
          <TabsContent value="conversation"><ConversationSection name={name} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}

const Purpose = ({ children }: { children: ReactNode }) => <p className="max-w-2xl text-sm text-pretty text-muted-foreground">{children}</p>;

/** Each persona has a soul of its own; the one in use comes first. */
function Soul({ name, panel }: { name: string; panel: (persona: PersonaId) => ReactNode }) {
  const { persona: active } = useCommandPreferences();
  const [shown, setShown] = useState<PersonaId>(active);
  const order: PersonaId[] = active === "wisp" ? ["wisp", "ultron"] : ["ultron", "wisp"];
  return (
    <>
      <Purpose>
        Who {PERSONAS[shown].name} is: character, manners and way of speaking. Wisp and Ultron each have a soul of their own and share everything else.
      </Purpose>
      <TabFilters
        label="Whose soul"
        size="compact"
        value={shown}
        onValueChange={setShown}
        items={order.map((persona) => ({ value: persona, label: persona === active ? `${PERSONAS[persona].name}, in use now` : PERSONAS[persona].name }))}
      />
      {panel(shown)}
      {shown !== active ? <p className="text-sm text-muted-foreground">{name} is in use now. This soul is used once you choose {PERSONAS[shown].name} in Interface &amp; voice.</p> : null}
    </>
  );
}

/** The files may also be changed in an editor on this computer. */
function Folder({ folder }: { folder: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => copyTextToClipboard(folder).then(() => setCopied("yes"), () => setCopied("failed"));
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">The files are in this folder on this computer. You can change them there with any editor too.</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 break-all font-mono text-xs">{folder}</code>
        <Button variant="ghost" size="xs" onClick={copy}><Copy aria-hidden /> Copy</Button>
        <span role="status" className="text-xs text-muted-foreground">{copied === "yes" ? "Copied" : copied === "failed" ? "Could not copy. Select the path instead." : ""}</span>
      </div>
    </div>
  );
}
