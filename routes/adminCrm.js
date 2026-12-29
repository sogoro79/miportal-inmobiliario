import { parseDifferentDecision, parseUndoDifferentDecision } from "../utils/import/inmowebDifferentDecision.js";
import { parsePhotoReviewQuery, sendReviewPhoto } from "../utils/import/inmowebPhotoReview.js";
import { parseNewReviewQuery } from "../utils/import/inmowebNewReview.js";
import { INMOWEB_UNAVAILABLE, INMOWEB_UNAVAILABLE_MESSAGE } from "../utils/import/inmowebAvailability.js";
import express from "express";
import { delegatedTargetFilter, delegatedTargetFieldAllowed } from "../utils/import/delegatedTarget.js";
import { requireAdmin } from "../middleware/auth.js";
import { getPublicationAvailability } from "../utils/propertyCreation.js";
import { publicationTransactionOptions } from "../utils/publicationCapacity.js";
import { publicationPlanIsCurrent } from "../utils/publishEligibility.js";
import { maskFeedUrl } from "../utils/import/feedSecurity.js";
import { z } from "../utils/validation.js";

const id = z.string().regex(/^[a-fA-F0-9]{24}$/);
const selection = z.object({
  runId: id,
  externalIds: z.array(z.string().trim().min(1).max(200).refine(v => !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(v)))
    .min(1).max(10).refine(ids => new Set(ids).size === ids.length)
}).strict();
const applyChange = z.object({
  externalId: z.string().trim().min(1).max(200).refine(v => !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(v)),
  field: z.enum(["precio", "titulo", "descripcion", "habitaciones", "banos", "superficie", "tipoOperacion", "garaje", "piscina", "terraza"]),
  expectedContentRevision: z.number().int().min(0)
}).strict();
const duplicateDecision = z.object({
  externalId: z.string().trim().min(1).max(200).refine(v => !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(v)),
  propiedadId: id
}).strict();
const authorization = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(true), expressConsentConfirmed: z.literal(true) }).strict(),
  z.object({ enabled: z.literal(false) }).strict()
]);
const denied = () => Object.assign(new Error(), { code: "CRM_DELEGATION_DENIED", status: 403 });
const matchesSource = (source, userId, grant) => source && grant && source.activo === true &&
  source.feedType === "inmoweb" && grant.enabled === true && grant.provider === "inmoweb" &&
  String(grant.usuarioId) === String(userId) && String(source.usuarioId) === String(userId) &&
  String(grant.importSourceId) === String(source._id) && grant.sourceIdentityHash === source.feedUrlHash;

// Internal capability constructed from authenticated server state, never from request JSON.
export function delegatedContext({ actorAdminId, expiresAt, userId, grant, UsuarioModel, GrantModel }) {
  function filters(source) {
    if ((expiresAt != null && Date.now() >= expiresAt) || !matchesSource(source, userId, grant)) throw denied();
    return {
      actor: { _id: actorAdminId, activo: true, role: "admin" },
      target: delegatedTargetFilter(userId),
      consent: { _id: grant._id, usuarioId: userId, importSourceId: source._id, provider: "inmoweb",
        enabled: true, sourceIdentityHash: source.feedUrlHash }
    };
  }
  return {
    id: grant._id, actorAdminId,
    async assert(source, session) {
      const { actor, target, consent } = filters(source);
      // Sequential: concurrent Mongo operations on one transaction session are unsupported.
      for (const [model, filter] of [[UsuarioModel, actor], [UsuarioModel, target], [GrantModel, consent]]) {
        if (!await model.exists(filter).session(session || null)) throw denied();
      }
    },
    async fence(source, session) {
      if (!session) throw denied();
      const { actor, target, consent } = filters(source);
      const owner = await UsuarioModel.findOne(target).session(session);
      if (!owner) throw denied();
      if (!publicationPlanIsCurrent(owner)) {
        throw Object.assign(new Error(), { code: "SYNC_NEW_PLAN_REQUIRED", status: 403 });
      }
      // Serialize demotion/deactivation and revocation with publication. The shared
      // publication pipeline already fences the target user and the CRM source.
      for (const [model, filter, field] of [[UsuarioModel, actor, "crmDelegationFence"], [GrantModel, consent, "fence"]]) {
        const result = await model.updateOne(filter, { $inc: { [field]: 1 } }, { session, timestamps: false });
        if (result.matchedCount !== 1) throw denied();
      }
    }
  };
}

export function createAdminCrmRouter({ UsuarioModel, ImportSourceModel, GrantModel, PropiedadModel, DuplicateDecisionModel,
  ImportSyncRunModel, sourceManager, runSimulation, runNewImport, runInmowebChange, runReader, simulationLimits, importLimits, photoLimits = [] }) {
  const router = express.Router({ mergeParams: true });
  router.use(requireAdmin);
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!id.safeParse(req.params.userId).success || (Object.keys(req.query).length && !(req.method === "GET" && /^\/runs\/[a-fA-F0-9]{24}$/.test(req.path) && parseNewReviewQuery(req.query)) && !(req.method === "GET" && /^\/runs\/[a-fA-F0-9]{24}\/review-photo$/.test(req.path) && parsePhotoReviewQuery(req.query)))) {
      return res.status(400).json({ error: "Solicitud no válida." });
    }
    next();
  });
  async function load(req, includeInactive = false) {
    const userId = req.params.userId;
    const user = await UsuarioModel.findOne({ _id: userId })
      .select("_id nombre plan activo role planActivo planFechaFin trialAccepted trialEndDate professionalPromoStatus professionalPromoEndsAt").lean();
    if (!user || String(user._id) !== userId) {
      throw Object.assign(new Error(), { status: 404, code: "CRM_TARGET_NOT_FOUND" });
    }
    if (!delegatedTargetFieldAllowed(user, "role")) throw Object.assign(denied(), { code: "CRM_TARGET_NOT_ALLOWED" });
    if (!includeInactive && !delegatedTargetFieldAllowed(user, "activo")) throw Object.assign(denied(), { code: "CRM_TARGET_INACTIVE" });
    const source = await ImportSourceModel.findOne({ usuarioId: userId })
      .select("_id usuarioId feedType activo feedUrlHash feedUrlMasked").lean();
    if (source && String(source.usuarioId) !== userId) throw denied();
    const grant = await GrantModel.findOne({ usuarioId: userId, provider: "inmoweb", enabled: true })
      .select("+sourceIdentityHash").lean();
    return { user, source, grant, userId };
  }
  function handle(fn) {
    return async (req, res) => {
      try { await fn(req, res); }
      catch (err) {
        const status = err.code === "CRM_DELEGATION_DENIED" ? 403 : err.code === 11000 ? 409 :
          [400, 403, 404, 409, 429, 503, 504].includes(err.status) ? err.status : 500;
        res.status(status).json({ ...(["CRM_TARGET_NOT_FOUND", "CRM_TARGET_NOT_ALLOWED", "CRM_TARGET_INACTIVE"].includes(err.code) ? { code: err.code } : {}), error: status === 403 ? "Importación delegada no autorizada." :
          "No se pudo completar la operación. Consulta la revisión antes de volver a intentarlo." });
      }
    };
  }
  async function permitted(req) {
    const state = await load(req);
    const { source, userId, grant } = state;
    if (!matchesSource(source, userId, grant)) throw denied();
    const delegation = delegatedContext({ actorAdminId: req.user.id, expiresAt: req.adminTokenExpiresAt,
      userId, grant, UsuarioModel, GrantModel });
    await delegation.assert(source);
    return { ...state, delegation };
  }
  router.get("/source", handle(async (req, res) => {
    const { user, source, userId, grant } = await load(req, true);
    const capacity = await getPublicationAvailability(user, { usuarioId: userId, PropiedadModel });
    const configured = source?.activo === true && source.feedType === "inmoweb" && Boolean(source.feedUrlHash);
    res.json({ userId, nombre: user.nombre, sourceConfigured: configured, provider: source?.feedType || null,
      sourceState: !source ? "missing" : configured ? "configured" : "other_or_inactive",
      feedUrlMasked: source ? maskFeedUrl(source.feedUrlMasked) : null,
      active: delegatedTargetFieldAllowed(user, "activo"), grantActive: Boolean(grant), authorized: delegatedTargetFieldAllowed(user, "activo") && Boolean(matchesSource(source, userId, grant)),
      plan: capacity.plan, planActive: publicationPlanIsCurrent(user), available: capacity.cupoDisponible });
  }));
  // Bootstrap a source-bound grant and its source atomically. This endpoint
  // deliberately cannot edit or adopt a source, even for the same owner.
  router.post("/source", ...simulationLimits, handle(async (req, res) => {
    const parsed = z.object({ feedType: z.literal("inmoweb"), feedUrl: z.string().trim().url().max(2000),
      expressConsentConfirmed: z.literal(true) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Indica una URL válida y confirma la autorización expresa." });
    const { userId, source, grant } = await load(req);
    if (source || grant) return res.status(409).json({ error: "Revisa la fuente y la autorización existentes." });
    let prepared;
    try {
      prepared = await sourceManager.prepare(parsed.data.feedUrl, "inmoweb");
    } catch (error) {
      if (["INVALID_URL", "INVALID_PROTOCOL", "PRIVATE_HOST", "PRIVATE_IP"].includes(error.code)) {
        return res.status(400).json({ error: "La URL del feed no está permitida." });
      }
      throw error;
    }
    await Promise.all([ImportSourceModel.init(), GrantModel.init()]);
    const session = await UsuarioModel.startSession();
    try {
      await session.withTransaction(async () => {
        if (req.adminTokenExpiresAt != null && Date.now() >= req.adminTokenExpiresAt) throw denied();
        for (const filter of [{ _id: req.user.id, role: "admin", activo: true }, delegatedTargetFilter(userId)]) {
          const fenced = await UsuarioModel.updateOne(filter, { $inc: { crmDelegationFence: 1 } }, { session, timestamps: false });
          if (fenced.matchedCount !== 1) throw denied();
        }
        const created = await sourceManager.createInitialInmoweb(userId, prepared, session);
        await GrantModel.create([{ usuarioId: userId, importSourceId: created.id, sourceIdentityHash: created.hash,
          provider: "inmoweb", enabled: true, grantedBy: req.user.id, sourceConfiguredBy: req.user.id,
          grantedAt: new Date() }], { session });
      }, publicationTransactionOptions);
    } finally { await session.endSession(); }
    res.status(201).json({ configured: true, authorized: true, provider: "inmoweb", feedUrlMasked: prepared.feedUrlMasked });
  }));
  router.put("/authorization", handle(async (req, res) => {
    const body = authorization.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "Confirma la autorización expresa del titular." });
    const { userId, source, grant } = await load(req, !body.data.enabled);
    if (body.data.enabled) {
      if (!source || String(source.usuarioId) !== userId || source.feedType !== "inmoweb" || !source.activo || !source.feedUrlHash) throw denied();
      if (grant && !matchesSource(source, userId, grant)) throw denied();
      if (!grant) {
        await GrantModel.init();
        await GrantModel.create({ usuarioId: userId, importSourceId: source._id, sourceIdentityHash: source.feedUrlHash,
          provider: "inmoweb", enabled: true, grantedBy: req.user.id, grantedAt: new Date() });
      }
    } else if (grant) {
      await GrantModel.updateOne({ _id: grant._id, usuarioId: userId, enabled: true },
        { $set: { enabled: false, revokedBy: req.user.id, revokedAt: new Date() } });
    }
    res.json({ ok: true });
  }));
  router.post("/simulate", ...simulationLimits, handle(async (req, res) => {
    if (Object.keys(req.body || {}).length) return res.status(400).json({ error: "Solicitud no válida." });
    const { userId, source, delegation } = await permitted(req);
    let result;
    try { result = await runSimulation({ usuarioId: userId, importSourceId: source._id, delegation }); }
    catch (error) {
      const safeCodes = ["INMOWEB_TEMPORARILY_UNAVAILABLE", "CRM_PROVIDER_TEMPORARILY_BLOCKED",
        "SYNC_SOURCE_BUSY", "SYNC_SOURCE_NOT_FOUND", "SYNC_SOURCE_NOT_CONFIGURED"];
      if (safeCodes.includes(error.code)) {
        const status = error.code === INMOWEB_UNAVAILABLE ? 503 : [400, 403, 404, 409, 429, 503, 504].includes(error.status) ? error.status : 500;
        console.warn("[Admin CRM Simulation]", { phase: "run-simulation", provider: "inmoweb", safeCode: error.code, status });
        if (error.code === INMOWEB_UNAVAILABLE) return res.status(503).json({
          code: INMOWEB_UNAVAILABLE, errorCode: INMOWEB_UNAVAILABLE, error: INMOWEB_UNAVAILABLE_MESSAGE
        });
      }
      throw error;
    }
    await delegation.assert(source);
    res.json(await runReader.byId(result.runId, userId, delegation));
  }));
  router.post("/runs/:runId/review-different", ...importLimits, handle(async (req, res) => {
    const request = parseDifferentDecision(req.body);
    if (!id.safeParse(req.params.runId).success || !request) return res.status(400).json({ error: "Solicitud no válida." });
    const { userId, source, delegation } = await permitted(req);
    const run = await ImportSyncRunModel.findOne({ _id: req.params.runId, usuarioId: userId, importSourceId: source._id,
      feedType: "inmoweb", actorAdminId: delegation.actorAdminId, delegationId: delegation.id }).select("+plan").lean();
    if (!run) return res.status(404).json({ error: "Revisión no disponible." });
    res.json(await runReader.recordDifferent({ run, owner: userId, delegation }, request));
  }));
  router.post("/runs/:runId/undo-different", ...importLimits, handle(async (req, res) => {
    const request = parseUndoDifferentDecision(req.body);
    if (!id.safeParse(req.params.runId).success || !request || Object.keys(req.query || {}).length) return res.status(400).json({ error: "Solicitud no válida." });
    const { userId, source, delegation } = await permitted(req);
    const run = await ImportSyncRunModel.findOne({ _id: req.params.runId, usuarioId: userId, importSourceId: source._id,
      feedType: "inmoweb", actorAdminId: delegation.actorAdminId, delegationId: delegation.id }).select("+plan").lean();
    if (!run) return res.status(404).json({ error: "Revisión no disponible." });
    res.json(await runReader.undoDifferent({ run, owner: userId, delegation }, request));
  }));
  router.post("/runs/:runId/review-duplicate", handle(async (req, res) => {
    if (!id.safeParse(req.params.runId).success) return res.status(400).json({ error: "Revisión no válida." });
    const body = duplicateDecision.safeParse(req.body);
    if (!body.success || !DuplicateDecisionModel) return res.status(400).json({ error: "Selección no válida." });
    const { userId, source, delegation } = await permitted(req);
    let query = ImportSyncRunModel.findOne({ _id: req.params.runId, usuarioId: userId, importSourceId: source._id,
      feedType: "inmoweb", actorAdminId: delegation.actorAdminId, delegationId: delegation.id });
    if (query?.select) query = query.select("+plan");
    if (query?.lean) query = query.lean();
    const run = await query;
    if (!run) return res.status(404).json({ error: "Revisión no encontrada." });
    const reviewed = await runReader.evaluate(run, userId, source, delegation,
      { review: "duplicates", externalId: body.data.externalId });
    const candidate = reviewed?.newReviews?.find(row => row.externalId === body.data.externalId)?.candidates
      ?.find(row => row.candidateId === body.data.propiedadId);
    if (!candidate) return res.status(409).json({ error: "El candidato ya no pertenece a esta revisión. Vuelve a simular." });
    const property = await PropiedadModel.findOne({ _id: body.data.propiedadId, usuarioId: userId }).select("_id").lean();
    if (!property) return res.status(409).json({ error: "El anuncio relacionado ya no está disponible." });
    await delegation.assert(source);
    await DuplicateDecisionModel.updateOne({ usuarioId: userId, importSourceId: source._id, externalId: body.data.externalId },
      { $set: { propiedadId: property._id, reviewedBy: delegation.actorAdminId, reviewedAt: new Date(),
        sourceIdentityHash: source.feedUrlHash, active: true } }, { upsert: true, runValidators: true });
    res.json({ ok: true });
  }));

  router.post("/runs/:runId/apply-change", handle(async (req, res) => {
    if (!id.safeParse(req.params.runId).success) return res.status(400).json({ error: "Revisión no válida." });
    const body = applyChange.safeParse(req.body);
    if (!body.success || typeof runInmowebChange !== "function") return res.status(400).json({ error: "Cambio no válido." });
    const { userId, source, delegation } = await permitted(req);
    const result = await runInmowebChange({ usuarioId: userId, runId: req.params.runId, ...body.data, delegation });
    await delegation.assert(source);
    res.json(result);
  }));

  router.post("/import-new", ...importLimits, handle(async (req, res) => {
    const body = selection.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "Selección no válida." });
    const { userId, user, delegation } = await permitted(req);
    if (!publicationPlanIsCurrent(user)) {
      return res.status(403).json({ error: "El plan del titular no permite publicar." });
    }
    // Record pre-claim failures too. Until the pipeline validates the selection,
    // client-supplied references must not be written to logs. Claimed selections
    // and individual outcomes are stored in the run receipt.
    const audit = { action: "import-new", actorAdminId: delegation.actorAdminId, targetUserId: userId,
      runId: body.data.runId, requestedCount: body.data.externalIds.length };
    try {
      const result = await runNewImport({ ...body.data, usuarioId: userId, delegation });
      console.info("[Admin CRM]", { ...audit, at: new Date().toISOString(), outcome: result.newImport.status,
        alreadyImported: result.alreadyImported, counts: result.newImport.counts });
      res.json(result);
    } catch (err) {
      console.warn("[Admin CRM]", { ...audit, at: new Date().toISOString(), outcome: "not-confirmed" });
      throw err;
    }
  }));
  router.get("/runs/:runId/review-photo", ...photoLimits, handle(async (req, res) => {
    const request = parsePhotoReviewQuery(req.query);
    if (!id.safeParse(req.params.runId).success || !request) return res.status(400).json({ error: "Solicitud no válida." });
    const { userId, source, delegation } = await permitted(req);
    const run = await ImportSyncRunModel.findOne({ _id: req.params.runId, usuarioId: userId, importSourceId: source._id,
      feedType: "inmoweb", actorAdminId: delegation.actorAdminId, delegationId: delegation.id }).select("+plan").lean();
    if (!run) return res.status(404).json({ error: "Foto no disponible." });
    return sendReviewPhoto(res, await runReader.photo({ run, owner: userId, delegation }, request));
  }));
  router.get("/runs/:runId", handle(async (req, res) => {
    if (!id.safeParse(req.params.runId).success) return res.status(400).json({ error: "Revisión no válida." });
    const { userId, source, delegation } = await permitted(req);
    const run = await ImportSyncRunModel.findOne({ _id: req.params.runId, usuarioId: userId, importSourceId: source._id,
      feedType: "inmoweb", actorAdminId: delegation.actorAdminId, delegationId: delegation.id }).select("+plan").lean();
    if (!run) return res.status(404).json({ error: "Revisión no encontrada." });
    res.json(await runReader.evaluate(run, userId, source, delegation, parseNewReviewQuery(req.query)));
  }));
  return router;
}
