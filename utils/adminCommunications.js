import { buildNewYear2027Greeting, previewNewYear2027Greeting } from "./newYear2027Greeting.js";
import { enviarCorreoContacto } from "./email.js";

function isAdminWithEmail(user) {
  return user?.role === "admin" && typeof user.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email);
}

export function previewGreetingForAdmin(user) {
  if (!isAdminWithEmail(user)) return null;
  const { subject } = buildNewYear2027Greeting(user.nombre);
  return { recipient: user.email, subject, html: previewNewYear2027Greeting(user.nombre) };
}

export async function sendGreetingTest({ user, body, send = enviarCorreoContacto }) {
  if (!isAdminWithEmail(user) || !user.id) return { status: 403, error: "No hay una cuenta administradora autorizada." };
  if (!body || Object.keys(body).length !== 2 || body.confirm !== true ||
      typeof body.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)) {
    return { status: 400, error: "Confirma el envío de prueba y vuelve a intentarlo." };
  }
  const { subject, content, options } = buildNewYear2027Greeting(user.nombre);
  const sent = await send(user.email, "[PRUEBA] " + subject, content, {
    ...options, idempotencyKey: "hc24-new-year-2027-test-" + user.id + "-" + body.requestId
  });
  return sent ? { status: 200, accepted: true } : { status: 502, error: "No se pudo confirmar el envío con Resend." };
}
