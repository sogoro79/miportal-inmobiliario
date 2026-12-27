import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readCommunicationPreference } from "./communicationPreferences.js";

export const CAMPAIGN_ID = "ano-nuevo-2027";
export const MAX_CAMPAIGN_BATCH = 10;
const objectId = /^[a-f0-9]{24}$/i;
const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizeEmail = value => String(value || "").trim().toLowerCase();
const emailHash = email => createHash("sha256").update(normalizeEmail(email)).digest("hex");
export const deliveryId = email => CAMPAIGN_ID + ":" + emailHash(email);

export function isCampaignEligible(user) {
  return Boolean(user && user.role !== "admin" && user.activo !== false && user.verificado === true &&
    validEmail.test(normalizeEmail(user.email)) && readCommunicationPreference(user).comunicacionesEstado === "autorizado");
}

export function createUnsubscribeToken(user, secret = process.env.JWT_SECRET) {
  if (!secret || !objectId.test(String(user?._id)) || !validEmail.test(normalizeEmail(user?.email))) throw new Error("Baja no disponible");
  const payload = String(user._id) + "." + emailHash(user.email);
  const mac = createHmac("sha256", secret).update("hc24-communications-unsubscribe-v1:" + payload).digest("hex");
  return payload + "." + mac;
}
export function verifyUnsubscribeToken(token, secret = process.env.JWT_SECRET) {
  if (!secret || typeof token !== "string" || !/^[a-f0-9]{24}\.[a-f0-9]{64}\.[a-f0-9]{64}$/i.test(token)) return null;
  const [id, hash, signature] = token.split(".");
  const expected = createHmac("sha256", secret).update("hc24-communications-unsubscribe-v1:" + id + "." + hash).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;
  return { id, hash };
}
export function unsubscribeMatches(user, claims) {
  return Boolean(user && claims && String(user._id) === claims.id && emailHash(user.email) === claims.hash);
}
export function unsubscribeUrl(user, secret) {
  return "https://www.homeclick24.com/usuarios/comunicaciones/baja?token=" + encodeURIComponent(createUnsubscribeToken(user, secret));
}

export function campaignOverview(users, history) {
  const prior = new Set(history.map(entry => String(entry._id)));
  const counts = { autorizado:0, sin_confirmar:0, no_autorizado:0, elegibles:0, accepted:0 };
  const recipients = [];
  for (const user of users) {
    if (user.role === "admin") continue;
    const state = readCommunicationPreference(user).comunicacionesEstado;
    counts[state]++;
    if (!isCampaignEligible(user) || prior.has(deliveryId(user.email))) continue;
    counts.elegibles++;
    recipients.push({ id:String(user._id), nombre:user.nombre || "", email:user.email });
  }
  counts.accepted = history.filter(entry=>entry.status==="accepted").length;
  return { counts, recipients, history };
}

// reserve() must atomically insert a deterministic unique _id. Unknown provider
// results are intentionally never retried automatically, even after a restart.
export async function sendCampaignBatch({ ids, adminId, findUser, reserve, finish, send, secret }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_CAMPAIGN_BATCH ||
      ids.some(id => typeof id !== "string" || !objectId.test(id)) || new Set(ids.map(id=>id.toLowerCase())).size !== ids.length ||
      !objectId.test(String(adminId))) throw new TypeError("Selección no válida");
  const results = [];
  for (const id of ids) {
    let user = await findUser(id);
    if (!isCampaignEligible(user)) { results.push({ id, status:"ineligible" }); continue; }
    const key = deliveryId(user.email);
    const link = unsubscribeUrl(user, secret);
    const reserved = await reserve({
      _id:key, campaign:CAMPAIGN_ID, userId:user._id, nombre:user.nombre || "", email:user.email,
      adminId, status:"reserved", consentVersion:user.comunicacionesVersion, consentDate:user.comunicacionesFecha
    });
    if (!reserved) { results.push({ id, status:"duplicate" }); continue; }
    // Read again after the unique reservation, immediately before dispatch.
    user = await findUser(id);
    if (!isCampaignEligible(user) || deliveryId(user.email) !== key) {
      await finish(key,"skipped");
      results.push({ id, status:"skipped" }); continue;
    }
    let accepted = false;
    try { accepted = await send(user, link, key); } catch {}
    const status = accepted === true ? "accepted" : "uncertain";
    await finish(key,status);
    results.push({ id, status });
  }
  return results;
}
