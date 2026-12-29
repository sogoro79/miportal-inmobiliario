import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { canAccessCrm, requireCrmAccess } from "../middleware/crmAccess.js";

test("CRM solo permite tipos profesionales y planes VIP existentes; no hay excepciones implícitas", () => {
  for (const tipoProfesional of ["inmobiliaria", "agente_autonomo", "otro_profesional_inmobiliario"]) {
    assert.equal(canAccessCrm({ tipoProfesional, plan: "gratis" }), true);
  }
  for (const plan of ["vip", "vip_trial"]) assert.equal(canAccessCrm({ plan }), true);
  for (const user of [null, {}, { tipoProfesional: "" }, { tipoProfesional: "particular" },
    { tipoProfesional: "Inmobiliaria" }, { plan: "basic" }, { plan: "pro_agentes" }, { role: "admin" }]) {
    assert.equal(canAccessCrm(user), false);
  }
});

test("guard CRM bloquea antes del siguiente handler e ignora claims de body/query", () => {
  function check(user, expected) {
    let code, json, passed = 0;
    const req = { user, body: { tipoProfesional: "inmobiliaria" }, query: { plan: "vip" } };
    const res = { status(value) { code = value; return this; }, json(value) { json = value; return this; } };
    requireCrmAccess(req, res, () => { passed++; });
    assert.equal(code, expected);
    assert.equal(passed, expected === undefined ? 1 : 0);
    if (expected === 403) assert.equal(json.code, "CRM_ACCESS_FORBIDDEN");
  }
  check(undefined, 401);
  check({ id: "owner", plan: "gratis" }, 403);
  check({ id: "owner", tipoProfesional: "inmobiliaria" }, undefined);
  check({ id: "owner", plan: "vip" }, undefined);
});

test("regla del servidor coincide con la visibilidad del CRM en el perfil", () => {
  const html = fs.readFileSync(new URL("../public/perfil.html", import.meta.url), "utf8");
  const source = html.match(/function esUsuarioProfesional\(usuario\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const isProfessional = vm.runInNewContext(source + "\nesUsuarioProfesional");
  for (const tipoProfesional of [undefined, "", "inmobiliaria", "agente_autonomo", "otro_profesional_inmobiliario", "particular"]) {
    for (const plan of [undefined, "gratis", "basico", "pro_agentes", "vip", "vip_trial"]) {
      const user = { tipoProfesional, plan };
      assert.equal(canAccessCrm(user), isProfessional(user), JSON.stringify(user));
    }
  }
});

test("CRM delegado mantiene su middleware propio y todo acceso personal pasa por el guard", () => {
  const route = fs.readFileSync(new URL("../routes/crmImport.js", import.meta.url), "utf8");
  const admin = fs.readFileSync(new URL("../routes/adminCrm.js", import.meta.url), "utf8");
  const auth = fs.readFileSync(new URL("../middleware/auth.js", import.meta.url), "utf8");
  const delegateAt = route.indexOf('router.use("/admin/users/:userId"');
  const gateAt = route.indexOf("router.use(requireAuth, requireCrmAccess)");
  assert.ok(delegateAt >= 0 && gateAt > delegateAt);
  const ownRoutes = [...route.matchAll(/router\.(?:get|post|put|patch|delete)\(/g)];
  assert.ok(ownRoutes.length >= 16);
  assert.ok(ownRoutes.every(match => match.index > gateAt));
  assert.match(admin, /router\.use\(requireAdmin\)/);
  assert.match(auth, /tipoProfesional: usuario\.tipoProfesional/);
});
