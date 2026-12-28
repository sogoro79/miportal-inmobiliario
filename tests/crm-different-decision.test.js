import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { pairEvidenceHash, parseDifferentDecision, savedDifferentPairs } from "../utils/import/inmowebDifferentDecision.js";

const owner = "507f1f77bcf86cd799439099", source = "507f1f77bcf86cd799439098", candidate = "507f1f77bcf86cd799439097";
const incoming = { titulo: "Casa", precio: 2000, imagenes: ["https://example.test/a?token=private"] };
const property = { titulo: "Otra casa", precio: 1800, piscina: false, imagenes: ["https://example.test/b"] };
const evidenceHash = pairEvidenceHash(incoming, property);
const request = { externalId: "A", candidateId: candidate, evidenceHash };

test("fingerprint changes for relevant evidence on either side, not unrelated timestamps", () => {
  assert.match(evidenceHash, /^[a-f0-9]{64}$/);
  assert.equal(pairEvidenceHash({ ...incoming, updatedAt: new Date() }, property), evidenceHash);
  for (const change of [{ precio: 2001 }, { piscina: false }, { imagenes: ["https://example.test/other"] }, { descripcion: "New description" }])
    assert.notEqual(pairEvidenceHash({ ...incoming, ...change }, property), evidenceHash);
  assert.notEqual(pairEvidenceHash(incoming, { ...property, piscina: true }), evidenceHash);
  assert.notEqual(pairEvidenceHash(incoming, { ...property, habitaciones: 3 }), evidenceHash);
});
test("strict request and stored decisions stay scoped to owner, source identity and record", async () => {
  assert.deepEqual(parseDifferentDecision(request), request);
  for (const bad of [{ ...request, owner }, { ...request, url: "https://example.test" }, { ...request, evidenceHash: "fake" },
    { ...request, candidateId: {} }, { ...request, externalId: "https://example.test/a" }]) assert.equal(parseDifferentDecision(bad), null);
  const scope = { usuarioId: owner, importSourceId: source, sourceIdentityHash: "a".repeat(64), externalId: "A" };
  const expected = { ...scope, propiedadId: candidate, evidenceHash };
  const model = { find(filter) { assert.deepEqual(filter, scope); return { lean: async () => [expected,
      { ...expected, usuarioId: "foreign" }, { ...expected, sourceIdentityHash: "b".repeat(64) }, { ...expected, externalId: "B" }] }; } };
  assert.deepEqual(await savedDifferentPairs(model, scope, "A"), [expected]);
});
test("shared UI explicitly confirms a pair, sends only that pair and reports saved decision", async () => {
  function element(tag) { return { tag, children: [], setAttribute() {}, append(n) { this.children.push(n); }, replaceChildren() { this.children = []; } }; }
  const window = {}, root = element("div"), sent = [], flatten = n => [n, ...n.children.flatMap(flatten)];
  let approve = false;
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js", import.meta.url), "utf8"),
    { window, document: { createElement: element }, setTimeout() {}, confirm: () => approve });
  const expiry = new Date(Date.now() + 60000).toISOString();
  const run = { runId: "A", newReviewExpiresAt: expiry, expiresAt: expiry, snapshotExpiresAt: expiry, snapshotState: "valid",
    newReviews: [{ externalId: "A", fields: {}, candidates: [{ candidateId: candidate, evidenceHash, comparison: [] }], differentReviewedCount: 1 }] };
  window.renderInmowebNewReview(root, run, "A", async () => run, undefined, undefined, async candidate => { sent.push(candidate.candidateId); return { ok: true }; });
  await flatten(root).find(n => n.textContent === "Revisar posibles duplicados").onclick();
  const button = flatten(root).find(n => n.textContent === "Son inmuebles diferentes");
  assert.ok(button); assert.equal(button.disabled, false);
  await button.onclick(); assert.deepEqual(sent, []);
  approve = true; await button.onclick(); assert.deepEqual(sent, [candidate]);
  assert.ok(flatten(root).some(n => n.textContent?.startsWith("Decisión guardada.")));
});
