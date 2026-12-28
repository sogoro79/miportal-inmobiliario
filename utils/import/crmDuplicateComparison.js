import { safeCrmNewFields } from "./crmNewCard.js";
import { normalizeDuplicateValue } from "../audit/inmowebDuplicateMatcher.js";

// Only these public listing facts are sent to the authorized reviewer. No location
// coordinates, descriptions, URLs, internal property fields or raw CRM records.
// Visual equality is not inferred from the number of images.
const fields = ["precio", "tipoOperacion", "tipoInmueble", "localidad", "provincia",
  "habitaciones", "banos", "superficie", "superficieParcela", "piscina", "terraza", "garaje"];

function valueState(a, b) {
  if (a == null || b == null || typeof a !== typeof b) return "unknown";
  if (typeof a === "string") {
    // Redacted or empty text cannot establish equality, even if both values are redacted.
    if (a.includes("[omitido]") || b.includes("[omitido]")) return "unknown";
    const x = normalizeDuplicateValue(a), y = normalizeDuplicateValue(b);
    if (!x || !y) return "unknown";
    return x === y ? "same" : "different";
  }
  if (typeof a === "number" && (!Number.isFinite(a) || !Number.isFinite(b))) return "unknown";
  return a === b ? "same" : "different";
}

export function duplicateComparisonRows(incomingFields, property) {
  const local = safeCrmNewFields({ data: property }) || {};
  if (property?.habitacionesEstado === "desconocido") delete local.habitaciones;
  return fields.map(field => {
    const crm = incomingFields[field] ?? null, home = local[field] ?? null;
    return { field, crm, home, state: valueState(crm, home) };
  });
}
