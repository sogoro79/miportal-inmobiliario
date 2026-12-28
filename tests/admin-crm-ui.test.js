import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const commonCard = fs.readFileSync(new URL("../public/js/crm-new-card.js", import.meta.url), "utf8");
const script = fs.readFileSync(new URL("../public/js/admin-crm.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
function element(tag) {
  return { tag, children: [], textContent: "", disabled: false, style: {},
    addEventListener() {}, append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, showModal() { this.open = true; }, close() { this.open = false; } };
}
test("admin opens the target's CRM, simulates without importing, and confirms selected NEW for that account", async () => {
  assert.match(html, /abrirCrmDelegado\('\$\{u\._id\}'\)/);
  const elements = new Map(), calls = [], prompts = [];
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, element("div"));
    return elements.get(id);
  }, createElement: element, createTextNode: text => Object.assign(element("text"), { textContent: text }) };
  const get = key => document.getElementById("crmDelegated" + key);
  const date = new Date(Date.now() + 60000).toISOString();
  const responses = {
    source: { nombre: "Titular ficticio", provider: "inmoweb", sourceConfigured: true, active: true, authorized: true,
      grantActive: true, planActive: true, plan: "pro", available: 2, feedUrlMasked: "https://example.test/..." },
    simulate: { runId: "run", snapshotCount: 2, newCount: 2, newImportEligible: true, expiresAt: date, snapshotExpiresAt: date,
      results: [{ type: "NEW", externalId: "ALLOW", importNewEligible: true, preview: { titulo:"Casa de prueba", referencia:"CH-1", precio:2000 } }, { type: "NEW", externalId: "DENY", importNewEligible: false }] },
    "import-new": { newImport: { status: "completed", counts: { imported: 1 } } }
  };
  const context = vm.createContext({ window: {}, document, adminToken: "admin-test-token", Date,
    confirm(message) { prompts.push(message); return true; },
    fetch: async (path, opts) => {
      assert.match(path, /^\/api\/crm-import\/admin\/users\/target\//);
      assert.equal(opts.headers.Authorization, "Bearer admin-test-token");
      calls.push([path.split("/").at(-1), opts.body && JSON.parse(opts.body)]);
      return { ok: true, json: async () => responses[calls.at(-1)[0]] };
    } });
  context.document.createElement = tag => Object.assign(element(tag), { setAttribute() {} });
  vm.runInContext(commonCard, context);
  vm.runInContext(script, context);
  await context.window.abrirCrmDelegado("target");
  assert.equal(get("Target").textContent, "Estás importando inmuebles para: Titular ficticio");
  assert.deepEqual(calls.map(c => c[0]), ["source"]);
  await get("Simulate").onclick();
  const rows = get("Results").children;
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const nodes = rows.flatMap(flatten);
  assert.ok(nodes.some(node => node.textContent === "Casa de prueba"));
  const inputs = nodes.filter(item => item.tag === "input");
  assert.deepEqual(inputs.map(input => input.value), ["ALLOW"]);
  inputs[0].checked = true;
  await rows.find(el => el.textContent === "Importar seleccionados").onclick();
  assert.deepEqual(calls.at(-1), ["import-new", { runId: "run", externalIds: ["ALLOW"] }]);
  assert.match(prompts[0], /Titular ficticio.*directamente en su cuenta/);
  assert.equal(get("Results").children.some(el => el.textContent === "Importar seleccionados"), false);
});

test("missing source shows setup; saving needs consent, clears the URL, and enables simulation only after reloading", async () => {
  const elements = new Map(), calls = [];
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, element("div"));
    return elements.get(id);
  } };
  const get = key => document.getElementById("crmDelegated" + key);
  let configured = false, failureStatus = null, failureCode;
  const context = vm.createContext({ window: {}, document, adminToken: "admin-test-token",
    fetch: async (path, options) => {
      calls.push([path, options.method]);
      if (failureStatus) return { ok: false, status: failureStatus, json: async () => ({ code: failureCode }) };
      if (options.method === "POST") {
        const body = JSON.parse(options.body);
        assert.deepEqual(body, { expressConsentConfirmed: true, feedType: "inmoweb", feedUrl: "https://example.test/feed?key=synthetic-only" });
        configured = true;
        return { ok: true, json: async () => ({ configured: true }) };
      }
      return { ok: true, json: async () => ({ nombre: "Titular de prueba", active: true, plan: "vip", available: 3,
        planActive: true, sourceState: configured ? "configured" : "missing", sourceConfigured: configured,
        feedUrlMasked: configured ? "https://example.test/...?..." : null, authorized: configured, grantActive: configured }) };
    } });
  vm.runInContext(script, context);
  await context.window.abrirCrmDelegado("target");
  assert.match(get("Source").textContent, /todavía no tiene una fuente CRM configurada/);
  assert.match(get("Source").textContent, /Autorización no registrada/);
  assert.match(get("Source").textContent, /Usuario activo/);
  assert.equal(get("Status").textContent, "");
  assert.equal(get("Simulate").disabled, true);
  assert.equal(get("Configure").hidden, false);
  get("Configure").onclick(); assert.equal(get("Setup").hidden, false);
  get("Url").value = "https://example.test/feed?key=synthetic-only";
  await get("Save").onclick(); assert.equal(calls.length, 1);
  get("Attest").checked = true; await get("Save").onclick();
  assert.equal(get("Url").value, ""); assert.equal(get("Setup").hidden, true);
  assert.equal(get("Simulate").disabled, false); assert.equal(get("Configure").hidden, true);
  assert.match(get("Source").textContent, /Autorización activa/);
  assert.doesNotMatch([...elements.values()].map(el => el.textContent).join(" "), /synthetic-only|key=/);
  assert.deepEqual(calls, [
    ["/api/crm-import/admin/users/target/source", "GET"], ["/api/crm-import/admin/users/target/source", "POST"],
    ["/api/crm-import/admin/users/target/source", "GET"] ]);
  get("Close").onclick(); failureStatus = 500;
  await context.window.abrirCrmDelegado("target"); assert.match(get("Status").textContent, /No se pudo cargar el estado CRM/);
  assert.equal(get("Configure").hidden, true);
  get("Close").onclick(); failureStatus = 401;
  await context.window.abrirCrmDelegado("target"); assert.match(get("Status").textContent, /sesión ha caducado/);
  for (const [code, status, message] of [
    ['CRM_TARGET_NOT_FOUND', 404, 'No se encontró el titular.'],
    ['CRM_TARGET_NOT_ALLOWED', 403, 'Este titular no está autorizado para la importación delegada.'],
    ['CRM_TARGET_INACTIVE', 403, 'El titular está inactivo.']
  ]) {
    get("Close").onclick(); failureStatus = status; failureCode = code;
    await context.window.abrirCrmDelegado("target");
    assert.equal(get("Status").textContent, message);
    assert.equal(get("Simulate").disabled, true);
  }
});

for (const terminal of ["completed", "failed", "indeterminate"]) {
  test(`lost POST reads importing once and manual consultation shows ${terminal}`, async () => {
    const elements = new Map(), paths = [];
    const document = { getElementById(id) {
      if (!elements.has(id)) elements.set(id, element("div"));
      return elements.get(id);
    }, createElement: element, createTextNode: text => Object.assign(element("text"), { textContent: text }) };
    const get = key => document.getElementById("crmDelegated" + key);
    const until = new Date(Date.now() + 60000).toISOString();
    const run = { runId: "r", snapshotCount: 10, newCount: 10, expiresAt: until, snapshotExpiresAt: until,
      newImportEligible: true, results: [{ type: "NEW", externalId: "ref", importNewEligible: true }] };
    let status = "importing";
    const context = vm.createContext({ window: {}, document, Date, adminToken: "test", confirm: () => true,
      fetch: async path => {
        paths.push(path);
        if (path.endsWith("/import-new")) throw new TypeError("network error");
        const receipt = { status, counts: { imported: status === "importing" ? 8 : 10 },
          ...(status === "failed" && { failureCode: "SYNC_NEW_PLAN_LIMIT" }) };
        const result = path.endsWith("/source") ? { authorized: true, planActive: true, available: 10 }
          : path.endsWith("/simulate") ? run : { ...run, newImportEligible: false, newImport: receipt };
        return { ok: true, json: async () => result };
      } });
    vm.runInContext(script, context);
    await context.window.abrirCrmDelegado("target");
    await get("Simulate").onclick();
    const button = name => get("Results").children.find(el => el.textContent === name);
    get("Results").children.flatMap(el => el.children).find(el => el.tag === "input").checked = true;
    await button("Importar seleccionados").onclick();
    assert.equal(get("Status").textContent, "La importación continúa procesándose…");
    assert.equal(paths.filter(p => p.endsWith("/runs/r")).length, 1);
    status = terminal;
    await button("Consultar estado").onclick();
    assert.match(get("Status").textContent, { completed: /completada/, failed: /SYNC_NEW_PLAN_LIMIT/, indeterminate: /reconciliación/ }[terminal]);
    assert.equal(paths.filter(p => p.endsWith("/runs/r")).length, 2);
    assert.equal(paths.filter(p => p.endsWith("/import-new")).length, 1);
    if (terminal === "completed") assert.ok(get("Results").children.some(el => el.textContent.includes("Anuncios importados: 10")));
  });
}


test("empty CRM review hides empty NEW heading and consult button", async () => {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, element("div"));
    return elements.get(id);
  }, createElement: element, createTextNode: text => Object.assign(element("text"), { textContent: text }) };
  const get = key => document.getElementById("crmDelegated" + key);
  const until = new Date(Date.now() + 60000).toISOString();
  const responses = {
    source: { nombre: "Titular ficticio", provider: "inmoweb", sourceConfigured: true, active: true, authorized: true,
      grantActive: true, planActive: true, plan: "vip", available: null, feedUrlMasked: "https://example.test/..." },
    simulate: { runId: "run", feedType: "inmoweb", snapshotCount: 32, newCount: 0, duplicateReviewedCount: 6,
      newImportEligible: false, newImportBlockedReason: "INMOWEB_DUPLICATE_REVIEWED", expiresAt: until,
      snapshotExpiresAt: until, comparisons: [], results: [{ type: "REVIEWED_DUPLICATE", externalId: "DUP-1" }] }
  };
  const context = vm.createContext({ window: { renderInmowebComparisons() {} }, document, adminToken: "admin-test-token", Date,
    fetch: async path => ({ ok: true, json: async () => responses[path.endsWith("/source") ? "source" : "simulate"] }) });
  vm.runInContext(script, context);
  await context.window.abrirCrmDelegado("target");
  await get("Simulate").onclick();
  const rows = get("Results").children;
  assert.ok(rows.some(el => el.textContent === "No hay anuncios nuevos para importar en esta revisión."));
  assert.equal(rows.some(el => el.textContent === "Nuevos"), false);
  assert.equal(rows.some(el => el.textContent === "Consultar estado"), false);
});
