import { createHash } from "node:crypto";

const objectId = /^[a-f0-9]{24}$/i;
const digest = /^[a-f0-9]{64}$/;
const relevant = ["externalId", "referencia", "titulo", "descripcion", "precio", "tipoOperacion", "tipoInmueble",
  "localidad", "provincia", "ubicacionPublica", "superficie", "superficieParcela", "habitaciones", "habitacionesEstado",
  "banos", "piscina", "terraza", "garaje", "imagenes", "source", "importSourceId"];
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value == null ? null : typeof value === "boolean" || typeof value === "number" ? value : String(value);

// Only a digest is persisted or returned. Image URLs and descriptions never enter the decision record.
export function pairEvidenceHash(incoming, property) {
  return createHash("sha256").update(JSON.stringify(["inmoweb-different-v1",
    ...[incoming, property].map(record => relevant.map(key => canonical(record[key])))] )).digest("hex");
}

export function parseDifferentDecision(body) {
  if (!body || typeof body !== "object" || Object.keys(body).length !== 3 ||
      typeof body.externalId !== "string" || !body.externalId.trim() || body.externalId !== body.externalId.trim() ||
      body.externalId.length > 200 || /https?:\/\/|[<>&?=\u0000-\u001f]/i.test(body.externalId) ||
      typeof body.candidateId !== "string" || !objectId.test(body.candidateId) ||
      typeof body.evidenceHash !== "string" || !digest.test(body.evidenceHash)) return null;
  return { externalId: body.externalId, candidateId: body.candidateId.toLowerCase(), evidenceHash: body.evidenceHash };
}

export async function savedDifferentPairs(model, run, externalId) {
  if (!model) return [];
  const rows = await model.find({ usuarioId: run.usuarioId, importSourceId: run.importSourceId,
    sourceIdentityHash: run.sourceIdentityHash, externalId }).lean();
  return rows.filter(row => String(row.usuarioId) === String(run.usuarioId) &&
    String(row.importSourceId) === String(run.importSourceId) && row.sourceIdentityHash === run.sourceIdentityHash &&
    row.externalId === externalId && digest.test(row.evidenceHash));
}
