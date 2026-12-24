import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { Db } from "@paperclipai/db";
import {
  COMMANDER_FILE_IDS,
  DEFAULT_COMMANDER_SETTINGS,
  askCommanderSchema,
  commanderConversationQuerySchema,
  decideCommanderConfirmationsSchema,
  prepareCommanderSchema,
  restoreCommanderFileSchema,
  updateCommanderFileSchema,
  updateCommanderSettingsSchema,
  type CommanderEvent,
  type CommanderFile,
  type CommanderFileId,
  type CommanderState,
  type DeploymentMode,
} from "@paperclipai/shared";
import { HttpError, conflict, forbidden, notFound, tooManyRequests, unprocessable } from "../errors.js";
import { validate } from "../middleware/validate.js";
import {
  CommanderBusy,
  CommanderClosed,
  CommanderConflict,
  CommanderNotFound,
  FileConflict,
  FileRefused,
  type Commander,
} from "../modules/commander/index.js";
import { actingThrough } from "../services/acting-through.js";
import { instanceSettingsService, logActivity } from "../services/index.js";
import { getActorInfo } from "./authz.js";

const NOT_LOCAL: CommanderState = {
  unavailable: "not_local", settings: DEFAULT_COMMANDER_SETTINGS, engines: [], open: [], confirmations: [],
};

const fileIdSchema = z.enum(COMMANDER_FILE_IDS);

type Actor = Pick<ReturnType<typeof getActorInfo>, "actorType" | "actorId" | "agentId" | "runId">;

/** Each company's activity shows it, since the commander stands above all of them. Never the text. */
async function logCommanderChange(db: Db, { actorType, actorId, agentId, runId }: Actor, action: string, details: Record<string, unknown>): Promise<void> {
  const companyIds = await instanceSettingsService(db).listCompanyIds();
  await Promise.all(companyIds.map((companyId) => logActivity(db, {
    companyId, actorType, actorId, agentId, runId, action, entityType: "commander", entityId: "commander", details,
  })));
}

const fileDetails = (file: CommanderFile) => ({ file: file.path, bytes: Buffer.byteLength(file.content) });

/** A change of a file that no request made: the commander works with the authority of the person at this computer. */
export const logCommanderFileChange = (db: Db, file: CommanderFile): Promise<void> =>
  logCommanderChange(db, { actorType: "user", actorId: "local-board", agentId: null, runId: null }, "commander.file_updated", fileDetails(file));

/**
 * The commander above all companies: Wisp or Ultron. It acts with the
 * authority of the person at this computer, so only that person reaches it,
 * and only on a local installation. Not an agent, and not the commander
 * itself through its own tools.
 */
export function commanderRoutes(db: Db, commander: Commander | null, opts: { deploymentMode: DeploymentMode }) {
  const router = Router();

  const isOperator = (req: Request) =>
    commander !== null && opts.deploymentMode === "local_trusted"
    && req.actor.type === "board" && req.actor.source === "local_implicit" && actingThrough() === null;

  const operator = (req: Request): Commander => {
    if (!isOperator(req)) throw forbidden("Only the person at this computer can reach Wisp and Ultron.");
    return commander!;
  };

  const fileId = (req: Request): CommanderFileId => {
    const parsed = fileIdSchema.safeParse(req.params.fileId);
    if (!parsed.success) throw notFound("There is no such file.");
    return parsed.data;
  };

  const exchangeId = (req: Request): string => {
    const parsed = z.uuid().safeParse(req.params.id);
    if (!parsed.success) throw notFound("There is no such exchange.");
    return parsed.data;
  };

  const logChange = (req: Request, action: string, details: Record<string, unknown>) => logCommanderChange(db, getActorInfo(req), action, details);

  const answerFileError = (res: Response, error: unknown) => {
    if (error instanceof FileConflict) {
      res.status(409).json({ error: error.message, file: error.current });
      return;
    }
    if (error instanceof FileRefused) throw unprocessable(error.message);
    throw error;
  };

  const translate = (error: unknown): never => {
    if (error instanceof CommanderNotFound) throw notFound(error.message);
    if (error instanceof CommanderBusy) throw tooManyRequests(error.message);
    if (error instanceof CommanderConflict) throw conflict(error.message);
    if (error instanceof CommanderClosed) throw new HttpError(503, error.message);
    throw error;
  };

  router.get("/commander", async (req, res) => {
    res.json(isOperator(req) ? await commander!.state() : NOT_LOCAL);
  });

  router.post("/commander/prepare", validate(prepareCommanderSchema), (req, res) => {
    operator(req).prepare(req.body.persona);
    res.status(204).end();
  });

  router.patch("/commander/settings", validate(updateCommanderSettingsSchema), async (req, res) => {
    const settings = await operator(req).updateSettings(req.body);
    await logChange(req, "commander.settings_updated", { ...settings, changedKeys: Object.keys(req.body).sort() });
    res.json(settings);
  });

  router.get("/commander/files", async (req, res) => {
    res.json(await operator(req).readFiles());
  });

  router.put("/commander/files/:fileId", validate(updateCommanderFileSchema), async (req, res) => {
    const id = fileId(req);
    try {
      const file = await operator(req).writeFile(id, req.body.content, req.body.baseHash);
      await logChange(req, "commander.file_updated", fileDetails(file));
      res.json(file);
    } catch (error) {
      answerFileError(res, error);
    }
  });

  router.get("/commander/files/:fileId/versions", async (req, res) => {
    res.json(await operator(req).fileVersions(fileId(req)));
  });

  router.get("/commander/files/:fileId/versions/:version", async (req, res) => {
    const content = await operator(req).readFileVersion(fileId(req), String(req.params.version));
    if (content === null) throw notFound("There is no such version.");
    res.json({ content });
  });

  router.post("/commander/files/:fileId/restore", validate(restoreCommanderFileSchema), async (req, res) => {
    const id = fileId(req);
    try {
      const file = await operator(req).restoreFile(id, req.body.version, req.body.baseHash).catch(translate);
      await logChange(req, "commander.file_restored", { ...fileDetails(file), version: req.body.version });
      res.json(file);
    } catch (error) {
      answerFileError(res, error);
    }
  });

  router.get("/commander/conversation", async (req, res) => {
    const query = commanderConversationQuerySchema.parse(req.query);
    res.json(await operator(req).conversation(query));
  });

  router.post("/commander/conversation/fresh", async (req, res) => {
    await operator(req).startFresh();
    await logChange(req, "commander.conversation_restarted", {});
    res.status(204).end();
  });

  router.post("/commander/exchanges", validate(askCommanderSchema), async (req, res) => {
    res.json(await operator(req).ask(req.body).catch(translate));
  });

  router.post("/commander/exchanges/:id/stop", async (req, res) => {
    res.json(await operator(req).stop(exchangeId(req)).catch(translate));
  });

  router.post("/commander/confirmations/decide", validate(decideCommanderConfirmationsSchema), async (req, res) => {
    res.json(await operator(req).decide(req.body).catch(translate));
  });

  router.get("/commander/exchanges/:id/events", async (req, res) => {
    const current = operator(req);
    const id = exchangeId(req);
    let started = false;
    const write = (event: CommanderEvent) => {
      if (!started) {
        started = true;
        // Each line at once: no proxy buffering, and no compression that waits for more.
        res.writeHead(200, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          "X-Accel-Buffering": "no",
        });
      }
      if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    const following = await current.follow(id, write).catch(translate);
    res.on("close", following.leave);
    await following.ended;
    res.off("close", following.leave);
    if (!res.writableEnded) res.end();
  });

  return router;
}
