import { useMutation, useQueryClient } from "@tanstack/react-query";
import { COMMANDER_LEVELS, type CommanderEngine, type CommanderLevel, type CommanderState, type UpdateCommanderSettings } from "@paperclipai/shared";
import { commanderApi } from "@/api/commander";
import { describeError } from "@/api/errors";
import { HostLoginCard } from "@/components/host-login/HostLoginCard";
import { useHostAiLogin, useHostAiLoginSupported } from "@/components/host-login/useHostAiLogin";
import { RadioCardGroup } from "@/components/ui/radio-card";
import { useCompany } from "@/context/CompanyContext";
import { queryKeys } from "@/lib/queryKeys";
import { Setting } from "../hud/Setting";

const LEVELS: Record<CommanderLevel, { title: string; note: string }> = {
  quick: { title: "Quick", note: "Answers fastest. Enough for short requests and conversation." },
  balanced: { title: "Balanced", note: "A little slower, and careful enough for most work." },
  thorough: { title: "Thorough", note: "The slowest: it thinks things through. For plans and hard questions." },
};

const ADAPTER = { claude: "claude_local", codex: "codex_local" } as const;

/** Which program on this computer thinks for the commander, and how long it may think. Each choice is saved at once. */
export function ThinkingSection({ state, name }: { state: CommanderState; name: string }) {
  const queryClient = useQueryClient();
  const key = queryKeys.commander.state;
  const update = useMutation({
    mutationFn: (change: UpdateCommanderSettings) => commanderApi.updateSettings(change),
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<CommanderState>(key);
      if (before) queryClient.setQueryData<CommanderState>(key, { ...before, settings: { ...before.settings, ...change } });
      return { before };
    },
    onError: (_error, _change, context) => { if (context?.before) queryClient.setQueryData(key, context.before); },
    onSuccess: (settings) => queryClient.setQueryData<CommanderState>(key, (old) => old && { ...old, settings }),
  });
  const { engine, level } = state.settings;
  const current = state.engines.find((option) => option.engine === engine);

  return (
    <div className="space-y-9">
      <Setting
        title="Engine"
        note={`The program on this computer that thinks for ${name}, on the sign-in it already has. No API key is used.`}
      >
        <RadioCardGroup
          ariaLabel="Engine"
          className="sm:grid-cols-2"
          value={engine}
          onValueChange={(value) => update.mutate({ engine: value as CommanderEngine })}
          options={state.engines.map((option) => ({
            value: option.engine,
            title: option.name,
            description: option.installed ? `Uses the ${option.name} sign-in on this computer.` : `${option.name} is not on this computer. Install it to use it here.`,
            disabled: !option.installed && option.engine !== engine,
          }))}
        />
      </Setting>

      <Setting title="How long it thinks" note="Saved as you choose. It counts from the next question on.">
        <RadioCardGroup
          ariaLabel="How long it thinks"
          className="sm:grid-cols-3"
          value={level}
          onValueChange={(value) => update.mutate({ level: value as CommanderLevel })}
          options={COMMANDER_LEVELS.map((option) => ({
            value: option,
            title: LEVELS[option].title,
            description: current ? `${current.models[option]}. ${LEVELS[option].note}` : LEVELS[option].note,
          }))}
        />
      </Setting>
      {update.error ? <p role="alert" className="text-sm text-destructive">{describeError(update.error, { action: "change this" }).body}</p> : null}

      {current?.installed ? <SignIn engine={engine} tool={current.name} name={name} /> : null}
    </div>
  );
}

/**
 * The sign-in the app already offers for agents. It is reached through an
 * organization, so without one the person is told what to run instead.
 */
function SignIn({ engine, tool, name }: { engine: CommanderEngine; tool: string; name: string }) {
  const { selectedCompanyId } = useCompany();
  const adapterType = ADAPTER[engine];
  const supported = useHostAiLoginSupported(adapterType, Boolean(selectedCompanyId));
  const login = useHostAiLogin(selectedCompanyId, adapterType, supported === true);
  const command = engine === "claude" ? <>run <code>claude</code> and type <code>/login</code></> : <>run <code>codex login</code></>;

  return (
    <Setting title="Sign-in" note={`${name} thinks on the ${tool} account that is signed in on this computer.`}>
      {selectedCompanyId && supported === true ? <HostLoginCard adapterType={adapterType} login={login} /> : (
        <p className="text-sm text-muted-foreground">To sign in or change the account, open a terminal on this computer, {command}.</p>
      )}
    </Setting>
  );
}
