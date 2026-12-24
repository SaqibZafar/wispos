import { notifyIssueRecovery } from "./issue-recovery-notifications.js";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { issueComments, type Db } from "@paperclipai/db";
import { DELIVERY_QUEUES, notifyDeliveryWork } from "./delivery-work-notifications.js";
import { actingThrough } from "./acting-through.js";

type WriteDb = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export function insertIssueComment(
  db: WriteDb,
  input: PgInsertValue<typeof issueComments> & { companyId: string },
): Promise<Array<typeof issueComments.$inferSelect>> {
  // A person's comment that the commander wrote for them carries its name, as a profile does.
  const through = input.authorType === "user" && !input.actorProfile ? actingThrough() : null;
  if (through) input = { ...input, actorProfile: through };
  return db.transaction(async tx => {
    await notifyIssueRecovery(tx, { companyId: input.companyId,
      issueId: typeof input.issueId === "string" ? input.issueId : undefined });
    await notifyDeliveryWork(tx, DELIVERY_QUEUES.dotEvents, `company:${input.companyId}`);
    return tx.insert(issueComments).values(input).returning();
  });
}
