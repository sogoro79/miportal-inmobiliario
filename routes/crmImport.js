import { parseDifferentDecision, parseUndoDifferentDecision } from "../utils/import/inmowebDifferentDecision.js";
import InmowebDifferentDecision from "../models/InmowebDifferentDecision.js";
import { parsePhotoReviewQuery, sendReviewPhoto } from "../utils/import/inmowebPhotoReview.js";
import { parseNewReviewQuery } from "../utils/import/inmowebNewReview.js";
import { createAdminCrmRouter } from "./adminCrm.js";
import CrmDelegation from "../models/CrmDelegation.js";
import { createInmowebRunReader } from "../utils/import/inmowebRunView.js";
import { createInmowebChangeApplier } from "../utils/import/inmowebApplyChange.js";
import ProviderSnapshot from "../models/ProviderSnapshot.js";
import { createProviderSnapshots, SNAPSHOT_REQUIRED, SNAPSHOT_MESSAGE } from "../utils/import/providerSnapshots.js";
import { INMOWEB_UNAVAILABLE, INMOWEB_UNAVAILABLE_MESSAGE } from "../utils/import/inmowebAvailability.js";
import { createFeedAccess, PROVIDER_BLOCKED, PROVIDER_MESSAGE } from "../utils/import/feedAccess.js";
import express from "express";
import Propiedad from "../models/Propiedad.js";
import Usuario from "../models/Usuario.js";
import ImportSource from "../models/ImportSource.js";
import ImportSyncRun from "../models/ImportSyncRun.js";
import InmowebDuplicateDecision from "../models/InmowebDuplicateDecision.js";
import { createSelectedImporter, feedHash, validateImportProperty, ImportError } from "../utils/import/selectedImport.js";
import { requireAuth } from "../middleware/auth.js";
import { requireCrmAccess } from "../middleware/crmAccess.js";
import { securityRateLimits } from "../utils/security.js";
import {
  DEFAULT_MAX_PREVIEW_PROPERTIES,
  FeedSecurityError
} from "../utils/import/feedSecurity.js";
import { FeedFetchError, fetchFeedXml as defaultFetchFeedXml } from "../utils/import/feedFetcher.js";
import { decryptFeedUrl } from "../utils/import/feedUrlCrypto.js";
import { analyzeFeedXml, detectFeedType, buildFeedSnapshot } from "../utils/importers/importerRegistry.js";
import { safeInmowebPreview, safeAnalysisErrorCode } from "../utils/import/inmowebPreview.js";
import { getPublicationAvailability } from "../utils/propertyCreation.js";
import { getLimiteFotosPlan, planTieneLimiteFotos } from "../utils/planLimits.js";
import { getPlanParaFotos } from "../utils/publishEligibility.js";
import { z } from "../utils/validation.js";
import { createBatchBudget, MAX_BATCH_PROPERTIES } from "../utils/import/importBudget.js";
import { createSyncSimulator, safeSimulationCode } from "../utils/import/syncSimulation.js";
import { createSyncSourceManager } from "../utils/import/syncSource.js";
import { createSyncEnroller } from "../utils/import/syncEnroll.js";
import { safeRunSummary } from "../utils/import/syncPlan.js";
import { createSyncApplier } from "../utils/import/syncApply.js";
import { createSyncNewImporter, safeNewFailureCode } from "../utils/import/syncImportNew.js";
import { createMissingHider } from "../utils/import/syncHideMissing.js";
import { safeMissingHideCode } from "../utils/import/missingHideState.js";
import { createReappearedRestorer } from "../utils/import/syncRestoreReappeared.js";
import { safeRestoreCode, validRestoreExternalId } from "../utils/import/reappearedRestoreState.js";
import { assertInmowebNewEnabled } from "../utils/import/inmowebPolicy.js";

const analyzeSchema = z.object({
  feedUrl: z.string().trim().url().max(2000),
  feedType: z.enum(["generic_xml", "inmoweb", "auto"]).optional()
}).strict();

const importSchema = z.object({
  feedUrl: z.string().trim().url().max(2000),
  selectedExternalIds: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_BATCH_PROPERTIES)
}).strict();

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function normalizarErrorFeed(error) {
  if (error?.code === INMOWEB_UNAVAILABLE) return { status: 503, error: INMOWEB_UNAVAILABLE_MESSAGE };
  if (error?.code === PROVIDER_BLOCKED) return { status: 503, error: PROVIDER_MESSAGE };
  if (error instanceof FeedSecurityError) {
    return { status: 400, error: error.message };
  }
  if (error instanceof FeedFetchError) {
    const status = error.code === "FEED_TIMEOUT" ? 504 : 400;
    return { status, error: error.message };
  }
  if (["XML_INVALID", "XML_EMPTY", "UNSUPPORTED_FEED_TYPE", "INMOWEB_FORMAT_UNRECOGNIZED", "INMOWEB_INVALID_PREVIEW_LIMIT"].includes(error?.code)) {
    return { status: 400, error: error.message };
  }
  return { status: 500, error: "No se pudo analizar el feed XML." };
}

function crearResumenFotos(propiedad, { limiteFotos, fotosIlimitadas }) {
  const fotosDisponibles = Array.isArray(propiedad.fotos) ? propiedad.fotos.length : 0;
  return {
    fotosDisponibles,
    fotosImportables: fotosIlimitadas ? fotosDisponibles : Math.min(fotosDisponibles, limiteFotos || 0)
  };
}

export function createCrmImportRouter({
  fetchFeedXml = defaultFetchFeedXml,
  feedAccessNow = Date.now,
  GrantModel = CrmDelegation,
  UsuarioModel = Usuario,
  PropiedadModel = Propiedad,
  ImportSourceModel = ImportSource,
  ImportSyncRunModel = ImportSyncRun,
  ProviderSnapshotModel = ProviderSnapshot,
  DuplicateDecisionModel = null,
  DifferentDecisionModel = null,
  simulateSync,
  enrollSync,
  applySync,
  importNewSync,
  applyInmowebChange,
  hideMissingSync,
  restoreReappearedSync,
  restoreRateLimitMiddleware = securityRateLimits.crmSyncApply,
  restoreUserRateLimitMiddleware = securityRateLimits.crmSyncApplyByUser,
  hideMissingRateLimitMiddleware = securityRateLimits.crmSyncHideMissing,
  hideMissingUserRateLimitMiddleware = securityRateLimits.crmSyncHideMissingByUser,
  newImportRateLimitMiddleware = securityRateLimits.crmSyncImportNew,
  newImportUserRateLimitMiddleware = securityRateLimits.crmSyncImportNewByUser,
  applyRateLimitMiddleware = securityRateLimits.crmSyncApply,
  applyUserRateLimitMiddleware = securityRateLimits.crmSyncApplyByUser,
  syncSourceManager,
  importSelected,
  importRateLimitMiddleware = securityRateLimits.crmImport,
  importUserRateLimitMiddleware = securityRateLimits.crmImportByUser,
  rateLimitMiddleware = securityRateLimits.crmImportAnalyze,
  userRateLimitMiddleware = securityRateLimits.crmImportAnalyzeByUser,
  env = process.env
} = {}) {
  const router = express.Router();
  const providerSnapshots = createProviderSnapshots({ now: feedAccessNow, SnapshotModel: ProviderSnapshotModel, env });
  fetchFeedXml = createFeedAccess({ fetchXml: fetchFeedXml, snapshots: providerSnapshots, now: feedAccessNow,
    instance: env.RENDER_INSTANCE_ID || "process", version: env.RENDER_GIT_COMMIT || "unknown" });
  const runImport = importSelected || createSelectedImporter({ UsuarioModel, PropiedadModel, ImportSourceModel, env });
  const runSimulation = simulateSync || createSyncSimulator({ ImportSourceModel, ImportSyncRunModel, PropiedadModel, UsuarioModel, fetchXml: fetchFeedXml, providerSnapshots, env });
  const runEnrollment = enrollSync || createSyncEnroller({ ImportSourceModel, PropiedadModel, fetchXml: fetchFeedXml });
  const runApply = applySync || createSyncApplier({ ImportSourceModel, ImportSyncRunModel, PropiedadModel, fetchXml: fetchFeedXml });
  const runNewImport = importNewSync || createSyncNewImporter({ ImportSourceModel, ImportSyncRunModel,
    PropiedadModel, UsuarioModel, DuplicateDecisionModel, fetchXml: fetchFeedXml, providerSnapshots, env });
  const runInmowebChange = applyInmowebChange || createInmowebChangeApplier({
    PropiedadModel, ImportSourceModel, ImportSyncRunModel, providerSnapshots, now: () => new Date(feedAccessNow())
  });
  const runReader = createInmowebRunReader({ PropiedadModel, ImportSourceModel, ImportSyncRunModel, DuplicateDecisionModel, DifferentDecisionModel, providerSnapshots, env,
    now: () => new Date(feedAccessNow()), async loadDecisionSnapshot({ owner, source, delegation }) {
      const active = await ImportSourceModel.findOne({ _id: source._id, usuarioId: owner, activo: true,
        feedType: "inmoweb", feedUrlHash: source.feedUrlHash }).select("+encryptedFeedUrl feedUrlKeyVersion feedUrlHash usuarioId feedType activo").lean();
      if (!active || String(active.usuarioId) !== String(owner) || String(active._id) !== String(source._id) ||
          active.feedUrlHash !== source.feedUrlHash || active.activo !== true || active.feedType !== "inmoweb")
        throw Object.assign(new Error("Fuente no disponible"), { status: 409 });
      if (delegation) await delegation.assert(active);
      const fetched = await fetchFeedXml(decryptFeedUrl(active, env), { usuarioId: owner, feedType: "inmoweb", fresh: false });
      return { snapshot: buildFeedSnapshot(fetched.xml, { feedType: "inmoweb" }), fetchedAt: fetched.fetchedAt };
    } });
  const sourceManager = syncSourceManager || createSyncSourceManager({ ImportSourceModel, PropiedadModel, env });
  const runMissingHide = hideMissingSync || createMissingHider({ ImportSourceModel, ImportSyncRunModel,
    PropiedadModel, UsuarioModel, fetchXml: fetchFeedXml });
  const runRestore = restoreReappearedSync || createReappearedRestorer({ ImportSourceModel, ImportSyncRunModel,
    PropiedadModel, UsuarioModel, fetchXml: fetchFeedXml });

  router.use("/admin/users/:userId", createAdminCrmRouter({ UsuarioModel, ImportSourceModel, GrantModel,
    PropiedadModel, DuplicateDecisionModel, ImportSyncRunModel, sourceManager, runSimulation, runNewImport, runInmowebChange, runReader,
    decisionLimits: [securityRateLimits.crmReviewDecisionByUser, securityRateLimits.crmReviewDecision],
    photoLimits: [securityRateLimits.crmReviewPhotoByUser, securityRateLimits.crmReviewPhoto],
    simulationLimits: [userRateLimitMiddleware, rateLimitMiddleware],
    importLimits: [newImportUserRateLimitMiddleware, newImportRateLimitMiddleware] }));

  // All self-service CRM routes, including XML analysis/import, require the
  // same account eligibility as the profile. Delegated admin routes above
  // retain their independent requireAdmin and delegation checks.
  router.use(requireAuth, requireCrmAccess);

  function sourceError(res, error) {
    const code = ["SYNC_SOURCE_BUSY", "SYNC_SOURCE_URL_MISMATCH"].includes(error?.code) ? error.code : safeSimulationCode(error);
    console.warn("[CRM Sync Source]", { code });
    const message = code === "SYNC_SOURCE_NOT_CONFIGURED" ? "La configuración de cifrado CRM no está disponible. La importación manual sigue disponible."
      : code === "SYNC_SOURCE_BUSY" ? "Hay una importación o configuración en curso. Espera y vuelve a intentarlo."
      : code === "SYNC_SOURCE_URL_MISMATCH" ? "Esta cuenta ya tiene inmuebles vinculados a otra fuente CRM. En esta fase solo puedes configurar la misma fuente."
      : "No se pudo configurar la fuente CRM. Revisa que la URL sea pública y válida.";
    return res.status(["SYNC_SOURCE_NOT_CONFIGURED", "SYNC_SOURCE_BUSY", "SYNC_SOURCE_URL_MISMATCH"].includes(code) ? 409 : code === "FEED_TIMEOUT" ? 504 : code === "SYNC_RUN_FAILED" ? 500 : 400).json({ code, error: message });
  }

  router.get("/sync/source", async (req, res) => {
    if (Object.keys(req.query || {}).length) return res.status(400).json({ error: "No se permite indicar una fuente o propietario." });
    try { return res.json(await sourceManager.get(req.user.id)); }
    catch (error) { return sourceError(res, error); }
  });

  router.put("/sync/source", userRateLimitMiddleware, rateLimitMiddleware, async (req, res) => {
    const parsed = analyzeSchema.extend({ feedType: z.enum(["generic_xml", "inmoweb"]).optional() }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Indica solamente una URL pública de feed válida." });
    try { return res.json(await sourceManager.configure(req.user.id, parsed.data.feedUrl, parsed.data.feedType || "generic_xml")); }
    catch (error) { return sourceError(res, error); }
  });

  router.post("/sync/simulate", userRateLimitMiddleware, rateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ importSourceId: z.string().regex(/^[a-fA-F0-9]{24}$/) }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Indica solamente una fuente CRM válida." });
    try {
      const result = await runSimulation({ usuarioId: req.user.id, importSourceId: parsed.data.importSourceId });
      return res.json(result.feedType === "inmoweb" ? await runReader.byId(result.runId, req.user.id) : result);
    } catch (error) {
      const code = safeSimulationCode(error);
      console.warn("[CRM Sync Simulation]", { code });
      const status = code === "SYNC_SOURCE_NOT_FOUND" ? 404 : ["SYNC_SOURCE_NOT_CONFIGURED", "SYNC_SOURCE_BUSY"].includes(code) ? 409
        : [PROVIDER_BLOCKED, INMOWEB_UNAVAILABLE].includes(code) ? 503 : code === "FEED_TIMEOUT" || code === "IMPORT_TIMEOUT" ? 504 : code === "SYNC_RUN_FAILED" ? 500 : 400;
      return res.status(status).json({ code, ...(code === INMOWEB_UNAVAILABLE && { errorCode: code }), error: code === "SYNC_SOURCE_NOT_CONFIGURED"
        ? "La fuente CRM necesita una URL cifrada configurada antes de simular. La importación manual sigue disponible."
        : code === "SYNC_SOURCE_BUSY" ? "Hay otra operación CRM en curso. Espera y vuelve a intentarlo."
        : code === INMOWEB_UNAVAILABLE ? INMOWEB_UNAVAILABLE_MESSAGE : code === SNAPSHOT_REQUIRED ? SNAPSHOT_MESSAGE : code === PROVIDER_BLOCKED ? PROVIDER_MESSAGE : "No se pudo completar la simulación CRM." });
    }
  });

  router.post("/sync/apply", applyUserRateLimitMiddleware, applyRateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ runId: z.string().regex(/^[a-fA-F0-9]{24}$/),
      externalIds: z.array(z.string().trim().min(1).max(200)).min(1).max(10)
        .refine(values => new Set(values).size === values.length)
    }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Indica una simulación y entre 1 y 10 referencias distintas, sin otros datos." });
    try { return res.json(await runApply({ usuarioId: req.user.id, ...parsed.data })); }
    catch (error) {
      const codes = new Set(["RUN_EXPIRED", "RUN_PLAN_TRUNCATED", "RUN_SNAPSHOT_INCOMPLETE", "RUN_STATUS_NOT_APPLICABLE", "RUN_BLOCKED",
        "SYNC_RUN_NOT_FOUND", "SYNC_SOURCE_NOT_FOUND", "SYNC_SOURCE_BUSY", "SYNC_SOURCE_NOT_CONFIGURED", "SYNC_APPLY_SELECTION_INVALID",
        "SYNC_APPLY_SELECTION_MISMATCH", "SYNC_APPLY_SOURCE_CHANGED", "SYNC_APPLY_RUN_CHANGED", "SYNC_APPLY_FEED_CHANGED",
        "SYNC_APPLY_PROPERTY_CHANGED", "SYNC_APPLY_UNCONFIRMED", "IMPORT_TIMEOUT", "FEED_TIMEOUT"]);
      const code = codes.has(error?.code) ? error.code : "SYNC_APPLY_FAILED";
      const status = ["SYNC_RUN_NOT_FOUND", "SYNC_SOURCE_NOT_FOUND"].includes(code) ? 404 : code === "SYNC_APPLY_FAILED" ? 500
        : code === "SYNC_APPLY_UNCONFIRMED" ? 503 : ["IMPORT_TIMEOUT", "FEED_TIMEOUT"].includes(code) ? 504
        : code === "SYNC_APPLY_SELECTION_INVALID" ? 400 : 409;
      console.warn("[CRM Sync Apply]", { code });
      return res.status(status).json({ code, error: code === "RUN_EXPIRED" ? "Esta simulación ha caducado. Vuelve a simular."
        : code === "SYNC_APPLY_UNCONFIRMED" ? "No se pudo confirmar el resultado. Consulta el estado de la simulación antes de volver a intentarlo."
        : code === "SYNC_SOURCE_BUSY" ? "Hay otra operación CRM en curso. Espera y vuelve a intentarlo."
        : "No se pudieron aplicar los cambios. Revisa el estado y vuelve a simular." });
    }
  });

  router.post("/sync/import-new", newImportUserRateLimitMiddleware, newImportRateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ runId: z.string().regex(/^[a-fA-F0-9]{24}$/),
      externalIds: z.array(z.string().trim().min(1).max(200)
        .refine(value => !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(value)))
        .min(1).max(MAX_BATCH_PROPERTIES).refine(values => new Set(values).size === values.length)
    }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Indica una simulación y entre 1 y 10 referencias distintas, sin otros datos." });
    try { return res.json(await runNewImport({ usuarioId: req.user.id, ...parsed.data })); }
    catch (error) {
      const code = safeNewFailureCode(error);
      console.warn("[CRM Sync Import New]", { code });
      const status = ["SYNC_RUN_NOT_FOUND", "SYNC_SOURCE_NOT_FOUND"].includes(code) ? 404
        : code === PROVIDER_BLOCKED || code === "SYNC_NEW_UNCONFIRMED" ? 503 : ["IMPORT_TIMEOUT", "FEED_TIMEOUT"].includes(code) ? 504
        : code === "SYNC_NEW_SELECTION_INVALID" ? 400 : code === "SYNC_NEW_FAILED" ? 500 : 409;
      return res.status(status).json({ code, error: code === "SYNC_NEW_UNCONFIRMED" || code === "SYNC_NEW_IN_PROGRESS"
        ? "El resultado no está confirmado o sigue en curso. Consulta el estado de la simulación antes de volver a intentarlo."
        : code === "RUN_EXPIRED" ? "Esta simulación ha caducado. Vuelve a simular."
        : code === "INMOWEB_NEW_DISABLED" ? "Importación InmoWeb preparada. Activación pendiente."
        : code === "INMOWEB_NEW_EXTERNAL_ID_NOT_ALLOWED" ? "La selección no está autorizada para la prueba InmoWeb."
        : code === INMOWEB_UNAVAILABLE ? INMOWEB_UNAVAILABLE_MESSAGE : code === SNAPSHOT_REQUIRED ? SNAPSHOT_MESSAGE : code === PROVIDER_BLOCKED ? PROVIDER_MESSAGE : "No se pudieron importar los anuncios nuevos. Revisa el estado y vuelve a simular." });
    }
  });

  router.post("/sync/hide-missing", hideMissingUserRateLimitMiddleware, hideMissingRateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ runId: z.string().regex(/^[a-fA-F0-9]{24}$/),
      externalIds: z.array(z.string().trim().min(1).max(200)
        .refine(value => !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(value)))
        .min(1).max(10).refine(values => new Set(values).size === values.length)
    }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ code: "MISSING_SELECTION_INVALID",
      error: "Indica una simulación y entre 1 y 10 referencias distintas, sin otros datos." });
    try { return res.json(await runMissingHide({ usuarioId: req.user.id, ...parsed.data })); }
    catch (error) {
      const code = safeMissingHideCode(error);
      const status = ["SYNC_RUN_NOT_FOUND", "SYNC_SOURCE_NOT_FOUND"].includes(code) ? 404
        : code === "MISSING_USER_INACTIVE" ? 403 : code === "MISSING_UNCONFIRMED" ? 503
        : ["IMPORT_TIMEOUT", "FEED_TIMEOUT"].includes(code) ? 504 : code === "MISSING_SELECTION_INVALID" ? 400
        : code === "MISSING_FAILED" ? 500 : 409;
      console.warn("[CRM Missing Hide]", { code });
      return res.status(status).json({ code, error: ["MISSING_UNCONFIRMED", "MISSING_IN_PROGRESS"].includes(code)
        ? "El resultado no está confirmado o sigue en curso. Consulta el estado de la simulación antes de volver a intentarlo."
        : "No se pudieron ocultar los anuncios. Consulta el estado y vuelve a simular." });
    }
  });

  router.post("/sync/restore-reappeared", restoreUserRateLimitMiddleware, restoreRateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ runId: z.string().regex(/^[a-fA-F0-9]{24}$/),
      externalIds: z.array(z.string().refine(validRestoreExternalId)).min(1).max(10)
        .refine(values => new Set(values).size === values.length)
    }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ code: "REAPPEARED_SELECTION_INVALID",
      error: "Indica una simulación y entre 1 y 10 referencias distintas, sin otros datos." });
    try { return res.json(await runRestore({ usuarioId: req.user.id, ...parsed.data })); }
    catch (error) {
      const code = safeRestoreCode(error);
      const status = ["REAPPEARED_RUN_NOT_FOUND", "SYNC_SOURCE_NOT_FOUND"].includes(code) ? 404
        : code === "REAPPEARED_INDETERMINATE" ? 503 : code === "REAPPEARED_SELECTION_INVALID" ? 400
        : code === "REAPPEARED_PLAN_INACTIVE" ? 403 : ["IMPORT_TIMEOUT", "FEED_TIMEOUT"].includes(code) ? 504
        : code === "REAPPEARED_FAILED" ? 500 : 409;
      console.warn("[CRM Reappeared Restore]", { code });
      return res.status(status).json({ code, error: ["REAPPEARED_INDETERMINATE", "REAPPEARED_IN_PROGRESS"].includes(code)
        ? "El resultado no está confirmado o sigue en curso. Consulta el estado de la simulación antes de volver a intentarlo."
        : code === "REAPPEARED_PLAN_LIMIT" ? "No hay cupo suficiente en tu plan para volver a publicar estos anuncios."
        : code === "REAPPEARED_RUN_EXPIRED" ? "Esta simulación ha caducado. Vuelve a simular."
        : "No se pudieron volver a publicar los anuncios. Consulta el estado y vuelve a simular." });
    }
  });

  router.post("/sync/enroll", userRateLimitMiddleware, rateLimitMiddleware, async (req, res) => {
    const parsed = z.object({ importSourceId: z.string().regex(/^[a-fA-F0-9]{24}$/),
      externalIds: z.array(z.string().trim().min(1).max(200)).min(1).max(10)
        .refine(values => new Set(values).size === values.length)
    }).strict().safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Indica una fuente y entre 1 y 10 referencias distintas, sin otros datos." });
    try {
      return res.json(await runEnrollment({ usuarioId: req.user.id, ...parsed.data }));
    } catch (error) {
      const code = safeSimulationCode(error);
      const status = code === "SYNC_SOURCE_NOT_FOUND" ? 404 : code === "SYNC_RUN_FAILED" ? 500
        : ["FEED_TIMEOUT", "IMPORT_TIMEOUT"].includes(code) ? 504 : 409;
      console.warn("[CRM Sync Enroll]", { code });
      return res.status(status).json({ code, error: code === "SYNC_SOURCE_BUSY"
        ? "Hay otra operación CRM en curso. Espera y vuelve a intentarlo."
        : code === "SYNC_ENROLL_BASELINE_MISMATCH" ? "El anuncio no coincide con el feed o su vinculación requiere revisión. No se ha modificado su contenido."
        : code === "SYNC_SNAPSHOT_INCOMPLETE" ? "El feed no está completo. No se ha vinculado ningún anuncio."
        : "No se pudo vincular el anuncio. Revisa la fuente y vuelve a simular." });
    }
  });

  router.get("/sync/latest-run", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (Object.keys(req.query || {}).length) return res.status(400).json({ error: "No se permite indicar una fuente o propietario." });
    try { return res.json({ run: await runReader.latest(req.user.id) }); }
    catch { return res.status(503).json({ error: "No se pudo recuperar la revisión anterior. Inténtalo más tarde." }); }
  });

  router.post("/sync/runs/:id/review-different", securityRateLimits.crmReviewDecisionByUser, securityRateLimits.crmReviewDecision, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const request = parseDifferentDecision(req.body);
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id) || !request || Object.keys(req.query || {}).length)
      return res.status(400).json({ error: "Solicitud no válida." });
    try {
      const run = await ImportSyncRunModel.findOne({ _id: req.params.id, usuarioId: req.user.id, feedType: "inmoweb" }).select("+plan").lean();
      if (!run || String(run.usuarioId) !== req.user.id) return res.status(404).json({ error: "Revisión no disponible." });
      return res.json(await runReader.recordDifferent({ run, owner: req.user.id }, request));
    } catch (error) {
      return res.status([403, 404, 409].includes(error.status) ? error.status : 503)
        .json({ error: "No se pudo guardar la revisión. Actualiza la simulación." });
    }
  });

  router.post("/sync/runs/:id/review-duplicate", securityRateLimits.crmReviewDecisionByUser, securityRateLimits.crmReviewDecision, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const request = parseDifferentDecision(req.body);
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id) || !request || Object.keys(req.query || {}).length)
      return res.status(400).json({ error: "Solicitud no válida." });
    try {
      const run = await ImportSyncRunModel.findOne({ _id: req.params.id, usuarioId: req.user.id, feedType: "inmoweb" }).select("+plan").lean();
      if (!run || String(run.usuarioId) !== req.user.id) return res.status(404).json({ error: "Revisión no disponible." });
      return res.json(await runReader.recordDuplicate({ run, owner: req.user.id }, request));
    } catch (error) {
      return res.status([403, 404, 409].includes(error.status) ? error.status : 503)
        .json({ error: "No se pudo guardar la revisión. Actualiza la simulación." });
    }
  });

  router.post("/sync/runs/:id/undo-different", securityRateLimits.crmReviewDecisionByUser, securityRateLimits.crmReviewDecision, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const request = parseUndoDifferentDecision(req.body);
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id) || !request || Object.keys(req.query || {}).length)
      return res.status(400).json({ error: "Solicitud no válida." });
    try {
      const run = await ImportSyncRunModel.findOne({ _id: req.params.id, usuarioId: req.user.id, feedType: "inmoweb" }).select("+plan").lean();
      if (!run || String(run.usuarioId) !== req.user.id) return res.status(404).json({ error: "Revisión no disponible." });
      return res.json(await runReader.undoDifferent({ run, owner: req.user.id }, request));
    } catch (error) {
      return res.status([403, 404, 409].includes(error.status) ? error.status : 503)
        .json({ error: "No se pudo deshacer la revisión. Actualiza la simulación." });
    }
  });

  router.get("/sync/runs/:id/review-photo", securityRateLimits.crmReviewPhotoByUser, securityRateLimits.crmReviewPhoto, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const request = parsePhotoReviewQuery(req.query);
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id) || !request) return res.status(400).json({ error: "Solicitud no válida." });
    try {
      const run = await ImportSyncRunModel.findOne({ _id: req.params.id, usuarioId: req.user.id, feedType: "inmoweb" }).select("+plan").lean();
      if (!run || String(run.usuarioId) !== req.user.id) return res.status(404).json({ error: "Foto no disponible." });
      return sendReviewPhoto(res, await runReader.photo({ run, owner: req.user.id }, request));
    } catch (error) {
      return res.status([403, 404, 429, 504].includes(error.status) ? error.status : 404).json({ error: "Foto no disponible." });
    }
  });

  router.get("/sync/runs/:id", async (req, res) => {
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id) || parseNewReviewQuery(req.query) === null) {
      return res.status(400).json({ error: "Indica solamente una simulación válida." });
    }
    try {
      let query = ImportSyncRunModel.findOne({ _id: req.params.id, usuarioId: req.user.id });
      if (query?.select) query = query.select("+plan");
      if (query?.lean) query = query.lean();
      const run = await query;
      if (!run) return res.status(404).json({ error: "Simulación no encontrada." });
      res.set("Cache-Control", "no-store");
      return res.json(run.feedType === "inmoweb" ? await runReader.evaluate(run, req.user.id, undefined, undefined, parseNewReviewQuery(req.query)) : safeRunSummary(run, new Date(), env));
    } catch {
      return res.status(500).json({ error: "No se pudo consultar la simulación." });
    }
  });

  router.post("/import", importUserRateLimitMiddleware, importRateLimitMiddleware, async (req, res) => {
    if (req.body && ("ownerId" in req.body || "usuarioId" in req.body)) {
      return res.status(400).json({ error: "No se permite indicar propietario en la importación." });
    }
    const parsed = importSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: `Indica un feed válido y selecciona entre 1 y ${MAX_BATCH_PROPERTIES} inmuebles por lote.` });
    const budget = createBatchBudget();
    try {
      const fetched = await fetchFeedXml(parsed.data.feedUrl, { budget, usuarioId: req.user.id, fresh: true });
      if (detectFeedType(fetched.xml) === "inmoweb") {
        assertInmowebNewEnabled("inmoweb", env);
        throw new ImportError("InmoWeb requiere una simulación vigente.", 409, "INMOWEB_NEW_REQUIRES_SYNC");
      }
      const analyzed = analyzeFeedXml(fetched.xml, { maxProperties: DEFAULT_MAX_PREVIEW_PROPERTIES, maxPhotos: Infinity });
      return res.json(await runImport({ usuarioId: req.user.id, ...parsed.data, analyzed, budget }));
    } catch (error) {
      const response = error instanceof ImportError || error.code === "IMPORT_TIMEOUT" || error.code === "INMOWEB_NEW_DISABLED" ? { status: error.status, error: error.message } : normalizarErrorFeed(error);
      console.warn("[CRM Import]", { code: error instanceof ImportError ? "IMPORT_REJECTED" : error?.code || "IMPORT_FAILED", status: response.status });
      return res.status(response.status).json({ error: response.error,
        ...([PROVIDER_BLOCKED, "INMOWEB_NEW_DISABLED", "INMOWEB_NEW_REQUIRES_SYNC"].includes(error.code) ? { code: error.code } : {}) });
    } finally {
      budget.dispose();
    }
  });

  router.post("/analyze", userRateLimitMiddleware, rateLimitMiddleware, async (req, res) => {
    if (req.body && ("ownerId" in req.body || "usuarioId" in req.body)) {
      return res.status(400).json({ error: "No se permite indicar propietario en el análisis." });
    }

    const parsed = analyzeSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Indica una URL de feed válida." });
    }

    const usuarioId = req.user.id;
    const feedUrl = parsed.data.feedUrl;

    try {
      const usuario = await UsuarioModel.findById(usuarioId);
      if (!usuario) return res.status(404).json({ error: "Usuario no encontrado." });

      const disponibilidad = await getPublicationAvailability(usuario, {
        usuarioId,
        PropiedadModel
      });
      const planFotos = getPlanParaFotos(usuario);
      const fotosIlimitadas = !planTieneLimiteFotos(planFotos);
      const limiteFotos = fotosIlimitadas ? null : getLimiteFotosPlan(planFotos);
      const fetched = await fetchFeedXml(feedUrl, { usuarioId, feedType: parsed.data.feedType, fresh: false });
      const feedType = parsed.data.feedType === "auto" ? detectFeedType(fetched.xml) : parsed.data.feedType || "generic_xml";
      const analyzed = analyzeFeedXml(fetched.xml, {
        feedType,
        maxProperties: DEFAULT_MAX_PREVIEW_PROPERTIES,
        ...(fotosIlimitadas ? { maxPhotos: Infinity } : {})
      });
      if (analyzed.feedType === "inmoweb") {
        res.set("Cache-Control", "no-store");
        return res.json({ ...safeInmowebPreview(analyzed), feedFetchedAt: fetched.fetchedAt });
      }
      const source = await ImportSourceModel.findOne({ usuarioId, feedUrlHash: feedHash(feedUrl) });
      const imported = source ? await PropiedadModel.find({ usuarioId, importSourceId: source._id, source: "crm" }) : [];
      const duplicateIds = new Set(imported.map(item => item.externalId));
      const referenceCounts = new Map();
      for (const property of analyzed.properties) referenceCounts.set(property.externalId, (referenceCounts.get(property.externalId) || 0) + 1);

      const properties = analyzed.properties.map(propiedad => {
        const resumenFotos = crearResumenFotos(propiedad, {
          limiteFotos,
          fotosIlimitadas
        });

        return {
          previewId: propiedad.previewId,
          externalId: propiedad.externalId || "",
          duplicado: duplicateIds.has(propiedad.externalId),
          titulo: propiedad.titulo || "",
          tipoOperacion: propiedad.tipoOperacion || "",
          precio: propiedad.precio,
          localidad: propiedad.localidad || "",
          fotosDisponibles: resumenFotos.fotosDisponibles,
          fotosImportables: resumenFotos.fotosImportables,
          errors: [...validateImportProperty(propiedad).errors, ...(referenceCounts.get(propiedad.externalId) > 1 ? ["Referencia repetida dentro del feed"] : [])],
          warnings: propiedad.warnings || []
        };
      });

      return res.json({
        feedType: analyzed.feedType,
        feedFetchedAt: fetched.fetchedAt,
        total: properties.length,
        plan: disponibilidad.plan,
        puedePublicarAhora: disponibilidad.puedePublicarAhora,
        motivo: disponibilidad.motivo,
        limiteAnuncios: finiteOrNull(disponibilidad.limiteAnuncios),
        anunciosActuales: disponibilidad.anunciosActuales,
        cupoDisponible: finiteOrNull(disponibilidad.cupoDisponible),
        limiteFotos,
        fotosIlimitadas,
        properties
      });
    } catch (error) {
      const response = normalizarErrorFeed(error);
      console.warn("[CRM Import Analyze]", {
        code: safeAnalysisErrorCode(error),
        ...(error instanceof FeedFetchError && error.internalCode ? { internalCode: error.internalCode } : {}),
        status: response.status
      });
      return res.status(response.status).json({ error: response.error, ...([PROVIDER_BLOCKED, INMOWEB_UNAVAILABLE].includes(error.code) ? { code: error.code } : {}) });
    }
  });

  return router;
}

export default createCrmImportRouter({ DuplicateDecisionModel: InmowebDuplicateDecision, DifferentDecisionModel: InmowebDifferentDecision });
