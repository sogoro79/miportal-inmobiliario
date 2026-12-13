// Values returned here are for presentation only. Never use them as an apply payload.
import { baselineValid, hasOverrides } from "./syncBaseline.js";
import { compareInmowebImageBaseline } from "./inmowebImageBaseline.js";

const fields = ["precio", "titulo", "descripcion", "habitaciones", "banos", "superficie",
  "localidad", "provincia", "tipoOperacion", "tipoInmueble", "garaje", "piscina", "terraza",
  "periodicidadPrecio", "imagenes"];

function safeText(value, maxLength = 120) {
  const raw = String(value || "").replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f]/g, " ").trim();
  const scrubbed = raw.replace(/(?:https?:\/\/|www\.)\S+|\S+[?&=]\S+|\S+@\S+/gi, "[omitido]")
    .replace(/\bBearer\s+\S+|\b(?:token|api[_-]?key|password|secret)\s*:\s*\S+/gi, "[omitido]");
  return { value: scrubbed.slice(0, maxLength), redacted: scrubbed !== raw || scrubbed.length > maxLength };
}
function shortText(value) { return safeText(value, 120).value; }

export function reviewableDescription(value) {
  if (typeof value !== "string") return { value: "", redacted: true };
  return safeText(value, 5000);
}

function cell(value, field, derived = false) {
  if (value === undefined) return { kind: "absent" };
  if (value === null) return { kind: "null", derived };
  if (value === "" || value === "desconocida") return { kind: "unknown", derived };
  if (field === "descripcion") {
    const reviewed = reviewableDescription(value);
    return { kind: "text", value: reviewed.value, redacted: reviewed.redacted };
  }
  if (field === "imagenes") return Array.isArray(value) ? { kind: "value", value: value.length } : { kind: "unknown" };
  if (typeof value === "string") return { kind: derived ? "derived" : "value", value: shortText(value) };
  if (typeof value === "boolean" || Number.isFinite(value)) return { kind: "value", value };
  return { kind: "unknown" };
}

const normalize = value => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value;

// Presentation evidence only: normalized defaults are not instructions to clear local data.
function reliableIncoming(record, field, local) {
  if (!Array.isArray(record.reviewAbsent) || record.reviewAbsent.includes(field) ||
      record.reviewUnknown?.includes(field) || !Object.hasOwn(record.data, field)) return false;
  const value = record.data[field];
  if (value == null) return false;
  // The adapter derives periodicity and may synthesize/truncate titles.
  if (field === "periodicidadPrecio" ||
      (field === "titulo" && record.warnings?.includes("INMOWEB_TITLE_NORMALIZED"))) return false;
  if (["garaje", "piscina", "terraza"].includes(field)) return typeof value === "boolean";
  if (["precio", "habitaciones", "banos", "superficie"].includes(field)) return Number.isFinite(value);
  if (field === "imagenes") return Array.isArray(local) && Array.isArray(value) &&
    !record.warnings?.includes("INMOWEB_IMAGE_URL_REJECTED");
  if (typeof value !== "string") return false;
  const text = normalize(value);
  if (/^(?:desconocid[oa]|unknown)$/i.test(text)) return false;
  // Only description has supplied/absent evidence for an explicitly empty string.
  return text !== "" || field === "descripcion";
}

export function compareInmowebProperty(property, record) {
  const changes = [];
  for (const field of fields) {
    if (!reliableIncoming(record, field, property[field])) continue;
    const incoming = record.data[field], local = property[field];
    if (field === "imagenes" && Array.isArray(local) && Array.isArray(incoming) && local.length === incoming.length) continue;
    if (normalize(local) === normalize(incoming)) continue;
    changes.push({ field, local: cell(local, field), crm: field === "descripcion" && normalize(incoming) === ""
      ? { kind: "text", value: "", redacted: false } : cell(incoming, field) });
  }
  return { changes, uncertain: !baselineValid(property) || hasOverrides(property), title: shortText(property.titulo),
    reference: shortText(property.referencia) };
}

export async function readInmowebComparisons(run, snapshot, PropiedadModel) {
  const entries = run.plan.filter(e => e.propiedadId && !["INVALID", "MISSING"].includes(e.type));
  if (!entries.length) return [];
  const comparable = entries.filter(e => Number.isFinite(e.expectedContentRevision));
  let propertyQuery = comparable.length ? PropiedadModel.find({
    usuarioId: run.usuarioId, importSourceId: run.importSourceId,
    source: "crm", externalId: { $in: comparable.map(e => e.externalId) }
  }) : null;
  if (propertyQuery?.select) propertyQuery = propertyQuery.select("+crmImageFingerprints +crmImageFingerprintVersion");
  if (propertyQuery?.lean) propertyQuery = propertyQuery.lean();
  const properties = propertyQuery ? await propertyQuery : [];
  const rows = [];
  for (const entry of entries) {
    if (!Number.isFinite(entry.expectedContentRevision)) {
      rows.push({ externalId: entry.externalId, unavailable: true });
      continue;
    }
    const records = snapshot.properties.filter(r => r.data.externalId === entry.externalId);
    if (records.length !== 1 || records[0].errors.length) continue;
    if (!Array.isArray(records[0].reviewAbsent)) return undefined;
    const matches = properties.filter(p => p.source === "crm" && String(p.usuarioId) === String(run.usuarioId) &&
      String(p.importSourceId) === String(run.importSourceId) && p.externalId === entry.externalId);
    const p = matches[0];
    if (matches.length !== 1 || String(p._id) !== String(entry.propiedadId) ||
        (p.contentRevision ?? 0) !== entry.expectedContentRevision) {
      rows.push({ externalId: entry.externalId, stale: true });
      continue;
    }
    const diff = compareInmowebProperty(p, records[0]);
    const imageChange = Array.isArray(records[0].data.imagenes)
      ? compareInmowebImageBaseline(p, records[0].data.imagenes) : null;
    if (imageChange?.available && (imageChange.added || imageChange.removed || imageChange.reordered) &&
        !diff.changes.some(change => change.field === "imagenes")) {
      diff.changes.push({ field: "imagenes",
        local: cell(p.imagenes, "imagenes"), crm: cell(records[0].data.imagenes, "imagenes") });
    }
    if (diff.changes.length) rows.push({ externalId: entry.externalId,
      expectedContentRevision: entry.expectedContentRevision,
      ...(imageChange && diff.changes.some(change => change.field === "imagenes") ? { imageChange } : {}), ...diff });
  }
  return rows;
}
