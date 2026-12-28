// Presentation only: a bounded allowlist of listing facts. Never return URLs, descriptions,
// coordinates, raw CRM fields or provider credentials. No database or transport access.
export const safeCrmCardText = value => String(value ?? "").replace(/<[^>]*>/g, " ")
  .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|\S+@\S+|\S*[?&=]\S*/gi, "[omitido]")
  .replace(/\bBearer\s+\S+|\b(?:token|api[_-]?key|password|secret)\s*:\s*\S+/gi, "[omitido]")
  .replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);

const strings = ["referencia", "titulo", "tipoOperacion", "tipoInmueble", "localidad", "provincia"];
const numbers = ["precio", "habitaciones", "banos", "superficie", "superficieParcela"];
const features = ["garaje", "piscina", "terraza"];

export function safeCrmNewFields(record, { inmoweb = false } = {}) {
  if (!record?.data || (inmoweb && !Array.isArray(record.reviewAbsent))) return undefined;
  const incoming = { ...record.data }, fields = {};
  for (const key of [...(record.reviewAbsent || []), ...(record.reviewUnknown || [])]) delete incoming[key];
  const warnings = record.warnings || [];
  if (warnings.includes("INMOWEB_TITLE_NORMALIZED")) delete incoming.titulo;
  for (const key of strings) if (typeof incoming[key] === "string" && incoming[key].trim()) {
    const value = safeCrmCardText(incoming[key]);
    if (value) fields[key] = value;
  }
  for (const key of numbers) if (Number.isFinite(incoming[key]) && incoming[key] >= 0) fields[key] = incoming[key];
  for (const key of features) if (typeof incoming[key] === "boolean") fields[key] = incoming[key];
  if (Array.isArray(incoming.imagenes) && !warnings.includes("INMOWEB_IMAGE_URL_REJECTED"))
    fields.fotos = incoming.imagenes.length;
  return fields;
}

// Attach summaries only to visible, unambiguous NEW rows from the supplied validated snapshot.
// The original plan, selection eligibility and write payloads are not touched.
export function attachCrmNewCards(dto, snapshot, options = {}) {
  const byId = new Map();
  for (const record of snapshot.properties || []) {
    const id = record?.data?.externalId;
    if (typeof id !== "string") continue;
    byId.set(id, byId.has(id) ? null : record);
  }
  for (const row of dto.results || []) {
    if (row.type !== "NEW") continue;
    const record = byId.get(row.externalId);
    if (!record || record.errors?.length) continue;
    const fields = safeCrmNewFields(record, options);
    if (fields && Object.keys(fields).length) row.preview = fields;
  }
  return dto;
}
