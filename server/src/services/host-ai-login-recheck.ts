import { and, eq, isNull, sql } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import type { HostAiLoginAdapterType } from "@paperclipai/shared";
import { requestAgentLifecycleRecheckInTransaction } from "../modules/agent-lifecycle/index.js";
import { logActivity } from "./activity-log.js";
import { DELIVERY_QUEUES, notifyDeliveryWork } from "./delivery-work-notifications.js";
import { agentRunsOnThisPc } from "./host-ai-login.js";

/**
 * An agent whose setup check failed while this PC was signed out waits for a
 * repair. For an agent without an AI connection the sign-in is that repair, as
 * saving the account is for the others. The sign-in belongs to the PC, so this
 * covers every company on it.
 */
export async function recheckAgentsAfterHostLogin(db: Db, adapterType: HostAiLoginAdapterType) {
  const waiting = await db.select({ id: agents.id, companyId: agents.companyId, defaultEnvironmentId: agents.defaultEnvironmentId })
    .from(agents)
    .where(and(
      eq(agents.adapterType, adapterType),
      eq(agents.lifecycleState, "verifying"),
      sql`${agents.lifecycleOperation}->>'retryRequired' = 'true'`,
      isNull(sql`${agents.runtimeConfig}->'aiConnection'`),
    ));
  for (const agent of waiting) {
    if (!await agentRunsOnThisPc(db, agent.defaultEnvironmentId)) continue;
    const requested = await db.transaction((tx) => requestAgentLifecycleRecheckInTransaction(tx,
      { companyId: agent.companyId, agentId: agent.id, configurationRepaired: true },
      () => notifyDeliveryWork(tx, DELIVERY_QUEUES.agentLifecycle)));
    if (requested) {
      await logActivity(db, {
        companyId: agent.companyId, actorType: "system", actorId: "host-login", agentId: agent.id,
        action: "agent.lifecycle_retried", entityType: "agent", entityId: agent.id, details: { reason: "pc_sign_in" },
      });
    }
  }
}
