import { useMemo } from "react";
import type { CompactIssue } from "@paperclipai/shared";
import { useQueryView } from "@/components/QueryView";
import { StatusIcon } from "@/components/StatusIcon";
import { useDialogActions } from "@/context/DialogContext";
import { Link } from "@/lib/router";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { Empty, Panel } from "../Panel";
import { useCrew, useTaskIndex, useUserProfiles } from "../queries";

/** What moves or is stuck comes first; the rest of the list lives on the tasks page. */
const RANK: Partial<Record<CompactIssue["status"], number>> = { in_progress: 0, blocked: 1, in_review: 2, todo: 3 };
const SHOWN = 14;

export function TasksPanel({ companyId }: { companyId: string }) {
  const query = useTaskIndex(companyId);
  const view = useQueryView(query);
  const { query: agents } = useCrew(companyId);
  const users = useUserProfiles(companyId);
  const { openNewIssue } = useDialogActions();
  const agentNames = useMemo(() => new Map(agents.data?.map((agent) => [agent.id, agent.name])), [agents.data]);
  const active = useMemo(() => query.data
    ?.filter((task) => task.status in RANK)
    .sort((a, b) => RANK[a.status]! - RANK[b.status]! || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
  [query.data]);
  const waiting = query.data?.filter((task) => task.status === "backlog").length ?? 0;
  const moving = active?.filter((task) => task.status !== "todo").length;

  return (
    <Panel
      id="tasks"
      title="Active tasks"
      side="left"
      order={2}
      count={moving || null}
      to="/issues"
      linkLabel="Open all tasks"
      view={view}
      action="load your tasks"
      news={active && active.slice(0, SHOWN).map((task) => `${task.id}:${task.status}`).join()}
      empty={active?.length === 0 ? (
        <Empty
          title={waiting ? `${waiting} ${waiting === 1 ? "task is" : "tasks are"} in the backlog` : query.data?.length ? "Every task is finished" : "No tasks yet"}
          action={<button type="button" className="cmd-button" onClick={() => openNewIssue()}>Create a task</button>}
        >
          {waiting
            ? "Nobody has started them. Open the task list to assign one."
            : "Say what you need or write it down as a task, and an agent picks it up."}
        </Empty>
      ) : undefined}
    >
      <ul>
        {active?.slice(0, SHOWN).map((task) => {
          // No name yet is not the same as nobody.
          const owner = task.assigneeAgentId ? agentNames.get(task.assigneeAgentId)
            : task.assigneeUserId ? users.get(task.assigneeUserId)?.label
              : "Nobody assigned";
          return (
            <li key={task.id}>
              <Link to={`/issues/${task.identifier ?? task.id}`} className="cmd-row" disableIssueQuicklook>
                <StatusIcon {...taskStatusIconProps(task)} />
                <span className="cmd-row__main">
                  <span className="cmd-row__title">{task.title}</span>
                  <span className="cmd-row__detail">
                    {task.identifier ? <span className="cmd-id">{task.identifier}</span> : null}
                    {owner}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
