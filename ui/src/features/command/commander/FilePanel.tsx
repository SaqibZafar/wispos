import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import type { CommanderFile, CommanderFiles, CommanderFileVersionSource } from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import { commanderApi } from "@/api/commander";
import { describeError } from "@/api/errors";
import "./commander-page.css";
import { QueryErrorState } from "@/components/QueryView";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/issue-output";
import { queryKeys } from "@/lib/queryKeys";
import { cn, formatDateTime, relativeTime } from "@/lib/utils";
import { draftOf, setDraft, useDraft } from "./drafts";

const AUTHOR: Record<Exclude<CommanderFileVersionSource, "commander">, string> = {
  original: "Original",
  editor: "You",
  disk: "Edited on this computer",
  restored: "Restored",
};

const SAVED = "Saved. It counts from the next question on.";

function storeFile(queryClient: QueryClient, file: CommanderFile) {
  queryClient.setQueryData<CommanderFiles>(queryKeys.commander.files, (old) => old && { ...old, files: old.files.map((other) => other.id === file.id ? file : other) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.commander.versions(file.id) });
}

/**
 * A text area hands back every line break as \n. Lines the person did not touch
 * keep the ending they had (a file edited on Windows has \r\n, a line the
 * commander added may have \n); new lines take the ending the file uses most.
 */
function withLineEndings(typed: string, base: string): string {
  if (!base.includes("\r")) return typed;
  const old = base.split("\n").map((line, index, all) => index === all.length - 1
    ? { text: line, end: "" }
    : line.endsWith("\r") ? { text: line.slice(0, -1), end: "\r\n" } : { text: line, end: "\n" });
  const lines = typed.split("\n");
  const most = old.filter((line) => line.end === "\r\n").length * 2 >= old.length - 1 ? "\r\n" : "\n";
  const room = Math.min(old.length, lines.length);
  let same = 0;
  while (same < room && old[same]!.text === lines[same]) same++;
  let sameAtEnd = 0;
  while (sameAtEnd < room - same && old[old.length - 1 - sameAtEnd]!.text === lines[lines.length - 1 - sameAtEnd]) sameAtEnd++;
  return lines.map((line, index) => {
    if (index === lines.length - 1) return line;
    const was = index < same ? old[index] : index >= lines.length - sameAtEnd ? old[index - lines.length + old.length] : undefined;
    return line + (was?.end || most);
  }).join("");
}

/** A 409 carries the file as it is now. */
function changedMeanwhile(error: unknown): CommanderFile | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const file = (error.body as { file?: CommanderFile } | null)?.file;
  return file?.id ? file : null;
}

/**
 * One of the commander's files: its Markdown as plain text, a save footer while
 * something is unsaved, and its earlier versions. There is nothing to delete:
 * the file can only be changed.
 */
export function FilePanel({ file, name, label }: {
  file: CommanderFile;
  /** The commander's name now, for the author of what it wrote itself. */
  name: string;
  /** What the editor holds, for people who cannot see it: "Wisp's soul". */
  label: string;
}) {
  const queryClient = useQueryClient();
  const [conflict, setConflict] = useState<CommanderFile | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ version: string; what: string } | null>(null);
  const draft = useDraft(file.id);
  const base = draft?.base ?? file;

  const settle = (next: CommanderFile, words: string) => {
    storeFile(queryClient, next);
    setConflict(null);
    setNotice(words);
  };
  const save = useMutation({
    mutationFn: ({ content, from }: { content: string; from: CommanderFile }) => commanderApi.updateFile(file.id, { content, baseHash: from.hash }),
    onSuccess: (next, { content }) => {
      // What was typed while the request ran stays a draft on top of the saved text.
      const latest = draftOf(file.id);
      setDraft(file.id, latest && latest.content !== content && latest.content !== next.content ? { content: latest.content, base: next } : undefined);
      settle(next, SAVED);
    },
    onError: (error) => setConflict(changedMeanwhile(error)),
  });
  const restore = useMutation({
    mutationFn: (version: string) => commanderApi.restoreFile(file.id, { version, baseHash: file.hash }),
    onSuccess: (next) => {
      setDraft(file.id, undefined);
      settle(next, "Restored. It counts from the next question on.");
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.commander.files }),
  });

  const submit = (from: CommanderFile) => {
    const current = draftOf(file.id);
    if (!current || save.isPending) return;
    setNotice(null);
    if (from !== current.base) setDraft(file.id, { content: current.content, base: from });
    save.mutate({ content: current.content, from });
  };
  const discard = () => {
    setDraft(file.id, undefined);
    setConflict(null);
    save.reset();
  };
  const takeTheirs = (theirs: CommanderFile) => {
    storeFile(queryClient, theirs);
    discard();
  };
  const change = (typed: string) => {
    const next = withLineEndings(typed, draft?.content ?? base.content);
    setNotice(null);
    setDraft(file.id, next === base.content ? undefined : { content: next, base });
  };
  const askRestore = (version: string, what: string) => {
    if (version === "original" || draft) setAsking({ version, what });
    else restore.mutate(version);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (draft && !conflict) submit(draft.base);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const refusal = save.error && !conflict ? describeError(save.error, { action: "save" }).body : null;
  const restoreProblem = restore.error
    ? restore.error instanceof ApiError && restore.error.status === 409
      ? "The file changed in the meantime. Look at it again, then restore."
      : describeError(restore.error, { action: "restore" }).body
    : null;

  return (
    <section className="space-y-4" aria-label={label}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          <span className="font-mono text-sm text-foreground">{file.path}</span>
          {file.isOriginal ? <span>The original text</span> : file.updatedAt ? (
            <span>Changed <time dateTime={file.updatedAt} title={formatDateTime(file.updatedAt)}>{relativeTime(file.updatedAt)}</time></span>
          ) : null}
        </p>
        {file.isOriginal ? null : (
          <Button variant="ghost" size="sm" disabled={restore.isPending} onClick={() => askRestore("original", "the original text")}>Restore the original</Button>
        )}
      </div>

      {/* Plain text, because a rich editor writes the whole file anew: other bullets, escaped underscores, other line endings. */}
      <textarea
        value={draft?.content ?? file.content}
        onChange={(event) => change(event.target.value)}
        aria-label={label}
        placeholder="Write in Markdown"
        spellCheck={false}
        className="block min-h-(--sz-420px) w-full field-sizing-content resize-none rounded-md border border-border bg-transparent px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground outline-none focus-visible:border-ring"
      />

      {restoreProblem ? <p role="alert" className="text-sm text-destructive">{restoreProblem}</p> : null}
      {draft || save.isPending || notice ? (
        // Kept in view at the bottom: Ctrl+S works from anywhere in the file, so its answer must be visible from anywhere too.
        <div className="commander-save-bar sticky bottom-0 z-10 space-y-3 border-t border-border bg-background py-3">
          {conflict && draft ? (
            <div role="alert" className="space-y-3 rounded-md border border-border bg-muted p-4">
              <p className="text-sm font-medium">{file.path} was changed while you were editing it.</p>
              <p className="text-sm text-muted-foreground">
                It was saved on this computer or by {name} in the meantime. Keep your version to replace it, or take the other one and drop your changes.
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground hover:text-foreground">See the other version</summary>
                <pre className="mt-2 max-h-(--sz-240px) overflow-auto rounded-md bg-background p-3 font-mono text-xs whitespace-pre-wrap">{conflict.content}</pre>
              </details>
              <div className="flex flex-wrap justify-between gap-2">
                <Button variant="ghost" disabled={save.isPending} onClick={() => takeTheirs(conflict)}>Take the other version</Button>
                <Button disabled={save.isPending} onClick={() => submit(conflict)}>Keep mine</Button>
              </div>
            </div>
          ) : null}
          {refusal ? <p role="alert" className="text-sm text-destructive">{refusal} Your changes are still here.</p> : null}
          {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
          {draft || save.isPending ? (
            <footer aria-label="Unsaved changes" className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-(--agent-save-dot-unsaved)" />
                {save.isPending ? "Saving changes…" : conflict ? "Not saved yet. Choose a version above." : "Unsaved changes. Ctrl+S saves."}
              </p>
              {conflict ? null : (
                <div className="flex gap-2">
                  <Button variant="ghost" disabled={save.isPending} onClick={discard}>Discard</Button>
                  <Button disabled={save.isPending} onClick={() => submit(base)}>{save.isPending ? "Saving…" : "Save changes"}</Button>
                </div>
              )}
            </footer>
          ) : null}
        </div>
      ) : null}

      <Versions file={file} name={name} restoring={restore.isPending} onRestore={askRestore} />

      <AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore {asking?.what}?</AlertDialogTitle>
            <AlertDialogDescription>
              {file.path} goes back to {asking?.what}. What it says now stays in the earlier versions, so you can return to it.
              {draft ? " Your unsaved changes are dropped." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:justify-between">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (asking) restore.mutate(asking.version); }}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function Versions({ file, name, restoring, onRestore }: {
  file: CommanderFile;
  name: string;
  restoring: boolean;
  onRestore: (version: string, what: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [looking, setLooking] = useState<string | null>(null);
  const versions = useQuery({ queryKey: queryKeys.commander.versions(file.id), queryFn: () => commanderApi.fileVersions(file.id), enabled: open });
  const author = (source: CommanderFileVersionSource) => source === "commander" ? `Written by ${name}` : AUTHOR[source];

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight aria-hidden className={cn("size-4 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        Earlier versions
      </button>
      {!open ? null : versions.error ? (
        <QueryErrorState size="inline" error={versions.error} action="load the earlier versions" onRetry={() => void versions.refetch()} retrying={versions.isFetching} />
      ) : !versions.data ? (
        <p className="text-sm text-muted-foreground">Loading the earlier versions…</p>
      ) : versions.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No earlier versions yet.</p>
      ) : (
        <ul className="divide-y divide-border" aria-label={`Earlier versions of ${file.path}`}>
          {versions.data.map((version) => {
            const when = relativeTime(version.savedAt);
            return (
              <li key={version.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-medium">{author(version.source)}</span>
                    <span className="text-muted-foreground"> · <time dateTime={version.savedAt} title={formatDateTime(version.savedAt)}>{when}</time> · {formatBytes(version.bytes)}</span>
                  </p>
                  <div className="flex gap-1">
                    <Button size="xs" variant="ghost" aria-expanded={looking === version.id} onClick={() => setLooking(looking === version.id ? null : version.id)}>
                      {looking === version.id ? "Hide" : "Look"}
                    </Button>
                    <Button size="xs" variant="outline" disabled={restoring}
                      onClick={() => onRestore(version.id, version.source === "original" ? "the original text" : `the version from ${formatDateTime(version.savedAt)}`)}>
                      Restore
                    </Button>
                  </div>
                </div>
                {looking === version.id ? <VersionText file={file} version={version.id} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function VersionText({ file, version }: { file: CommanderFile; version: string }) {
  const text = useQuery({ queryKey: queryKeys.commander.version(file.id, version), queryFn: () => commanderApi.fileVersion(file.id, version), staleTime: Infinity });
  if (text.error) return <QueryErrorState size="inline" error={text.error} action="load this version" onRetry={() => void text.refetch()} retrying={text.isFetching} />;
  if (!text.data) return <p className="mt-2 text-sm text-muted-foreground">Loading…</p>;
  return <pre className="mt-2 max-h-(--sz-420px) overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">{text.data.content}</pre>;
}
