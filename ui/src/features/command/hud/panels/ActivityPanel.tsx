import { useMemo } from "react";
import { deriveProjectUrlKey, type ActivityEvent } from "@paperclipai/shared";
import { useQueryView } from "@/components/QueryView";
import { useHasCompanyLiveConnection } from "@/context/LiveUpdatesProvider";
import { activityActingThrough, formatActivityVerb } from "@/lib/activity-format";
import { Link } from "@/lib/router";
import { Empty, Panel } from "../Panel";
import { useActivity, useChats, useCrew, useTaskIndex, useUserProfiles } from "../queries";
import { feedOf, feedSubject } from "./feed";

const ROWS = 10;

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function shortTime(value: string | Date) {
  const at = new Date(value);
  return at.toDateString() === new Date().toDateString() ? TIME.format(at) : DAY.format(at);
}

const text = (value: unknown) => typeof value === "string" && value ? value : null;

function destination(event: ActivityEvent, name: string | null): string | null {
  switch (event.entityType) {
    case "issue": return `/issues/${name ?? event.entityId}`;
    case "agent": return `/agents/${event.entityId}`;
    case "project": return `/projects/${deriveProjectUrlKey(name, event.entityId)}`;
    case "goal": return `/goals/${event.entityId}`;
    case "approval": return `/approvals/${event.entityId}`;
    case "commander": return "/commander";
    case "heartbeat_run": {
      const agentId = text(event.details?.agentId);
      return agentId && `/agents/${agentId}/runs/${event.entityId}`;
    }
    default: return null;
  }
}

export function ActivityPanel({ companyId }: { companyId: string }) {
  const query = useActivity(companyId);
  const view = useQueryView(query);
  const live = useHasCompanyLiveConnection(companyId);
  const { query: agents } = useCrew(companyId);
  const { data: tasks } = useTaskIndex(companyId);
  const users = useUserProfiles(companyId);
  const agentMap = useMemo(() => new Map(agents.data?.map((agent) => [agent.id, agent])), [agents.data]);
  const taskMap = useMemo(() => new Map(tasks?.map((task) => [task.id, task])), [tasks]);
  const chats = useChats();
  const feed = useMemo(() => query.data && feedOf(query.data).slice(0, ROWS), [query.data]);

  return (
    <Panel
      id="activity"
      title="Activity"
      side="right"
      order={1}
      to="/activity"
      linkLabel="Open the full activity log"
      view={view}
      action="load recent activity"
      news={feed?.[0]?.id ?? null}
      rows={5}
      empty={feed?.length === 0
        ? <Empty title="Nothing has happened yet">{live ? "This feed is live: new events appear by themselves." : "Events appear here as your agents work."}</Empty>
        : undefined}
    >
      <ol className="cmd-feed">
        {feed?.map((event) => {
          const task = event.entityType === "issue" ? taskMap.get(event.entityId) : undefined;
          const chat = event.entityType === "issue" ? chats.get(event.entityId) : undefined;
          const runAgent = event.entityType === "heartbeat_run" ? agentMap.get(text(event.details?.agentId) ?? "") : undefined;
          const name = task?.identifier ?? agentMap.get(event.entityId)?.name ?? null;
          const subject = feedSubject(event, { title: task?.title ?? chat?.title ?? runAgent?.name ?? agentMap.get(event.entityId)?.name ?? null });
          const actor = event.actorType === "agent" ? agentMap.get(event.actorId)?.name ?? "An agent"
            : event.actorType === "user" ? activityActingThrough(event) ?? users.get(event.actorId)?.label ?? "Someone"
              : "WispOS";
          const to = chat?.conversationAgentId ? `/chats/${chat.conversationAgentId}` : destination(event, name);
          const line = (
            <>
              <time className="cmd-figure" dateTime={new Date(event.createdAt).toISOString()}>{shortTime(event.createdAt)}</time>
              <span className="cmd-feed__text">
                <b data-operator={event.actorType === "user" || undefined}>{actor}</b>{" "}
                {formatActivityVerb(event.action, event.details, { agentMap, userProfileMap: users })}
                {subject ? <> <span className="cmd-feed__subject">{subject}</span></> : null}
              </span>
            </>
          );
          return (
            <li key={event.id}>
              {to ? <Link to={to} className="cmd-row" disableIssueQuicklook>{line}</Link> : <div className="cmd-row">{line}</div>}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
