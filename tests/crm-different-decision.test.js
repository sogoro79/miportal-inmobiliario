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

test("undo is strict and deletes only the exact scoped decision and revision", async () => {
  const { parseUndoDifferentDecision, undoDifferentPair } = await import("../utils/import/inmowebDifferentDecision.js");
  const reviewedAt = "2026-12-28T22:20:00.000Z";
  const undo = { ...request, reviewedAt };
  assert.deepEqual(parseUndoDifferentDecision(undo), undo);
  for (const bad of [request, { ...undo, reviewedAt: "yesterday" }, { ...undo, usuarioId: owner }])
    assert.equal(parseUndoDifferentDecision(bad), null);
  const scope = { usuarioId: owner, importSourceId: source, sourceIdentityHash: "a".repeat(64) };
  let count = 1;
  const model = { async deleteOne(filter) {
    assert.deepEqual(filter, { ...scope, externalId: request.externalId, propiedadId: candidate, evidenceHash, reviewedAt: new Date(reviewedAt) });
    return { deletedCount: count-- };
  } };
  assert.equal(await undoDifferentPair(model, scope, undo), true);
  assert.equal(await undoDifferentPair(model, scope, undo), false);
});

test("shared undo UI shows only saved pairs, asks for confirmation, and disables stale writes", async () => {
  function element(tag) { return { tag, children: [], setAttribute() {}, append(n) { this.children.push(n); }, replaceChildren() { this.children = []; } }; }
  const window = {}, root = element("div"), sent = [], flatten = n => [n, ...n.children.flatMap(flatten)];
  let approve = false, time = Date.now();
  class Clock extends Date { static now() { return time; } }
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js", import.meta.url), "utf8"),
    { window, document: { createElement: element }, Date: Clock, setTimeout() {}, confirm: () => approve });
  const expiry = new Date(time + 60000).toISOString();
  const saved = { candidateId: candidate, evidenceHash, reference: "CH763", title: "Otra casa", reviewedAt: "2026-12-28T22:20:00.000Z" };
  const run = { runId: "A", newReviewExpiresAt: new Date(time + 120000).toISOString(), expiresAt: expiry, snapshotExpiresAt: expiry, snapshotState: "valid",
    newReviews: [{ externalId: "A", fields: { referencia: "CH911" }, candidates: [], differentReviewedCount: 1, differentReviewed: [saved] }] };
  window.renderInmowebNewReview(root, run, "A", async () => run, undefined, undefined, undefined, async pair => { sent.push(pair); return { ok: true }; });
  const review = flatten(root).find(n => n.textContent === "Revisar posibles duplicados");
  await review.onclick();
  assert.ok(flatten(root).some(n => n.textContent === "CH911 frente a CH763"));
  let button = flatten(root).find(n => n.textContent === "Deshacer decisión");
  await button.onclick(); assert.equal(sent.length, 0);
  approve = true; await button.onclick(); assert.deepEqual(sent, [saved]);
  assert.ok(flatten(root).some(n => n.textContent?.startsWith("Decisión deshecha.")));
  time += 60001;
  await review.onclick();
  button = flatten(root).find(n => n.textContent === "Deshacer decisión");
  assert.equal(button.disabled, true); await button.onclick(); assert.equal(sent.length, 1);
});

test("extended review enables all three decisions after five minutes, never after thirty", async () => {
  function element(tag) { return { tag, children: [], setAttribute() {}, append(n) { this.children.push(n); }, replaceChildren() { this.children = []; } }; }
  let time=Date.now(); const start=time, sent=[], window={}, root=element("div"), flatten=n=>[n,...n.children.flatMap(flatten)];
  class Clock extends Date { static now() { return time; } }
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},Date:Clock,setTimeout(){},confirm:()=>true});
  const short=new Date(start+300000).toISOString(), long=new Date(start+1800000).toISOString();
  const run={runId:"A",newReviewExpiresAt:long,decisionReviewExpiresAt:long,snapshotExpiresAt:short,expiresAt:short,snapshotState:"unavailable",
    newReviews:[{externalId:"A",fields:{},candidates:[{candidateId:candidate,evidenceHash,comparison:[]}],
      differentReviewedCount:1,differentReviewed:[{candidateId:"507f1f77bcf86cd799439096",evidenceHash,reviewedAt:new Date(start).toISOString()}]}]};
  const act=kind=>async()=>{sent.push(kind);return {ok:true}};
  time=start+600000;
  window.renderInmowebNewReview(root,run,"A",async()=>run,act("duplicate"),undefined,act("different"),act("undo"));
  const review=flatten(root).find(n=>n.textContent==="Revisar posibles duplicados");
  for (const [label,kind] of [["Son inmuebles diferentes","different"],["Deshacer decisión","undo"],["Marcar como duplicado revisado","duplicate"]]) {
    await review.onclick(); const button=flatten(root).find(n=>n.textContent===label);
    assert.ok(button);assert.equal(button.disabled,false);await button.onclick();assert.equal(sent.at(-1),kind);
  }
  await review.onclick();const button=flatten(root).find(n=>n.textContent==="Deshacer decisión");
  time=start+1800000;await button.onclick();assert.deepEqual(sent,["different","undo","duplicate"]);
});
