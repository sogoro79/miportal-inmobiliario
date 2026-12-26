import test from "node:test";
import assert from "node:assert/strict";
import { communicationPreference, readCommunicationPreference, COMMUNICATION_CONSENT_VERSION } from "../utils/communicationPreferences.js";
test("existing and incomplete preferences never imply authorization", () => {
  for (const user of [{}, { comunicacionesEstado: "autorizado" }, { ...communicationPreference(true, "registro"), comunicacionesVersion: "old" }]) {
    assert.equal(readCommunicationPreference(user).comunicacionesEstado, "sin_confirmar");
  }
});
test("explicit grant and withdrawal preserve evidence and distinguish choices", () => {
  const date = new Date("2026-12-26T20:00:00Z");
  const grant = communicationPreference(true, "registro", date);
  assert.deepEqual(readCommunicationPreference(grant), { comunicacionesEstado:"autorizado", comunicacionesFecha:date, comunicacionesVersion:COMMUNICATION_CONSENT_VERSION, comunicacionesOrigen:"registro" });
  const revoked = communicationPreference(false, "perfil", date);
  assert.equal(readCommunicationPreference({...grant,...revoked}).comunicacionesEstado, "no_autorizado");
  assert.throws(() => communicationPreference("true", "registro"));
  assert.throws(() => communicationPreference(true, "admin"));
});
