import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import {
  COMMANDER_PERSONA_NAMES, type CommanderConfirmationDecision, type CommanderExchange, type CommanderExchangeStatus,
} from "@paperclipai/shared";
import { commanderApi } from "@/api/commander";
import { describeError } from "@/api/errors";
import { MarkdownBody } from "@/components/MarkdownBody";
import { QueryErrorState } from "@/components/QueryView";
import { Button } from "@/components/ui/button";
import { queryKeys } from "@/lib/queryKeys";
import { formatDateTime } from "@/lib/utils";
import { Setting } from "../hud/Setting";

const PAGE_SIZE = 20;

const STATUS: Record<CommanderExchangeStatus, string | null> = {
  waiting: "Waits its turn",
  working: "Still working",
  done: null,
  stopped: "Stopped",
  failed: "Did not finish",
  overheard: null,
};

const DECISION: Record<CommanderConfirmationDecision | "open", string> = {
  agreed: "You agreed.",
  refused: "You said no.",
  lapsed: "Dropped: the conversation went on without an answer.",
  open: "Waits for your word.",
};

/** What was said, newest first, older on request; and the way to start over. */
export function ConversationSection({ name }: { name: string }) {
  const history = useInfiniteQuery({
    queryKey: queryKeys.commander.conversation,
    queryFn: ({ pageParam }) => commanderApi.conversation({ before: pageParam, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.more ? page.exchanges.at(-1)?.id : undefined),
  });
  const fresh = useMutation({ mutationFn: () => commanderApi.startFresh() });
  const exchanges = history.data?.pages.flatMap((page) => page.exchanges) ?? [];

  return (
    <div className="space-y-8">
      <Setting
        title="Start fresh"
        note={`${name} stops thinking of what was said so far and takes the next question on a clean slate. Everything stays here to read.`}
        control={<Button variant="outline" size="sm" className="shrink-0" disabled={fresh.isPending} onClick={() => fresh.mutate()}>Start fresh</Button>}
      >
        {fresh.isSuccess ? <p role="status" className="text-sm text-muted-foreground">Done. The next question begins a new conversation.</p> : null}
        {fresh.error ? <p role="alert" className="text-sm text-destructive">{describeError(fresh.error, { action: "start fresh" }).body}</p> : null}
      </Setting>

      {history.error && !history.data ? (
        <QueryErrorState error={history.error} action="load the conversation" onRetry={() => void history.refetch()} retrying={history.isFetching} />
      ) : !history.data ? (
        <p className="text-sm text-muted-foreground">Loading the conversation…</p>
      ) : exchanges.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has been said yet. What you ask {name}, and the answers, appear here.</p>
      ) : (
        <ol className="space-y-6" aria-label="Conversation, newest first">
          {exchanges.map((exchange) => <Exchange key={exchange.id} exchange={exchange} />)}
        </ol>
      )}

      {history.isFetchNextPageError ? (
        <QueryErrorState size="inline" error={history.error!} action="load older exchanges" onRetry={() => void history.fetchNextPage()} retrying={history.isFetchingNextPage} />
      ) : history.hasNextPage ? (
        <Button variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
          {history.isFetchingNextPage ? "Loading…" : "Show older"}
        </Button>
      ) : null}
    </div>
  );
}

function Exchange({ exchange }: { exchange: CommanderExchange }) {
  const status = STATUS[exchange.status];
  return (
    <li className="space-y-3 border-b border-border pb-6 last:border-b-0">
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{COMMANDER_PERSONA_NAMES[exchange.persona]}</span>
        <time dateTime={exchange.startedAt}>{formatDateTime(exchange.startedAt)}</time>
        {status ? <span>· {status}</span> : null}
      </p>
      {exchange.question === null ? (
        <p className="text-xs text-muted-foreground">Report after your decision</p>
      ) : (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">You</p>
          <p className="text-sm whitespace-pre-wrap">{exchange.question}</p>
        </div>
      )}
      {exchange.steps.length > 0 ? (
        <ul className="space-y-1 text-xs text-muted-foreground" aria-label="What it did">
          {exchange.steps.map((step) => (
            <li key={step.id} className="flex items-center gap-2">
              {step.status === "done" ? <Check aria-label="Done" className="size-3.5 shrink-0" />
                : step.status === "failed" ? <X aria-label="Failed" className="size-3.5 shrink-0 text-destructive" />
                : <Loader2 aria-label="Running" className="size-3.5 shrink-0 motion-safe:animate-spin" />}
              {step.label}
            </li>
          ))}
        </ul>
      ) : null}
      {exchange.answer ? <MarkdownBody className="text-sm">{exchange.answer}</MarkdownBody> : null}
      {exchange.confirmations.map((confirmation) => (
        <p key={confirmation.id} className="text-sm">
          {confirmation.action} <span className="text-muted-foreground">{DECISION[confirmation.decision ?? "open"]}</span>
        </p>
      ))}
      {exchange.failure ? <p className="text-sm text-destructive">{exchange.failure.message}</p> : null}
    </li>
  );
}
