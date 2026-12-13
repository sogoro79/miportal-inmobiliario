import { compareInmowebProperty, reviewableDescription } from "./inmowebComparison.js";
import { receivedNewSnapshotValid, matchesDelegatedRun } from "./inmowebPolicy.js";
import { snapshotDigest, runVersions } from "./syncPlan.js";
import { applyBedroomEdit } from "../bedrooms.js";

export const INMOWEB_MANUAL_APPLY_FIELDS = Object.freeze([
  "precio", "titulo", "descripcion", "habitaciones", "banos", "superficie", "tipoOperacion", "garaje", "piscina", "terraza"
]);

const fieldSet = new Set(INMOWEB_MANUAL_APPLY_FIELDS);
const validExternalId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 200 &&
  !/https?:\/\/|[<>&?=\u0000-\u001f]/i.test(value);

function fail(code, status = 409) {
  throw Object.assign(new Error("No se pudo aplicar el cambio InmoWeb."), { code, status });
}

function reusable(run, now) {
  return run?.feedType === "inmoweb" && run.status === "simulated" && !run.blocked && !run.errorCode &&
    !run.missingHide && !run.reappearedRestore && (!run.newImport || run.newImport.status === "idle") &&
    !run.planTruncated && !run.resultsTruncated && Array.isArray(run.plan) &&
    run.snapshotComplete === false && run.newSnapshotComplete === true && run.providerNormalizationVersion === 1 &&
    Object.entries(runVersions).every(([key, version]) => run[key] === version) &&
    new Date(run.expiresAt).getTime() > +now;
}

export function createInmowebChangeApplier({ PropiedadModel, ImportSourceModel, ImportSyncRunModel,
  providerSnapshots, now = () => new Date() }) {
  return async ({ usuarioId, runId, externalId, field, expectedContentRevision, delegation }) => {
    if (!/^[a-fA-F0-9]{24}$/.test(String(runId)) || !validExternalId(externalId) || !fieldSet.has(field) ||
        !Number.isSafeInteger(expectedContentRevision) || expectedContentRevision < 0) {
      fail("INMOWEB_CHANGE_SELECTION_INVALID", 400);
    }

    let runQuery = ImportSyncRunModel.findOne({ _id: runId, usuarioId });
    if (runQuery?.select) runQuery = runQuery.select("+plan");
    if (runQuery?.lean) runQuery = runQuery.lean();
    const run = await runQuery;
    if (!run) fail("SYNC_RUN_NOT_FOUND", 404);
    if (!reusable(run, now())) fail("INMOWEB_CHANGE_REVIEW_STALE");
    if ((run.actorAdminId || run.delegationId || delegation) && !matchesDelegatedRun(run, delegation)) {
      fail("CRM_DELEGATION_DENIED", 403);
    }

    const source = await ImportSourceModel.findOne({ _id: run.importSourceId, usuarioId, activo: true });
    if (!source || source.feedType !== "inmoweb") fail("SYNC_SOURCE_NOT_FOUND", 404);
    if (run.sourceIdentityHash !== source.feedUrlHash) fail("INMOWEB_CHANGE_SOURCE_CHANGED");
    if (delegation) await delegation.assert(source);

    const evidence = await providerSnapshots.readPersisted({ run, usuarioId, source });
    if (!evidence || !receivedNewSnapshotValid(evidence.snapshot) || snapshotDigest(evidence.snapshot) !== run.snapshotDigest ||
        !(new Date(evidence.expiresAt).getTime() > +now())) fail("INMOWEB_CHANGE_REVIEW_STALE");

    const entries = run.plan.filter(entry => entry.externalId === externalId && entry.propiedadId);
    if (entries.length !== 1) fail("INMOWEB_CHANGE_SELECTION_INVALID", 400);
    const entry = entries[0];
    const records = evidence.snapshot.properties.filter(item => item.data.externalId === externalId);
    if (records.length !== 1 || records[0].errors.length) fail("INMOWEB_CHANGE_DATA_INVALID");

    let propertyQuery = PropiedadModel.findOne({ _id: entry.propiedadId, usuarioId, importSourceId: source._id,
      source: "crm", externalId });
    if (propertyQuery?.lean) propertyQuery = propertyQuery.lean();
    const property = await propertyQuery;
    if (!property || (property.contentRevision ?? 0) !== expectedContentRevision) fail("INMOWEB_CHANGE_PROPERTY_CHANGED");

    const comparison = compareInmowebProperty(property, records[0]);
    if (!comparison.changes.some(change => change.field === field)) fail("INMOWEB_CHANGE_NOT_AVAILABLE");
    if (field === "descripcion" && reviewableDescription(records[0].data.descripcion).redacted) {
      fail("INMOWEB_CHANGE_DESCRIPTION_REDACTED", 409);
    }

    const value = records[0].data[field];
    const changed = { [field]: value };
    if (field === "tipoOperacion") {
      changed.periodicidadPrecio = value === "alquiler" ? (records[0].data.periodicidadPrecio || "desconocida") : null;
    }
    if (field === "habitaciones") {
      const edited = { ...property };
      applyBedroomEdit(edited, changed);
      changed.habitaciones = edited.habitaciones;
      if (edited.habitacionesEstado !== undefined) changed.habitacionesEstado = edited.habitacionesEstado;
    }

    if (delegation) await delegation.assert(source);
    const revisionFilter = expectedContentRevision === 0
      ? { $or: [{ contentRevision: 0 }, { contentRevision: { $exists: false } }] }
      : { contentRevision: expectedContentRevision };
    const updated = await PropiedadModel.updateOne({ _id: entry.propiedadId, usuarioId, importSourceId: source._id,
      source: "crm", externalId, ...revisionFilter },
    { $set: { ...changed, lastSyncedAt: now(), lastSeenAt: now() }, $inc: { contentRevision: 1 } },
    { runValidators: true });
    if (updated.matchedCount !== 1) fail("INMOWEB_CHANGE_PROPERTY_CHANGED");

    return { ok: true, runId: String(run._id), externalId, field,
      contentRevision: expectedContentRevision + 1, code: "INMOWEB_CHANGE_APPLIED" };
  };
}
