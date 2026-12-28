import ImportSource from "../../models/ImportSource.js";
import ImportSyncRun from "../../models/ImportSyncRun.js";
import Propiedad from "../../models/Propiedad.js";
import ImportReconciliation from "../../models/ImportReconciliation.js";
import Usuario from "../../models/Usuario.js";
import { getPublicationAvailability } from "../propertyCreation.js";
import { hasReappearedMarkers } from "./reappearedEligibility.js";
import { fetchFeedXml } from "./feedFetcher.js";
import { MAX_SYNC_PROPERTIES } from "./syncSnapshot.js";
import { buildFeedSnapshot } from "../importers/importerRegistry.js";
import { receivedNewSnapshotValid } from "./inmowebPolicy.js";
import { createImportBudget } from "./importBudget.js";
import { acquireSyncLock } from "./syncLock.js";
import { attachCrmNewCards } from "./crmNewCard.js";
import { prepareSyncPlan, snapshotDigest, safeRunSummary, runVersions, RUN_LIFETIME_MS } from "./syncPlan.js";

const safeCodes = new Set([
  "CRM_DELEGATION_DENIED", "CRM_PROVIDER_TEMPORARILY_BLOCKED", "INMOWEB_TEMPORARILY_UNAVAILABLE", "INMOWEB_FRESH_SNAPSHOT_REQUIRED",
  "SYNC_SOURCE_NOT_CONFIGURED", "SYNC_SOURCE_NOT_FOUND", "SYNC_RUN_FAILED", "SYNC_RUN_SAVE_FAILED",
  "SYNC_SOURCE_BUSY", "SYNC_ENROLL_SELECTION_INVALID", "SYNC_SNAPSHOT_INCOMPLETE", "SYNC_ENROLL_BASELINE_MISMATCH",
  "SYNC_EXISTING_LIMIT_EXCEEDED", "XML_INVALID", "XML_DOCTYPE_BLOCKED", "XML_ENTITY_BLOCKED",
  "FEED_TOO_LARGE", "FEED_UNREACHABLE", "FEED_TIMEOUT", "FEED_TRUNCATED", "IMPORT_TIMEOUT",
  "INVALID_URL", "INVALID_PROTOCOL", "PRIVATE_HOST", "PRIVATE_IP", "DNS_LOOKUP_FAILED",
  "BAD_STATUS", "INVALID_CONTENT_TYPE", "TOO_MANY_REDIRECTS", "INVALID_REDIRECT"
]);

export function safeSimulationCode(error) {
  return safeCodes.has(error?.code) ? error.code : "SYNC_RUN_FAILED";
}

// Never log arbitrary names, paths, messages or rejected values from an exception.
function logUnexpectedSimulationError(error, phase, provider, safeCode) {
  if (provider !== "inmoweb" || safeCode !== "SYNC_RUN_FAILED") return;
  const classes = new Set(["CastError", "ValidationError", "StrictModeError", "TypeError", "RangeError", "Error"]);
  const paths = [error?.path, error?.reason?.path,
    ...Object.values(error?.errors || {}).map(item => item?.path)];
  const revisionPath = paths.some(path => typeof path === "string" &&
    /^(?:plan\.(?:[0-9]+\.)?)?expectedContentRevision$/.test(path));
  console.warn("[CRM Sync Simulation]", {
    phase, provider, safeCode,
    errorClass: classes.has(error?.name) ? error.name : "Error",
    ...(revisionPath ? { validationPath: "plan.expectedContentRevision" } : {})
  });
}

export function createSyncSimulator({
  ImportSourceModel = ImportSource, ImportSyncRunModel = ImportSyncRun, PropiedadModel = Propiedad,
  ReconciliationModel = ImportReconciliation, UsuarioModel = Usuario,
  fetchXml = fetchFeedXml, providerSnapshots, env = process.env, now = () => new Date()
} = {}) {
  return async ({ usuarioId, importSourceId, delegation }) => {
    const startedAt = now();
    const budget = createImportBudget();
    let lock;
    let run;
    let phase = "sync-lock";
    try {
      lock = await acquireSyncLock({ ImportSourceModel, usuarioId, importSourceId, env, now, allowedFeedTypes: delegation ? ["inmoweb"] : ["generic_xml", "inmoweb"] });
      phase = "sync-run-create";
      if (delegation) await delegation.assert(lock.source);
      run = await ImportSyncRunModel.create({ ...(delegation && { actorAdminId: delegation.actorAdminId, delegationId: delegation.id }), usuarioId, importSourceId, status: "blocked", mode: "simulation", startedAt,
        expiresAt: new Date(startedAt.getTime() + RUN_LIFETIME_MS), ...runVersions,
        sourceIdentityHash: lock.source.feedUrlHash, errorCode: "SIMULATION_IN_PROGRESS" });
      phase = "sync-feed-read";
      const fetched = await fetchXml(lock.feedUrl, { budget, usuarioId, feedType: lock.source.feedType, fresh: false });
      budget.assertActive();
      phase = "sync-normalize";
      const snapshot = buildFeedSnapshot(fetched.xml, { feedType: lock.source.feedType });
      phase = "sync-local-read";
      let properties = PropiedadModel.find({ usuarioId, importSourceId, source: "crm" });
      if (properties?.select) properties = properties.select("+hiddenByMissingRunId");
      if (properties?.limit) properties = properties.limit(MAX_SYNC_PROPERTIES + 1);
      if (properties?.lean) properties = properties.lean();
      const existing = await budget.run(() => properties);
      if (existing.length > MAX_SYNC_PROPERTIES) {
        snapshot.snapshotComplete = false;
        snapshot.warnings.push("SYNC_EXISTING_LIMIT_EXCEEDED", "MISSING_DISABLED_INCOMPLETE_SNAPSHOT");
      }
      const incomingIds = new Set(snapshot.properties.map(item => item.data.externalId));
      const missing = snapshot.snapshotComplete ? existing.filter(p => !incomingIds.has(p.externalId)) : [];
      const reappeared = existing.filter(p => incomingIds.has(p.externalId) && hasReappearedMarkers(p));
      const reconciliationCandidates = [...missing, ...reappeared];
      let reconciliations = [];
      if (reconciliationCandidates.length) {
        let query = ReconciliationModel.find({ $or: [
          { propiedadId: { $in: reconciliationCandidates.map(p => p._id) } },
          { usuarioId, importSourceId, externalId: { $in: reconciliationCandidates.map(p => p.externalId) } }
        ] });
        if (query?.lean) query = query.lean();
        reconciliations = await budget.run(() => query);
      }
      let causalRuns = [], user, visibleCount;
      if (reappeared.length) {
        const causalIds = [...new Set(reappeared.map(p => String(p.hiddenByMissingRunId))
          .filter(value => /^[a-fA-F0-9]{24}$/.test(value)))];
        if (causalIds.length) {
          let query = ImportSyncRunModel.find({ _id: { $in: causalIds } });
          if (query?.select) query = query.select("+plan");
          if (query?.lean) query = query.lean();
          causalRuns = await budget.run(() => query);
        }
        let query = UsuarioModel.findOne({ _id: usuarioId });
        if (query?.lean) query = query.lean();
        user = await budget.run(() => query);
        if (user) {
          const availability = await budget.run(() => getPublicationAvailability(user, { usuarioId, PropiedadModel }));
          visibleCount = availability.anunciosActuales;
        }
      }
      phase = "sync-plan-build";
      const { plan, resultsTruncated, ...summary } = prepareSyncPlan(snapshot, existing.slice(0, MAX_SYNC_PROPERTIES),
        { usuarioId, importSourceId, reconciliations, causalRuns, user, visibleCount, now: now(),
          sourceIdentityHash: lock.source.feedUrlHash, snapshotDigest: snapshotDigest(snapshot), versions: runVersions });
      const finishedAt = now();
      const validForNew = receivedNewSnapshotValid(snapshot) && existing.length <= MAX_SYNC_PROPERTIES;
      const simulated = snapshot.snapshotComplete || validForNew;
      const final = { ...summary, plan, planTruncated: resultsTruncated, snapshotDigest: snapshotDigest(snapshot),
        ...(lock.source.feedType === "inmoweb" ? { feedType: "inmoweb", newSnapshotComplete: validForNew,
          providerNormalizationVersion: snapshot.normalizationVersion } : {}),
        status: simulated ? "simulated" : "blocked",
        ...(simulated ? {} : { errorCode: "SYNC_SNAPSHOT_INCOMPLETE" }),
        finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime(),
        snapshotComplete: snapshot.snapshotComplete, snapshotCount: snapshot.snapshotCount, warnings: snapshot.warnings };
      budget.assertActive();
      await lock.assert();
      if (delegation) await delegation.assert(lock.source);
      phase = "sync-plan-persist";
      await ImportSyncRunModel.updateOne({ _id: run._id, usuarioId }, { $set: final,
        ...(simulated ? { $unset: { errorCode: "" } } : {}) });
      if (lock.source.feedType === "inmoweb" && simulated && providerSnapshots) {
        phase = "sync-snapshot-persist";
        await budget.run(() => providerSnapshots.bind({ fetched, usuarioId, run: { ...runVersions, ...final, _id: run._id,
          usuarioId, importSourceId, sourceIdentityHash: lock.source.feedUrlHash } }));
      }
      phase = "sync-response";
      const dto = { ...(fetched.fetchedAt ? { feedFetchedAt: fetched.fetchedAt } : {}), ...safeRunSummary({ _id: run._id, usuarioId, importSourceId,
        sourceIdentityHash: lock.source.feedUrlHash, ...runVersions,
        createdAt: startedAt, expiresAt: new Date(startedAt.getTime() + RUN_LIFETIME_MS), ...final }, now(), env) };
      if (lock.source.feedType !== "inmoweb" && simulated && snapshot.snapshotComplete) attachCrmNewCards(dto, snapshot);
      return dto;
    } catch (error) {
      const code = safeSimulationCode(error);
      logUnexpectedSimulationError(error, phase, lock?.source?.feedType, code);
      const finishedAt = now();
      if (run) await ImportSyncRunModel.updateOne({ _id: run._id, usuarioId }, { $set: {
        status: "failed", errorCount: 1, errorCode: code, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime()
      } }).catch(() => console.warn("[CRM Sync Simulation]", { code: "SYNC_RUN_SAVE_FAILED" }));
      throw Object.assign(new Error("No se pudo completar la simulación CRM."), { code, status: code === "INMOWEB_TEMPORARILY_UNAVAILABLE" ? 503 : code === "FEED_TIMEOUT" || code === "IMPORT_TIMEOUT" ? 504 : 400 });
    } finally {
      if (lock) await lock.release();
      budget.dispose();
    }
  };
}
