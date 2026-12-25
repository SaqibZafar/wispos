import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PatchInstanceGeneralSettings, BackupRetentionPolicy, FullBackupSettings } from "@paperclipai/shared";
import {
  hidesExperimentalSetting,
  DAILY_RETENTION_PRESETS,
  WEEKLY_RETENTION_PRESETS,
  MONTHLY_RETENTION_PRESETS,
  DEFAULT_BACKUP_RETENTION,
  DEFAULT_FULL_BACKUP,
  FULL_BACKUP_RETENTION_PRESETS,
} from "@paperclipai/shared";
import { LogOut, SlidersHorizontal } from "lucide-react";
import { describeError } from "@/api/errors";
import { experimentalSettingsQueryOptions } from "@/api/companies-query";
import { healthApi } from "@/api/health";
import { instanceSettingsApi } from "@/api/instanceSettings";
import { isQueryViewSettled, QueryErrorState, useQueryView } from "@/components/QueryView";
import { ModeBadge } from "@/components/access/ModeBadge";
import { Button } from "../components/ui/button";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { queryKeys } from "../lib/queryKeys";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { Input } from "@/components/ui/input";
import { cn } from "../lib/utils";
import { useSignOut } from "@/hooks/useSignOut";
import { usePageContentReady } from "../hooks/usePageContentReady";

const FEEDBACK_TERMS_URL = import.meta.env.VITE_FEEDBACK_TERMS_URL?.trim() || "https://paperclip.ing/tos";

export function InstanceGeneralSettings({ embedded = false }: { embedded?: boolean }) {
  const { setBreadcrumbs } = useBreadcrumbs();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const signOutMutation = useSignOut();

  useEffect(() => {
    if (embedded) return;
    setBreadcrumbs([
      { label: "Settings", href: "/company/settings" },
      { label: "General" },
    ]);
  }, [embedded, setBreadcrumbs]);

  const generalQuery = useQuery({
    queryKey: queryKeys.instance.generalSettings,
    queryFn: () => instanceSettingsApi.getGeneral(),
  });
  const generalView = useQueryView(generalQuery);
  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => healthApi.get(),
  });
  const healthView = useQueryView(healthQuery);
  const isWaitingForSettings =
    generalQuery.isLoading ||
    !isQueryViewSettled(generalView.kind) ||
    healthQuery.isLoading ||
    !isQueryViewSettled(healthView.kind);
  usePageContentReady(!isWaitingForSettings);

  const updateGeneralMutation = useMutation({
    mutationFn: instanceSettingsApi.updateGeneral,
    onMutate: () => {
      setActionError(null);
      signOutMutation.reset();
    },
    onSuccess: async () => {
      setActionError(null);
      signOutMutation.reset();
      await queryClient.invalidateQueries({ queryKey: queryKeys.instance.generalSettings });
    },
    onError: (error) => {
      setActionError(describeError(error).body);
    },
  });

  if (isWaitingForSettings) {
    return <div className="text-sm text-muted-foreground">Loading general settings...</div>;
  }

  if (generalView.kind === "error") {
    return (
      <QueryErrorState
        size={embedded ? "panel" : "page"}
        error={generalQuery.error}
        action="load general settings"
        onRetry={generalView.retry}
        retrying={generalView.isFetching}
      />
    );
  }

  const censorUsernameInLogs = generalQuery.data?.censorUsernameInLogs === true;
  const feedbackDataSharingPreference = generalQuery.data?.feedbackDataSharingPreference ?? "prompt";
  const backupRetention: BackupRetentionPolicy = generalQuery.data?.backupRetention ?? DEFAULT_BACKUP_RETENTION;
  const hiddenSettings = new Set(healthQuery.data?.hiddenSettings ?? []);
  const showDeploymentStatus = !hiddenSettings.has("instance.general.deploymentStatus");
  const showCensorUsernameInLogs = !hiddenSettings.has("instance.general.censorUsernameInLogs");
  const showBackupRetention = !hiddenSettings.has("instance.general.backupRetention");
  const fullBackup: FullBackupSettings = generalQuery.data?.fullBackup ?? DEFAULT_FULL_BACKUP;
  const showFullBackup = !hiddenSettings.has("instance.general.fullBackup");
  const showFeedbackDataSharing = !hiddenSettings.has("instance.general.feedbackDataSharingPreference");
  const showSignOut = !hiddenSettings.has("instance.general.signOut");
  const visibleTopics = [
    ...(showCensorUsernameInLogs ? ["log display"] : []),
    ...(showBackupRetention ? ["backup retention"] : []),
    ...(showFullBackup ? ["daily full backup"] : []),
    ...(showFeedbackDataSharing ? ["data sharing"] : []),
  ];
  const topicSummary = visibleTopics.length > 2
    ? `${visibleTopics.slice(0, -1).join(", ")}, and ${visibleTopics[visibleTopics.length - 1]}`
    : visibleTopics.join(" and ");
  const visibleActionError = signOutMutation.error
    ? describeError(signOutMutation.error).body
    : actionError;

  return (
    <div className={embedded ? "space-y-8" : "max-w-4xl space-y-8"}>
      {!embedded ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-muted-foreground" />
            <h1 className="text-lg font-semibold">General</h1>
          </div>
          <p className="text-sm text-muted-foreground">
            Configure instance-wide preferences
            {visibleTopics.length > 0 ? <> including {topicSummary}</> : null}.
          </p>
        </div>
      ) : null}

      {visibleActionError && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {visibleActionError}
        </div>
      )}

      {showDeploymentStatus && (
      <section>
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">Deployment and auth</h2>
            <ModeBadge
              deploymentMode={healthQuery.data?.deploymentMode}
              deploymentExposure={healthQuery.data?.deploymentExposure}
            />
          </div>
          <div className="text-sm text-muted-foreground">
            {healthQuery.data?.deploymentMode === "local_trusted"
              ? "Local trusted mode is optimized for a local operator. Browser requests run as the local user and no sign-in is required."
              : healthQuery.data?.deploymentExposure === "public"
                ? "Authenticated public mode requires sign-in for user access and is intended for public URLs."
                : "Authenticated private mode requires sign-in and is intended for LAN, VPN, or other private-network deployments."}
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <StatusBox
              label="Auth readiness"
              value={healthQuery.data?.authReady ? "Ready" : "Not ready"}
            />
            <StatusBox
              label="Bootstrap status"
              value={healthQuery.data?.bootstrapStatus === "bootstrap_pending" ? "Setup required" : "Ready"}
            />
            <StatusBox
              label="Bootstrap invite"
              value={healthQuery.data?.bootstrapInviteActive ? "Active" : "None"}
            />
          </div>
        </div>
      </section>
      )}

      {!hidesExperimentalSetting(hiddenSettings, "enableGrokBot") && (
        <GrokBotSetting />
      )}

      {showCensorUsernameInLogs && (
      <section>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Censor username in logs</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Hide the username segment in home-directory paths and similar operator-visible log output. Standalone
              username mentions outside of paths are not yet masked in the live transcript view. This is off by
              default.
            </p>
          </div>
          <ToggleSwitch
            checked={censorUsernameInLogs}
            onCheckedChange={() => updateGeneralMutation.mutate({ censorUsernameInLogs: !censorUsernameInLogs })}
            disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
            aria-label="Toggle username log censoring"
          />
        </div>
      </section>
      )}

      {showBackupRetention && (
      <section>
        <div className="space-y-5">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Backup retention</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Configure how long automatic database backups are retained. Backups run roughly
              every hour and are compressed with gzip. Within the daily window all backups are
              kept; beyond that, one backup per week and one per month are preserved.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Daily</h3>
            <div className="flex flex-wrap gap-2">
              {DAILY_RETENTION_PRESETS.map((days) => {
                const active = backupRetention.dailyDays === days;
                return (
                  <button
                    key={days}
                    type="button"
                    disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      active
                        ? "border-foreground bg-accent text-foreground"
                        : "border-border bg-background hover:bg-accent/50",
                    )}
                    onClick={() =>
                      updateGeneralMutation.mutate({
                        backupRetention: { ...backupRetention, dailyDays: days },
                      })
                    }
                  >
                    <div className="text-sm font-medium">{days} days</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Weekly</h3>
            <div className="flex flex-wrap gap-2">
              {WEEKLY_RETENTION_PRESETS.map((weeks) => {
                const active = backupRetention.weeklyWeeks === weeks;
                const label = weeks === 1 ? "1 week" : `${weeks} weeks`;
                return (
                  <button
                    key={weeks}
                    type="button"
                    disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      active
                        ? "border-foreground bg-accent text-foreground"
                        : "border-border bg-background hover:bg-accent/50",
                    )}
                    onClick={() =>
                      updateGeneralMutation.mutate({
                        backupRetention: { ...backupRetention, weeklyWeeks: weeks },
                      })
                    }
                  >
                    <div className="text-sm font-medium">{label}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Monthly</h3>
            <div className="flex flex-wrap gap-2">
              {MONTHLY_RETENTION_PRESETS.map((months) => {
                const active = backupRetention.monthlyMonths === months;
                const label = months === 1 ? "1 month" : `${months} months`;
                return (
                  <button
                    key={months}
                    type="button"
                    disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      active
                        ? "border-foreground bg-accent text-foreground"
                        : "border-border bg-background hover:bg-accent/50",
                    )}
                    onClick={() =>
                      updateGeneralMutation.mutate({
                        backupRetention: { ...backupRetention, monthlyMonths: months },
                      })
                    }
                  >
                    <div className="text-sm font-medium">{label}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>
      )}

      {showFullBackup && (
        <FullBackupSection
          settings={fullBackup}
          disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
          onChange={(next) => updateGeneralMutation.mutate({ fullBackup: next })}
        />
      )}

      {showFeedbackDataSharing && (
      <section>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">AI feedback sharing</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Control whether thumbs up and thumbs down votes can send the voted AI output to
              Paperclip Labs. Votes are always saved locally.
            </p>
            {FEEDBACK_TERMS_URL ? (
              <a
                href={FEEDBACK_TERMS_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Read our terms of service
              </a>
            ) : null}
          </div>
          {feedbackDataSharingPreference === "prompt" ? (
            <div className="rounded-lg bg-accent/20 px-3 py-2 text-sm text-muted-foreground">
              No default is saved yet. The next thumbs up or thumbs down choice will ask once and
              then save the answer here.
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {[
              {
                value: "allowed",
                label: "Always allow",
                description: "Share voted AI outputs automatically.",
              },
              {
                value: "not_allowed",
                label: "Don't allow",
                description: "Keep voted AI outputs local only.",
              },
            ].map((option) => {
              const active = feedbackDataSharingPreference === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={updateGeneralMutation.isPending || signOutMutation.isPending}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                    active
                      ? "border-foreground bg-accent text-foreground"
                      : "border-border bg-background hover:bg-accent/50",
                  )}
                  onClick={() =>
                    updateGeneralMutation.mutate({
                      feedbackDataSharingPreference: option.value as
                        | "allowed"
                        | "not_allowed",
                    })
                  }
                >
                  <div className="text-sm font-medium">{option.label}</div>
                  <div className="text-xs text-muted-foreground">
                    {option.description}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            To retest the first-use prompt in local dev, remove the{" "}
            <code>feedbackDataSharingPreference</code> key from the{" "}
            <code>instance_settings.general</code> JSON row for this instance, or set it back to{" "}
            <code>"prompt"</code>. Unset and <code>"prompt"</code> both mean no default has been
            chosen yet.
          </p>
        </div>
      </section>

      )}

      {showSignOut && (
      <section>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Sign out</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Sign out of this WispOS instance. You will be redirected to the login page.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={signOutMutation.isPending || updateGeneralMutation.isPending}
            onClick={() => {
              setActionError(null);
              signOutMutation.mutate();
            }}
          >
            <LogOut className="size-4" />
            {signOutMutation.isPending ? "Signing out..." : "Sign out"}
          </Button>
        </div>
      </section>
      )}
    </div>
  );
}

function StatusBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-sm font-medium">{value}</div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function FullBackupSection({
  settings,
  disabled,
  onChange,
}: {
  settings: FullBackupSettings;
  disabled: boolean;
  onChange: (next: FullBackupSettings) => void;
}) {
  const [dirDraft, setDirDraft] = useState(settings.dir);
  useEffect(() => setDirDraft(settings.dir), [settings.dir]);
  const dirChanged = dirDraft.trim() !== settings.dir;

  const runNow = useMutation({ mutationFn: instanceSettingsApi.runFullBackup });

  return (
    <section>
      <div className="space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Daily full backup</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Once a day, copy everything needed to restore this instance into a dated folder: the latest
              database backup, uploaded files, secret keys, and instance config. Use a folder on another drive
              or a synced folder so a disk failure does not take the backups with it.
            </p>
          </div>
          <ToggleSwitch
            checked={settings.enabled}
            onCheckedChange={() => onChange({ ...settings, enabled: !settings.enabled })}
            disabled={disabled}
            aria-label="Toggle daily full backup"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="full-backup-dir" className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Backup folder
          </label>
          <form
            className="flex max-w-2xl gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (dirChanged) onChange({ ...settings, dir: dirDraft.trim() });
            }}
          >
            <Input
              id="full-backup-dir"
              value={dirDraft}
              onChange={(event) => setDirDraft(event.target.value)}
              placeholder="Default: data\full-backups in the instance folder"
              spellCheck={false}
              autoComplete="off"
              disabled={disabled}
            />
            <Button type="submit" variant="outline" disabled={disabled || !dirChanged}>
              Save
            </Button>
          </form>
          <p className="max-w-2xl text-xs text-muted-foreground">
            A full path on the computer running the server, such as D:\Backups\Wispos. Backups include your
            secret keys, so keep this folder private.
          </p>
        </div>

        <div className="space-y-1.5">
          <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Keep full backups for</h3>
          <div className="flex flex-wrap gap-2">
            {FULL_BACKUP_RETENTION_PRESETS.map((days) => {
              const active = settings.retentionDays === days;
              return (
                <button
                  key={days}
                  type="button"
                  disabled={disabled}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                    active
                      ? "border-foreground bg-accent text-foreground"
                      : "border-border bg-background hover:bg-accent/50",
                  )}
                  onClick={() => onChange({ ...settings, retentionDays: days })}
                >
                  <div className="text-sm font-medium">{days} days</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <Button
            type="button"
            variant="outline"
            disabled={disabled || runNow.isPending || dirChanged}
            onClick={() => runNow.mutate()}
          >
            {runNow.isPending ? "Backing up..." : "Back up now"}
          </Button>
          {dirChanged ? (
            <p className="text-xs text-muted-foreground">Save the backup folder first.</p>
          ) : null}
          {runNow.isSuccess ? (
            <p className="text-sm text-muted-foreground" role="status">
              Saved {formatBytes(runNow.data.sizeBytes)} to {runNow.data.backupPath}
            </p>
          ) : null}
          {runNow.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {describeError(runNow.error).body}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function GrokBotSetting() {
  const client = useQueryClient();
  const query = useQuery({ ...experimentalSettingsQueryOptions, refetchOnWindowFocus: true });
  const view = useQueryView(query);
  usePageContentReady(isQueryViewSettled(view.kind));
  const update = useMutation({
    mutationFn: (enabled: boolean) => instanceSettingsApi.updateExperimental({ enableGrokBot: enabled }),
    onSuccess: async (settings) => {
      client.setQueryData(queryKeys.instance.experimentalSettings, settings);
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.instance.experimentalSettings }),
        client.invalidateQueries({ queryKey: queryKeys.adapters.all }),
        client.invalidateQueries({ queryKey: queryKeys.health }),
      ]);
    },
  });
  if (view.kind === "error") {
    return (
      <QueryErrorState
        size="panel"
        error={query.error}
        action="load Grok Bot settings"
        onRetry={view.retry}
        retrying={view.isFetching}
      />
    );
  }
  if (!query.data) return <p className="text-sm text-muted-foreground">Loading Grok Bot settings...</p>;
  const { enableGrokBot, managedKeys } = query.data;
  const managed = managedKeys?.enableGrokBot?.managed === true;
  return (
    <section className="flex items-start justify-between gap-4">
      <div className="space-y-1.5">
        <h2 className="text-sm font-semibold">Grok Bot</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Allow organizations on this instance to connect an existing Grok Bot. Requires authenticated public HTTPS.
          Grok does not report usage or costs. Turning this off stops new assignments and blocks calls from connected
          Bots.
        </p>
        {managed && <p className="text-sm text-muted-foreground">Managed by your hosting operator.</p>}
        {update.error && <p role="alert" className="text-sm text-destructive">{describeError(update.error).body}</p>}
      </div>
      <ToggleSwitch
        aria-label="Allow Grok Bot agents"
        checked={enableGrokBot}
        disabled={managed || update.isPending}
        onCheckedChange={(checked) => update.mutate(checked)}
      />
    </section>
  );
}
