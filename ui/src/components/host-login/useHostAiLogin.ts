import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isHostAiLoginAdapterType, type HostAiLoginAdapterType, type HostAiLoginStatus } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { describeError } from "@/api/errors";
import { healthApi } from "@/api/health";
import { queryKeys } from "@/lib/queryKeys";

/** The person is in their browser; the card moves on by itself when they are done. */
const SIGN_IN_POLL_MS = 1500;

interface HostLoginAction {
  adapter: HostAiLoginAdapterType;
  starts?: boolean;
  run: (company: string, adapter: HostAiLoginAdapterType) => Promise<HostAiLoginStatus>;
}

/** Whether agents of this type use the sign-in already on this PC. Undefined until the server has said. */
export function useHostAiLoginSupported(adapterType: string, enabled = true): boolean | undefined {
  const known = isHostAiLoginAdapterType(adapterType);
  const health = useQuery({ queryKey: queryKeys.health, queryFn: healthApi.get, enabled: enabled && known });
  if (!known) return false;
  return health.data ? Boolean(health.data.hostAiLoginSupported) : undefined;
}

/** State and actions of the Claude Code or Codex sign-in on this PC. One cache per company and adapter. */
export function useHostAiLogin(companyId: string | null | undefined, adapterType: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const type = isHostAiLoginAdapterType(adapterType) ? adapterType : null;
  const active = Boolean(enabled && companyId && type);
  const queryKey = queryKeys.agents.hostLogin(companyId ?? "", adapterType);
  const target = JSON.stringify(queryKey);
  // The sign-in this hook started, so a host can move on when it finishes but not on an older one.
  const [startedTarget, setStartedTarget] = useState<string | null>(null);
  const [failedAction, setFailedAction] = useState<{ target: string; error: Error; at: number } | null>(null);
  const [recheckedTarget, setRecheckedTarget] = useState<string | null>(null);

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => agentsApi.getHostAiLogin(companyId!, type!, { signal }),
    enabled: active,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: (current) => (current.state.data?.signIn.state === "running" ? SIGN_IN_POLL_MS : false),
  });
  const { refetch } = query;
  // React Query only notices a hidden window. Someone who signs in from a terminal beside this one never hides it.
  useEffect(() => {
    if (!active) return;
    const onFocus = () => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, refetch]);

  const action = useMutation({
    mutationFn: async ({ adapter, run }: HostLoginAction) => {
      // Bound to the adapter at the time of the click: switching adapters mid-request must not mix caches.
      const company = companyId!;
      const key = queryKeys.agents.hostLogin(company, adapter);
      // A poll sent before or during this action must not overwrite its answer.
      await queryClient.cancelQueries({ queryKey: key });
      const next = await run(company, adapter);
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, next);
      return next;
    },
  });
  const { mutate } = action;
  const perform = useCallback((run: HostLoginAction["run"], starts = false) => {
    if (!type) return;
    setFailedAction(null);
    mutate({ adapter: type, starts, run }, {
      onSuccess: () => { if (starts) setStartedTarget(target); },
      onError: (error) => setFailedAction({ target, error, at: Date.now() }),
    });
  }, [mutate, target, type]);

  const signIn = useCallback(() => perform((company, adapter) => agentsApi.startHostAiLogin(company, adapter), true), [perform]);
  const cancel = useCallback(() => {
    setStartedTarget(null);
    perform((company, adapter) => agentsApi.cancelHostAiLogin(company, adapter));
  }, [perform]);
  const submitCode = useCallback(
    (code: string) => perform((company, adapter) => agentsApi.submitHostAiLoginCode(company, adapter, code)),
    [perform],
  );
  const recheck = useCallback(() => {
    setFailedAction(null);
    setRecheckedTarget(target);
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents.hostLogin(companyId ?? "", adapterType) })
      .finally(() => setRecheckedTarget(null));
  }, [adapterType, companyId, queryClient, target]);

  const status = active ? query.data : undefined;
  const signedIn = status?.signedIn === true && status.signIn.state !== "running";
  // An action's failure is over once a later answer shows that the sign-in works or has started after all.
  const actionError = failedAction?.target === target
    && !(query.dataUpdatedAt > failedAction.at && (status?.signedIn || status?.signIn.state === "running")) ? failedAction.error : null;
  // A failed poll stays visible until the next one succeeds, even over older data.
  const failure = actionError ?? query.error;
  const startingAdapter = action.isPending && action.variables.starts ? action.variables.adapter : null;
  return {
    status,
    signedIn,
    /** A sign-in started here finished and the PC is signed in. */
    signedInHere: signedIn && status?.signIn.state === "succeeded" && startedTarget === target,
    checking: active && query.isPending,
    busy: action.isPending,
    /** The adapter whose sign-in is being started; the tool needs a while to prepare its page. */
    startingAdapter,
    starting: startingAdapter !== null && startingAdapter === type,
    /** The person asked to check again and the answer is not here yet. */
    rechecking: recheckedTarget === target,
    /** The server could not be reached or refused. The CLI's own trouble is in `status`. */
    error: active && failure ? describeError(failure).body : null,
    signIn,
    submitCode,
    cancel,
    recheck,
  };
}

export type HostAiLogin = ReturnType<typeof useHostAiLogin>;
