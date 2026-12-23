import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AttentionItem } from "@paperclipai/shared";
import { approvalsApi } from "@/api/approvals";
import { describeError } from "@/api/errors";
import { useQueryView } from "@/components/QueryView";
import { StatusGlyph } from "@/components/StatusGlyph";
import { useToastActions } from "@/context/ToastContext";
import { attentionDetailLine, attentionStatus, attentionTaskRef, sourceMeta } from "@/lib/attention";
import { invalidateAttentionRecordViews } from "@/lib/attention-record-views";
import { Link } from "@/lib/router";
import { timeAgo } from "@/lib/timeAgo";
import { Empty, Panel } from "../Panel";
import { isPlainApproval, useRequests } from "../queries";

function Request({ companyId, item }: { companyId: string; item: AttentionItem }) {
  const queryClient = useQueryClient();
  const { pushToast } = useToastActions();
  const { label } = sourceMeta(item.sourceKind);
  const title = item.subject.title ?? label;
  const answer = useMutation({
    mutationFn: (approve: boolean) => approve ? approvalsApi.approve(item.subject.id) : approvalsApi.reject(item.subject.id),
    onSuccess: (_approval, approve) => {
      invalidateAttentionRecordViews(queryClient, companyId, item);
      pushToast({ title: approve ? "Approved" : "Rejected", body: title, tone: "success" });
    },
    onError: (error, approve) => {
      const { body } = describeError(error, { action: approve ? "approve this request" : "reject this request" });
      pushToast({ title: approve ? "Could not approve the request" : "Could not reject the request", body, tone: "error" });
    },
  });
  // The card stays until the refreshed list arrives without it.
  const settled = answer.isPending || answer.isSuccess;
  const status = attentionStatus(item);
  const task = attentionTaskRef(item);
  const detail = attentionDetailLine(item) ?? item.whyNow;

  return (
    <li className="cmd-request" data-kind={status}>
      <Link to={item.subject.href ?? "/decisions"} className="cmd-request__open" disableIssueQuicklook>
        <StatusGlyph status={status} />
        <span className="cmd-row__main">
          <span className="cmd-row__title">{title}</span>
          {detail ? <span className="cmd-request__why">{detail}</span> : null}
          <span className="cmd-row__detail">
            <span>{label}</span>
            {task ? <span className="cmd-id">{task.identifier}</span> : null}
            <time dateTime={String(item.activityAt)}>{timeAgo(item.activityAt)}</time>
          </span>
        </span>
      </Link>
      {isPlainApproval(item) ? (
        <div className="cmd-request__answers">
          <button type="button" className="cmd-button" disabled={settled} onClick={() => answer.mutate(false)}>Reject</button>
          <button type="button" className="cmd-button" data-operator disabled={settled} onClick={() => answer.mutate(true)}>
            {answer.isPending && answer.variables ? "Approving…" : "Approve"}
          </button>
        </div>
      ) : null}
    </li>
  );
}

export function AttentionPanel({ companyId }: { companyId: string }) {
  const { query, requests } = useRequests(companyId);
  const view = useQueryView(query);
  return (
    <Panel
      id="attention"
      title="Needs you"
      side="right"
      order={0}
      count={requests?.length || null}
      waiting
      to="/decisions"
      linkLabel="Open the inbox"
      view={view}
      action="load what needs you"
      news={requests && requests.map((item) => item.id).join()}
      empty={requests?.length === 0
        ? <Empty title="Nothing waits for you">Approvals, questions and failed runs show up here the moment they need you.</Empty>
        : undefined}
    >
      <ul>
        {requests?.map((item) => <Request key={item.id} companyId={companyId} item={item} />)}
      </ul>
    </Panel>
  );
}
