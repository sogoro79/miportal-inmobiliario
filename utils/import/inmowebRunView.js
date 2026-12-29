import { undoDifferentPair } from "./inmowebDifferentDecision.js";
import { createPhotoReviewLoader } from "./inmowebPhotoReview.js";
import { attachCrmNewCards } from "./crmNewCard.js";
import { newReviewDeadline } from "./inmowebReviewWindow.js";
import { readInmowebNewReviews } from "./inmowebNewReview.js";
import { readInmowebComparisons } from "./inmowebComparison.js";
import { safeRunSummary, runVersions, snapshotDigest } from "./syncPlan.js";
import { assertInmowebNewSelectionAllowed, matchesDelegatedRun, receivedNewSnapshotValid } from "./inmowebPolicy.js";
import { SNAPSHOT_REQUIRED } from "./providerSnapshots.js";

const reusable = run => run.status === "simulated" && !run.blocked && !run.errorCode &&
  !run.missingHide && !run.reappearedRestore && (!run.newImport || run.newImport.status === "idle") &&
  !run.planTruncated && !run.resultsTruncated && Array.isArray(run.plan) &&
  run.snapshotComplete === false && run.newSnapshotComplete === true && run.providerNormalizationVersion === 1 &&
  Object.entries(runVersions).every(([key, version]) => run[key] === version);
const sameSource = (run, source, owner) => source?.activo === true && source.feedType === "inmoweb" &&
  String(source.usuarioId) === String(owner) && String(run.usuarioId) === String(owner) &&
  String(run.importSourceId) === String(source._id) && run.sourceIdentityHash === source.feedUrlHash;

// Presentation only: never fetches a feed or acquires a lock, and never writes.
// Import NEW remains the final authority for live ownership/plan/capacity/conflicts.
export function createInmowebRunReader({ PropiedadModel, ImportSourceModel, ImportSyncRunModel, DuplicateDecisionModel, DifferentDecisionModel, providerSnapshots,
  now = () => new Date(), env = process.env, fetchPhoto, loadDecisionSnapshot }) {
  async function sourceFor(owner) {
    let query = ImportSourceModel.findOne({ usuarioId: owner, activo: true });
    if (query?.select) query = query.select("_id usuarioId feedType activo feedUrlHash");
    if (query?.lean) query = query.lean();
    return query;
  }
  async function evaluate(run, owner, source, delegation, reviewRequest) {
    const dto = safeRunSummary(run, now(), env);
    if (run.feedType !== "inmoweb") return dto;
    source ??= await sourceFor(owner);
    if (providerSnapshots.readNewReview && Number.isFinite(newReviewDeadline(run)))
      dto.newReviewExpiresAt = new Date(newReviewDeadline(run)).toISOString();
    let evidence, blocked = dto.newImportBlockedReason;
    if (!sameSource(run, source, owner)) blocked = "SYNC_NEW_SOURCE_CHANGED";
    else if ((run.actorAdminId || run.delegationId || delegation) && !matchesDelegatedRun(run, delegation)) blocked = "CRM_DELEGATION_REQUIRED";
    else if (!reusable(run)) blocked = blocked || "SYNC_NEW_RUN_CHANGED";
    else if (!(new Date(run.expiresAt).getTime() > +now())) blocked = "RUN_EXPIRED";
    else {
      try {
        if (delegation) await delegation.assert(source);
        evidence = await providerSnapshots.readPersisted({ run, usuarioId: owner, source });
        if (!receivedNewSnapshotValid(evidence.snapshot) || snapshotDigest(evidence.snapshot) !== run.snapshotDigest ||
            new Date(evidence.expiresAt).getTime() < +now()) throw new Error("Unavailable review");
      } catch { evidence = undefined; blocked = blocked || SNAPSHOT_REQUIRED; }
    }
    if (evidence && DuplicateDecisionModel) {
      let decisions = DuplicateDecisionModel.find({ usuarioId: owner, importSourceId: source._id, active: true,
        sourceIdentityHash: source.feedUrlHash });
      if (decisions?.lean) decisions = decisions.lean();
      decisions = await decisions;
      const propertyIds = [...new Set((decisions || []).map(row => String(row.propiedadId))
        .filter(value => /^[a-fA-F0-9]{24}$/.test(value)))];
      let properties = [];
      if (propertyIds.length) {
        let query = PropiedadModel.find({ _id: { $in: propertyIds }, usuarioId: owner });
        if (query?.select) query = query.select("_id");
        if (query?.lean) query = query.lean();
        properties = await query;
      }
      const validIds = new Set(properties.map(p => String(p._id)));
      const reviewed = new Set((decisions || []).filter(row => validIds.has(String(row.propiedadId)))
        .map(row => row.externalId));
      for (const row of dto.results) {
        if (row.type === "NEW" && reviewed.has(row.externalId)) {
          row.type = "REVIEWED_DUPLICATE";
          row.importNewEligible = false;
          row.importNewBlockCode = "INMOWEB_DUPLICATE_REVIEWED";
        }
      }
      dto.duplicateReviewedCount = dto.results.filter(row => row.type === "REVIEWED_DUPLICATE").length;
      dto.newCount = dto.results.filter(row => row.type === "NEW").length;
    }
    if (evidence) {
      // An optional comparison read must not prevent the independent NEW workflow.
      let reviews;
      try { reviews = await readInmowebComparisons(run, evidence.snapshot, PropiedadModel); }
      catch { reviews = undefined; }
      if (delegation) await delegation.assert(source);
      if (+now() > +new Date(evidence.expiresAt) || +now() >= +new Date(run.expiresAt)) evidence = undefined;
      else {
        dto.comparisons = reviews;
        if (Array.isArray(reviews) && providerSnapshots.readNewReview && Number.isFinite(newReviewDeadline(run, evidence.fetchedAt)))
          dto.comparisonReviewExpiresAt = new Date(newReviewDeadline(run, evidence.fetchedAt)).toISOString();
      }
    }
    // Optional, longer read-only comparison. Never assign this evidence to the import path.
    if (!evidence && providerSnapshots.readNewReview && sameSource(run, source, owner) && reusable(run) &&
        (!(run.actorAdminId || run.delegationId || delegation) || matchesDelegatedRun(run, delegation)) &&
        +now() < newReviewDeadline(run) &&
        run.plan.some(entry => (!reviewRequest && entry.type === "NEW") || (entry.propiedadId && !["INVALID", "MISSING"].includes(entry.type)))) {
      try {
        if (delegation) await delegation.assert(source);
        const comparisonEvidence = await providerSnapshots.readNewReview({ run, usuarioId: owner, source });
        const until = Math.min(newReviewDeadline(run, comparisonEvidence.fetchedAt), +new Date(comparisonEvidence.reviewExpiresAt));
        if (!(+now() < until) || !receivedNewSnapshotValid(comparisonEvidence.snapshot) ||
            snapshotDigest(comparisonEvidence.snapshot) !== run.snapshotDigest) throw new Error("Unavailable comparison");
        const hasComparison = run.plan.some(entry => entry.propiedadId && !["INVALID", "MISSING"].includes(entry.type));
        let reviews;
        if (hasComparison) {
          try { reviews = await readInmowebComparisons(run, comparisonEvidence.snapshot, PropiedadModel); }
          catch { reviews = undefined; }
        }
        const currentSource = await sourceFor(owner);
        let query = ImportSyncRunModel.findOne({ _id: run._id, usuarioId: owner });
        if (query?.select) query = query.select("+plan");
        if (query?.lean) query = query.lean();
        const currentRun = await query;
        if (delegation) await delegation.assert(currentSource);
        if (sameSource(run, currentSource, owner) && currentRun && String(currentRun._id) === String(run._id) && reusable(currentRun) &&
            sameSource(currentRun, currentSource, owner) &&
            (!(currentRun.actorAdminId || currentRun.delegationId || delegation) || matchesDelegatedRun(currentRun, delegation)) &&
            currentRun.snapshotDigest === run.snapshotDigest &&
            JSON.stringify(currentRun.plan) === JSON.stringify(run.plan) &&
            newReviewDeadline(currentRun) === newReviewDeadline(run) && +now() < until) {
          if (Array.isArray(reviews)) {
            dto.comparisons = reviews;
            dto.comparisonReviewExpiresAt = new Date(until).toISOString();
          }
          attachCrmNewCards(dto, comparisonEvidence.snapshot, { inmoweb: true });
        }
      } catch { /* No refetch, mutation, or refreshed import authorization. */ }
    }
    if (reviewRequest && sameSource(run, source, owner) && reusable(run) &&
        (!(run.actorAdminId || run.delegationId || delegation) || matchesDelegatedRun(run, delegation)) &&
        +now() < newReviewDeadline(run) && run.plan.some(entry => entry.type === "NEW" && entry.externalId === reviewRequest.externalId)) {
      // Optional read-only details must not change import eligibility or payloads.
      try {
        if (delegation) await delegation.assert(source);
        const reviewEvidence = providerSnapshots.readNewReview
          ? await providerSnapshots.readNewReview({ run, usuarioId: owner, source }) : evidence;
        if (!reviewEvidence || !receivedNewSnapshotValid(reviewEvidence.snapshot) ||
            snapshotDigest(reviewEvidence.snapshot) !== run.snapshotDigest) throw new Error("Unavailable review");
        const reviewUntil = providerSnapshots.readNewReview
          ? Math.min(newReviewDeadline(run, reviewEvidence.fetchedAt), +new Date(reviewEvidence.reviewExpiresAt))
          : Math.min(+new Date(run.expiresAt), +new Date(reviewEvidence.expiresAt));
        if (!(+now() < reviewUntil)) throw new Error("Unavailable review");
        const reviews = await readInmowebNewReviews(run, reviewEvidence.snapshot, PropiedadModel, reviewRequest, DifferentDecisionModel);
        const currentSource = await sourceFor(owner);
        let query = ImportSyncRunModel.findOne({ _id: run._id, usuarioId: owner });
        if (query?.select) query = query.select("+plan");
        if (query?.lean) query = query.lean();
        const currentRun = await query;
        if (delegation) await delegation.assert(currentSource);
        if (sameSource(run, currentSource, owner) && currentRun && reusable(currentRun) &&
            sameSource(currentRun, currentSource, owner) &&
            (!(currentRun.actorAdminId || currentRun.delegationId || delegation) || matchesDelegatedRun(currentRun, delegation)) &&
            currentRun.snapshotDigest === run.snapshotDigest &&
            JSON.stringify(currentRun.plan) === JSON.stringify(run.plan) &&
            newReviewDeadline(currentRun) === newReviewDeadline(run) && +now() < reviewUntil) {
          dto.newReviews = reviews;
          if (providerSnapshots.readNewReview) dto.newReviewExpiresAt = new Date(reviewUntil).toISOString();
          if (reviewRequest.review === "duplicates" && loadDecisionSnapshot && DifferentDecisionModel)
            dto.decisionReviewExpiresAt = new Date(reviewUntil).toISOString();
        }
      } catch { /* Unavailable review; no fallback fetch, mutation or import change. */ }
    }
    if (!evidence) blocked ||= SNAPSHOT_REQUIRED;
    dto.snapshotState = evidence ? "valid" : "unavailable";
    if (evidence) {
      if (providerSnapshots.readNewReview) dto.newReviewExpiresAt = new Date(newReviewDeadline(run, evidence.fetchedAt)).toISOString();
      attachCrmNewCards(dto, evidence.snapshot, { inmoweb: true });
      dto.feedFetchedAt = evidence.fetchedAt;
      dto.snapshotExpiresAt = evidence.expiresAt;
    }
    dto.applyEligible = false;
    dto.snapshotComplete = false;
    for (const row of dto.results) {
      row.enrollmentEligible = false;
      if (row.type === "MISSING") row.hideMissingEligible = false;
      if (row.type === "REAPPEARED") row.restoreEligible = false;
      if (row.type !== "NEW") continue;
      let reason = blocked;
      if (!reason && delegation && row.importNewEligible !== true) reason = "SYNC_NEW_INVALID_DATA";
      const items = evidence?.snapshot.properties.filter(p => p.data.externalId === row.externalId) || [];
      if (!reason && (items.length !== 1 || items[0].publishableByData !== true || items[0].errors.length)) reason = "SYNC_NEW_INVALID_DATA";
      if (!reason) {
        try { assertInmowebNewSelectionAllowed("inmoweb", [row.externalId], env, delegation); }
        catch (error) { reason = error.code === "INMOWEB_NEW_DISABLED" ? error.code : "INMOWEB_NEW_EXTERNAL_ID_NOT_ALLOWED"; }
      }
      row.importNewEligible = !reason;
      row.importNewBlockCode = reason || null;
    }
    dto.newImportEligible = !blocked && dto.results.some(row => row.type === "NEW" && row.importNewEligible);
    dto.newImportBlockedReason = dto.newImportEligible ? null : blocked ||
      (dto.duplicateReviewedCount && !dto.results.some(row => row.type === "NEW")
        ? "INMOWEB_DUPLICATE_REVIEWED" : "INMOWEB_NEW_EXTERNAL_ID_NOT_ALLOWED");
    return dto;
  }
  // Each image read is independently bound to the current source, simulation, candidate and owner.
  // Never reuse review evidence to authorize an import or expose the source URL in a DTO.
  const photo = createPhotoReviewLoader({ fetchPhoto, async resolveTarget({ run, owner, delegation }, request) {
    const source = await sourceFor(owner);
    if (!sameSource(run, source, owner) || !reusable(run) || !providerSnapshots.readNewReview ||
        ((run.actorAdminId || run.delegationId || delegation) && !matchesDelegatedRun(run, delegation)) ||
        !(+now() < newReviewDeadline(run))) return null;
    if (delegation) await delegation.assert(source);
    let query = ImportSyncRunModel.findOne({ _id: run._id, usuarioId: owner });
    if (query?.select) query = query.select("+plan");
    if (query?.lean) query = query.lean();
    const current = await query;
    if (!current || String(current._id) !== String(run._id) || !sameSource(current, source, owner) || !reusable(current) ||
        ((current.actorAdminId || current.delegationId || delegation) && !matchesDelegatedRun(current, delegation)) ||
        current.snapshotDigest !== run.snapshotDigest || JSON.stringify(current.plan) !== JSON.stringify(run.plan) ||
        newReviewDeadline(current) !== newReviewDeadline(run)) return null;
    const evidence = await providerSnapshots.readNewReview({ run: current, usuarioId: owner, source });
    const until = Math.min(newReviewDeadline(current, evidence.fetchedAt), +new Date(evidence.reviewExpiresAt));
    if (!(+now() < until) || !receivedNewSnapshotValid(evidence.snapshot) ||
        snapshotDigest(evidence.snapshot) !== current.snapshotDigest) return null;
    const reviews = await readInmowebNewReviews(current, evidence.snapshot, PropiedadModel,
      { externalId: request.externalId, review: "duplicates" }, DifferentDecisionModel);
    const candidate = reviews[0]?.candidates?.find(row => row.candidateId === request.candidateId);
    if (!candidate || !(request.index >= 0 && request.index < (candidate.photoCounts?.[request.side] || 0))) return null;
    let images;
    if (request.side === "crm") {
      const record = evidence.snapshot.properties.find(row => row.data.externalId === request.externalId);
      images = record?.data?.imagenes;
    } else {
      const property = await PropiedadModel.findOne({ _id: request.candidateId, usuarioId: owner }).select("usuarioId imagenes").lean();
      if (!property || String(property.usuarioId) !== String(owner) || String(property._id) !== request.candidateId) return null;
      images = property.imagenes;
    }
    const finalSource = await sourceFor(owner);
    const finalRun = await ImportSyncRunModel.findOne({ _id: run._id, usuarioId: owner }).select("+plan").lean();
    if (!finalRun || String(finalRun._id) !== String(run._id) || !sameSource(finalRun, finalSource, owner) || !reusable(finalRun) ||
        ((finalRun.actorAdminId || finalRun.delegationId || delegation) && !matchesDelegatedRun(finalRun, delegation)) ||
        finalRun.snapshotDigest !== current.snapshotDigest || JSON.stringify(finalRun.plan) !== JSON.stringify(current.plan) ||
        newReviewDeadline(finalRun) !== newReviewDeadline(current) || !(+now() < until)) return null;
    if (delegation) await delegation.assert(finalSource);
    return Array.isArray(images) && typeof images[request.index] === "string" ? { url: images[request.index] } : null;
  } });
  // Decisions are review metadata only. Never renew the import lease or change a listing.
  async function changeDecision({ run, owner, delegation }, request, action) {
    const conflict = () => Object.assign(new Error("Revisión desactualizada"), { status: 409 });
    const undo = action === "undo", duplicate = action === "duplicate";
    const model = duplicate ? DuplicateDecisionModel : DifferentDecisionModel;
    if (!model || !DifferentDecisionModel || !request || !loadDecisionSnapshot || !providerSnapshots.readNewReview) throw conflict();
    const source = await sourceFor(owner);
    const validRun = (current, activeSource) => current && String(current._id) === String(run._id) &&
      sameSource(current, activeSource, owner) && reusable(current) &&
      (!(current.actorAdminId || current.delegationId || delegation) || matchesDelegatedRun(current, delegation)) &&
      current.snapshotDigest === run.snapshotDigest && JSON.stringify(current.plan) === JSON.stringify(run.plan) &&
      newReviewDeadline(current) === newReviewDeadline(run);
    if (!validRun(run, source) || !(+now() < newReviewDeadline(run))) throw conflict();
    if (delegation) await delegation.assert(source);
    const evidence = await providerSnapshots.readNewReview({ run, usuarioId: owner, source });
    const until = Math.min(newReviewDeadline(run, evidence.fetchedAt), +new Date(evidence.reviewExpiresAt));
    if (!(+now() < until) || !receivedNewSnapshotValid(evidence.snapshot) ||
        snapshotDigest(evidence.snapshot) !== run.snapshotDigest) throw conflict();
    const query = { externalId: request.externalId, review: "duplicates" };
    const matches = reviews => {
      const review = reviews.find(row => row.externalId === request.externalId);
      const candidate = (undo ? review?.differentReviewed : review?.candidates)?.find(row => row.candidateId === request.candidateId);
      return candidate && candidate.evidenceHash === request.evidenceHash && (!undo || candidate.reviewedAt === request.reviewedAt);
    };
    if (!matches(await readInmowebNewReviews(run, evidence.snapshot, PropiedadModel, query, DifferentDecisionModel))) throw conflict();
    // Refresh transport only when the shared, source-scoped five-minute cache is stale.
    // The returned data is used solely for decision validation, not bound to this run.
    const live = await loadDecisionSnapshot({ owner, source, delegation });
    if (!live || !receivedNewSnapshotValid(live.snapshot) || !(+now() >= +new Date(live.fetchedAt)) ||
        !(+now() - +new Date(live.fetchedAt) < 300000) || !(+now() < until)) throw conflict();
    if (!matches(await readInmowebNewReviews(run, live.snapshot, PropiedadModel, query, DifferentDecisionModel))) throw conflict();
    // A previous import or reviewed duplicate must not be reclassified from an old NEW review.
    const scope = { usuarioId: owner, importSourceId: source._id, sourceIdentityHash: source.feedUrlHash, externalId: request.externalId };
    if (await PropiedadModel.findOne({ usuarioId: owner, importSourceId: source._id, source: "crm", externalId: request.externalId }).select("_id").lean()) throw conflict();
    if (DuplicateDecisionModel && await DuplicateDecisionModel.findOne({ ...scope, active: true }).lean()) throw conflict();
    await model.init();
    const finalSource = await sourceFor(owner);
    const current = await ImportSyncRunModel.findOne({ _id: run._id, usuarioId: owner }).select("+plan").lean();
    if (!validRun(current, finalSource) || !(+now() < until) || !(+now() - +new Date(live.fetchedAt) < 300000)) throw conflict();
    if (delegation) await delegation.assert(finalSource);
    if (!matches(await readInmowebNewReviews(run, live.snapshot, PropiedadModel, query, DifferentDecisionModel)) || !(+now() < until) || !(+now() - +new Date(live.fetchedAt) < 300000)) throw conflict();
    if (undo) {
      if (!await undoDifferentPair(model, scope, request)) throw conflict();
    } else if (duplicate) {
      // Existing duplicate-review semantics; do not overwrite a concurrent active decision.
      const result = await model.updateOne({ usuarioId: owner, importSourceId: source._id, externalId: request.externalId,
        $or: [{ active: false }, { sourceIdentityHash: { $ne: source.feedUrlHash } }] },
        { $set: { propiedadId: request.candidateId, reviewedBy: delegation?.actorAdminId || owner,
          reviewedAt: now(), sourceIdentityHash: source.feedUrlHash, active: true } }, { upsert: true, runValidators: true });
      if (!(result.matchedCount || result.upsertedCount)) throw conflict();
    } else {
      await model.updateOne({ ...scope, propiedadId: request.candidateId },
        { $set: { evidenceHash: request.evidenceHash, reviewedBy: delegation?.actorAdminId || owner, reviewedAt: now() } },
        { upsert: true, runValidators: true });
    }
    return { ok: true };
  }
  return {
    evaluate, photo,
    recordDifferent: (context, request) => changeDecision(context, request, "different"),
    undoDifferent: (context, request) => changeDecision(context, request, "undo"),
    recordDuplicate: (context, request) => changeDecision(context, request, "duplicate"),
    async byId(id, owner, delegation) {
      let query = ImportSyncRunModel.findOne({ _id: id, usuarioId: owner });
      if (query?.select) query = query.select("+plan");
      if (query?.lean) query = query.lean();
      const run = await query;
      return run && String(run.usuarioId) === String(owner) ? evaluate(run, owner, undefined, delegation) : null;
    },
    async latest(owner) {
      const source = await sourceFor(owner);
      if (!source || source.feedType !== "inmoweb" || source.activo !== true || String(source.usuarioId) !== String(owner)) return null;
      // Do not filter by status or walk backwards past a consumed/indeterminate run.
      let query = ImportSyncRunModel.findOne({ usuarioId: owner, importSourceId: source._id });
      query = query.sort({ startedAt: -1, _id: -1 });
      if (query?.select) query = query.select("+plan");
      if (query?.lean) query = query.lean();
      const run = await query;
      if (!run || run.feedType !== "inmoweb" || !sameSource(run, source, owner) || !reusable(run)) return null;
      return evaluate(run, owner, source);
    }
  };
}
