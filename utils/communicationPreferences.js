export const COMMUNICATION_CONSENT_VERSION = "2026-12-26-v1";
export const COMMUNICATION_CONSENT_TEXT = "Deseo recibir por correo electrónico novedades, promociones y felicitaciones de HomeClick24.";

export function communicationPreference(accepted, source, now = new Date()) {
  if (typeof accepted !== "boolean" || !["registro", "perfil"].includes(source)) {
    throw new TypeError("Preferencia de comunicación no válida");
  }
  return {
    comunicacionesEstado: accepted ? "autorizado" : "no_autorizado",
    comunicacionesFecha: now,
    comunicacionesVersion: COMMUNICATION_CONSENT_VERSION,
    comunicacionesOrigen: source
  };
}

export function readCommunicationPreference(user = {}) {
  const estado = user.comunicacionesEstado;
  const fecha = user.comunicacionesFecha;
  if (!["autorizado", "no_autorizado"].includes(estado) ||
      !fecha || !Number.isFinite(new Date(fecha).getTime()) ||
      user.comunicacionesVersion !== COMMUNICATION_CONSENT_VERSION ||
      !["registro", "perfil"].includes(user.comunicacionesOrigen)) {
    return { comunicacionesEstado: "sin_confirmar", comunicacionesFecha: null, comunicacionesVersion: null, comunicacionesOrigen: null };
  }
  return { comunicacionesEstado: estado, comunicacionesFecha: fecha,
    comunicacionesVersion: user.comunicacionesVersion, comunicacionesOrigen: user.comunicacionesOrigen };
}
