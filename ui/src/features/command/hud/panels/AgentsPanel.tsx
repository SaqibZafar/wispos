import { useMemo } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useQueryView } from "@/components/QueryView";
import { Link } from "@/lib/router";
import { agentUrl } from "@/lib/utils";
import type { CoreAgent } from "../../contract";
import { Elapsed } from "../clock";
import { Empty, Panel } from "../Panel";
import { useChats, useCrew, useTaskIndex } from "../queries";

const ORDER: Record<CoreAgent["status"], number> = { running: 0, error: 1, paused: 2, idle: 3 };
const LABEL: Record<CoreAgent["status"], string> = { running: "Working", error: "Error", paused: "Paused", idle: "Ready" };

export function AgentsPanel({ companyId, onHire }: { companyId: string; onHire: () => void }) {
  const { query, crew, runOf, queued } = useCrew(companyId);
  const view = useQueryView(query);
  const { data: tasks } = useTaskIndex(companyId);
  const chats = useChats();
  const titles = useMemo(() => new Map(tasks?.map((task) => [task.id, task.title])), [tasks]);
  const byId = useMemo(() => new Map(query.data?.map((agent) => [agent.id, agent])), [query.data]);
  const sorted = useMemo(
    () => crew && [...crew].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name)),
    [crew],
  );

  return (
    <Panel
      id="agents"
      title="Agents"
      side="left"
      order={1}
      count={crew?.length || null}
      to="/agents/all"
      linkLabel="Open all agents"
      view={view}
      action="load your agents"
      news={crew && crew.map((agent) => `${agent.id}:${agent.status}`).join()}
      empty={crew?.length === 0 ? (
        <Empty
          title="No agents yet"
          action={<button type="button" className="cmd-button" onClick={onHire}>Create your first agent</button>}
        >
          Agents do the work: they take tasks, report back and ask when they need you.
        </Empty>
      ) : undefined}
    >
      <ul>
        {sorted?.map(({ id, name, status }) => {
          const agent = byId.get(id)!;
          const run = status === "running" ? runOf.get(id) : undefined;
          const work = run?.issueId ? titles.get(run.issueId) ?? (chats.has(run.issueId) ? "Answering you" : undefined) : undefined;
          const detail = work
            ?? (agent.status === "pending_approval" ? "Waits for your approval" : queued.has(id) ? "Next task is queued" : agent.title);
          return (
            <li key={id}>
              <Link to={agentUrl(agent)} className="cmd-row">
                <AgentAvatar agent={agent} name={name} size={32} />
                <span className="cmd-row__main">
                  <span className="cmd-row__title">{name}</span>
                  {detail ? <span className="cmd-row__detail">{detail}</span> : null}
                </span>
                <span className="cmd-row__side">
                  <span className="cmd-status" data-status={status}>{LABEL[status]}</span>
                  {run?.startedAt ? <Elapsed since={run.startedAt} /> : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
