import { fetchImportImage, detectImageMime } from "./imageFetcher.js";
import { createImportBudget } from "./importBudget.js";

export const MAX_REVIEW_PHOTOS = 500;
export function parsePhotoReviewQuery(query = {}) {
  if (Object.keys(query).length !== 4 ||
      typeof query.externalId !== "string" || !query.externalId.length || query.externalId.length > 200 ||
      /https?:\/\/|[<>&?=\u0000-\u001f]/i.test(query.externalId) ||
      typeof query.candidateId !== "string" || !/^[a-fA-F0-9]{24}$/.test(query.candidateId) ||
      !["crm", "home"].includes(query.side) ||
      typeof query.index !== "string" || !/^(0|[1-9][0-9]{0,2})$/.test(query.index) ||
      Number(query.index) >= MAX_REVIEW_PHOTOS) return null;
  return { externalId: query.externalId, candidateId: query.candidateId, side: query.side, index: Number(query.index) };
}
export function photoReviewCount(images) {
  return Array.isArray(images) ? Math.min(images.length, MAX_REVIEW_PHOTOS) : 0;
}
const unavailable = () => Object.assign(new Error("Foto no disponible."), { status: 404 });
// Only authorized, server-selected URLs reach the existing SSRF-safe image downloader.
// Nothing is uploaded or persisted; no source URL is included in the response.
export function createPhotoReviewLoader({ resolveTarget, fetchPhoto = fetchImportImage }) {
  let active = 0;
  return async (context, request) => {
    if (active >= 4) throw Object.assign(new Error("Vista previa ocupada."), { status: 429 });
    active++;
    const budget = createImportBudget({ timeoutMs: 12000 });
    try {
      const first = await budget.run(() => resolveTarget(context, request));
      if (!first || typeof first.url !== "string" || !/^https?:\/\//i.test(first.url)) throw unavailable();
      const buffer = await budget.run(() => fetchPhoto(first.url, { budget, timeoutMs: 8000, maxRedirects: 2 }));
      const mime = detectImageMime(buffer);
      if (!mime) throw unavailable();
      const latest = await budget.run(() => resolveTarget(context, request));
      if (!latest || latest.url !== first.url) throw unavailable();
      return { buffer, mime };
    } catch (error) {
      if ([403, 429, 504].includes(error?.status)) throw Object.assign(new Error("Foto no disponible."), { status: error.status });
      throw unavailable();
    } finally { budget.dispose(); active--; }
  };
}
export function sendReviewPhoto(res, photo) {
  res.set({ "Cache-Control": "private, no-store", "Content-Type": photo.mime,
    "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff",
    "Content-Length": String(photo.buffer.length) });
  return res.end(photo.buffer);
}
