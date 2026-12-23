import { useEffect, useMemo } from "react";
import { useLiveRunTranscripts } from "@/components/transcript/useLiveRunTranscripts";
import { useNativeRunTranscripts } from "@/components/transcript/useNativeRunTranscripts";
import type { Assistant, FollowedRun } from "../assistant";

/**
 * Reads a run's transcript while it is written, from the same two sources and
 * with the same preference as the chat page. Renders nothing, so the frequent
 * updates end here.
 */
export function ReplyFollower({ companyId, run, onTranscript }: FollowedRun & { onTranscript: Assistant["receiveTranscript"] }) {
  const runs = useMemo(() => [run], [run]);
  const events = useNativeRunTranscripts(runs, { companyId }).transcriptByRun.get(run.id);
  const log = useLiveRunTranscripts({ runs, companyId }).transcriptByRun.get(run.id);
  const entries = events?.length ? events : log;
  useEffect(() => {
    if (entries?.length) onTranscript(run.id, entries);
  }, [entries, onTranscript, run.id]);
  return null;
}
