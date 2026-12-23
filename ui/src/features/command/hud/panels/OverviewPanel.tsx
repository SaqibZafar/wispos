import type { CSSProperties } from "react";
import { useQueryView } from "@/components/QueryView";
import { formatCents, formatNumber } from "@/lib/utils";
import type { CoreAgent } from "../../contract";
import { Panel } from "../Panel";
import { useCrew, useSummary } from "../queries";

function Figure({ label, value, tone }: { label: string; value: number; tone?: "running" | "blocked" | "done" }) {
  return (
    <div className="cmd-figures__item" data-tone={value > 0 ? tone : undefined}>
      <dt>{label}</dt>
      <dd>{formatNumber(value)}</dd>
    </div>
  );
}

const share = (part: number): CSSProperties => ({ flexGrow: part });
/** Budgets are nearly always round sums. */
const formatBudget = (cents: number) => formatCents(cents).replace(/\.00$/, "");

/** Company at a glance: one mark for each agent, the open work, and the month's spend against its limit. */
export function OverviewPanel({ companyId }: { companyId: string }) {
  const query = useSummary(companyId);
  const view = useQueryView(query);
  const { crew } = useCrew(companyId);
  const { data } = view;

  // The agent list knows more than the summary, but it can fail on its own.
  const count = (status: CoreAgent["status"]) => crew?.filter((agent) => agent.status === status).length;
  const counted = data?.agents;
  const running = count("running") ?? counted?.running ?? 0;
  const failing = count("error") ?? counted?.error ?? 0;
  const paused = count("paused") ?? counted?.paused ?? 0;
  const total = crew?.length ?? (counted ? counted.active + counted.running + counted.paused + counted.error : 0);
  const exceptions = [failing && `${failing} with an error`, paused && `${paused} paused`].filter(Boolean).join(", ");

  const tasks = data?.tasks;
  const waiting = tasks ? Math.max(0, tasks.open - tasks.inProgress - tasks.blocked) : 0;
  const costs = data?.costs;
  const limited = costs !== undefined && costs.monthBudgetCents > 0;
  const used = costs?.monthUtilizationPercent ?? 0;

  return (
    <Panel
      id="overview"
      title="Overview"
      side="left"
      order={0}
      to="/dashboard"
      linkLabel="Open the dashboard"
      view={view}
      action="load the company overview"
      news={data ? `${running}/${tasks?.open}/${tasks?.inProgress}/${tasks?.blocked}/${tasks?.done}/${costs?.monthSpendCents}` : null}
      rows={4}
    >
      <div className="cmd-overview">
        <div className="cmd-overview__crew">
          <p>
            <span className="cmd-numeral">{running}</span>
            <span className="cmd-overview__of">
              {total === 0 ? "agents" : `of ${total} ${total === 1 ? "agent" : "agents"} working`}
              {exceptions ? <small>{exceptions}</small> : null}
            </span>
          </p>
          {crew?.length ? (
            <div className="cmd-ticks" aria-hidden="true">
              {crew.map((agent) => <i key={agent.id} data-status={agent.status} title={agent.name} />)}
            </div>
          ) : null}
        </div>

        {tasks ? (
          <>
            <dl className="cmd-figures">
              <Figure label="Open tasks" value={tasks.open} />
              <Figure label="In progress" value={tasks.inProgress} tone="running" />
              <Figure label="Blocked" value={tasks.blocked} tone="blocked" />
              <Figure label="Done" value={tasks.done} tone="done" />
            </dl>
            {tasks.open > 0 ? (
              <div className="cmd-split" aria-hidden="true">
                {tasks.inProgress > 0 ? <i data-tone="running" style={share(tasks.inProgress)} /> : null}
                {tasks.blocked > 0 ? <i data-tone="blocked" style={share(tasks.blocked)} /> : null}
                {waiting > 0 ? <i style={share(waiting)} /> : null}
              </div>
            ) : null}
          </>
        ) : null}

        {costs ? (
          <div className="cmd-spend" data-level={!limited ? undefined : used >= 100 ? "over" : used >= 80 ? "near" : undefined}>
            <p>
              <span>Spent this month</span>
              <span className="cmd-figure">
                {formatCents(costs.monthSpendCents)}
                {limited ? <span className="cmd-spend__limit"> of {formatBudget(costs.monthBudgetCents)}</span> : null}
              </span>
            </p>
            {limited ? (
              <div className="cmd-ruler" role="img" aria-label={`${Math.round(used)}% of the monthly budget is used`}>
                <i style={{ transform: `scaleX(${Math.min(1, used / 100)})` }} />
              </div>
            ) : <p className="cmd-spend__none">No monthly budget is set.</p>}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
