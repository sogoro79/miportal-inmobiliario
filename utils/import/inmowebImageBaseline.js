import crypto from "node:crypto";

export const INMOWEB_IMAGE_FINGERPRINT_VERSION = 1;

export function inmowebImageFingerprint(url) {
  if (typeof url !== "string" || !url) return null;
  return crypto.createHash("sha256").update(url).digest("hex");
}

export function inmowebImageFingerprints(urls) {
  return Array.isArray(urls) ? urls.map(inmowebImageFingerprint).filter(Boolean) : [];
}

export function compareInmowebImageBaseline(property, incomingUrls) {
  const stored = property?.crmImageFingerprints;
  if (property?.crmImageFingerprintVersion !== INMOWEB_IMAGE_FINGERPRINT_VERSION ||
      !Array.isArray(stored) || stored.some(value => !/^[a-f0-9]{64}$/.test(value))) {
    return { available: false };
  }
  const incoming = inmowebImageFingerprints(incomingUrls);
  const oldCounts = new Map(), newCounts = new Map();
  for (const value of stored) oldCounts.set(value, (oldCounts.get(value) || 0) + 1);
  for (const value of incoming) newCounts.set(value, (newCounts.get(value) || 0) + 1);
  let added = 0, removed = 0;
  for (const [value, count] of newCounts) added += Math.max(0, count - (oldCounts.get(value) || 0));
  for (const [value, count] of oldCounts) removed += Math.max(0, count - (newCounts.get(value) || 0));
  const reordered = added === 0 && removed === 0 && stored.length === incoming.length &&
    stored.some((value, index) => incoming[index] !== value);
  return { available: true, added, removed, reordered, previousCount: stored.length, incomingCount: incoming.length };
}
