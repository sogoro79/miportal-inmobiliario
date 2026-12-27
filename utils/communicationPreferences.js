export const LEGACY_COMMUNICATION_CONSENT_VERSION = "2026-12-26-v1";
export const COMMUNICATION_CONSENT_VERSION = "2026-12-26-v2";
export const COMMUNICATION_CONSENT_VERSIONS = [LEGACY_COMMUNICATION_CONSENT_VERSION, COMMUNICATION_CONSENT_VERSION];
export const COMMUNICATION_CONSENT_TEXT = "Deseo recibir por correo electrónico novedades, ofertas y comunicaciones comerciales de HomeClick24.";

export function communicationPreference(accepted, source, now = new Date(), version = COMMUNICATION_CONSENT_VERSION) {
  if (typeof accepted !== "boolean" || (source === "baja_email" && accepted) || !["registro", "perfil", "aviso_login", "baja_email"].includes(source) || !COMMUNICATION_CONSENT_VERSIONS.includes(version)) {
    throw new TypeError("Preferencia de comunicación no válida");
  }
  return {
    comunicacionesEstado: accepted ? "autorizado" : "no_autorizado",
    comunicacionesFecha: now,
    comunicacionesVersion: version,
    comunicacionesOrigen: source
  };
}

export function readCommunicationPreference(user = {}) {
  const estado = user.comunicacionesEstado;
  const fecha = user.comunicacionesFecha;
  if (!["autorizado", "no_autorizado"].includes(estado) ||
      !fecha || !Number.isFinite(new Date(fecha).getTime()) ||
      !COMMUNICATION_CONSENT_VERSIONS.includes(user.comunicacionesVersion) ||
      (estado === "autorizado" && (user.comunicacionesVersion !== COMMUNICATION_CONSENT_VERSION || user.comunicacionesOrigen === "baja_email")) ||
      !["registro", "perfil", "aviso_login", "baja_email"].includes(user.comunicacionesOrigen)) {
    return { comunicacionesEstado: "sin_confirmar", comunicacionesFecha: null, comunicacionesVersion: null, comunicacionesOrigen: null };
  }
  return { comunicacionesEstado: estado, comunicacionesFecha: fecha,
    comunicacionesVersion: user.comunicacionesVersion, comunicacionesOrigen: user.comunicacionesOrigen };
}
