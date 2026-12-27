import { escapeEmailHtml, renderEmailTemplate } from "./email.js";

export const NEW_YEAR_2027_SUBJECT = "¡Feliz Año Nuevo 2027 de parte de HomeClick24!";
export const NEW_YEAR_2027_IMAGE = "https://www.homeclick24.com/img/promociones/ano-nuevo-2027-brindis.gif";

export function buildNewYear2027Greeting(nombre = "", unsubscribeUrl = "https://www.homeclick24.com/perfil#preferencias-comunicacion") {
  const firstName = String(nombre ?? "").trim().split(/\s+/)[0];
  const greeting = firstName ? `Hola, ${escapeEmailHtml(firstName)}:` : "¡Hola!";
  const content = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px;">
      <tr><td bgcolor="#15352a" align="center" style="padding:24px 12px;border-radius:12px 12px 0 0;background-color:#15352a;">
        <p style="font-family:Georgia,serif;color:#f3d996;font-size:42px;font-weight:bold;line-height:48px;margin:0;">2027</p>
        <p style="font-family:Arial,sans-serif;color:#ffffff;font-size:20px;font-weight:bold;line-height:27px;margin:8px 0 0;">Un año lleno de puertas por abrir.</p>
      </td></tr>
      <tr><td><img src="${NEW_YEAR_2027_IMAGE}" alt="Brindis con copas, confeti dorado y llaves de un nuevo hogar" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;border-radius:0 0 12px 12px;"></td></tr>
    </table>
    <p style="margin:0 0 14px;font-weight:700;">${greeting}</p>
    <p style="margin:0 0 14px;">Cada nuevo año abre la puerta a nuevas oportunidades, nuevos proyectos y nuevos hogares.</p>
    <p style="margin:0 0 14px;">Gracias por formar parte de nuestra historia. Seguiremos trabajando con ilusión para ofrecerte nuevas oportunidades y ayudarte a encontrar el lugar donde comenzar tu próxima historia.</p>
    <p style="margin:0 0 14px;">Te deseamos un 2027 lleno de salud, felicidad, éxitos y nuevos comienzos.</p>
    <p style="margin:0 0 14px;"><strong>¡Feliz Año Nuevo!</strong></p>
    <p style="margin:0;">Con nuestros mejores deseos,<br><strong>El equipo de HomeClick24</strong></p>
  `;
  return {
    subject: NEW_YEAR_2027_SUBJECT,
    content,
    options: { title: "¡Feliz Año Nuevo!", automatic: false, unsubscribeUrl, cta: { label: "Visita HomeClick24", url: "https://www.homeclick24.com/" } }
  };
}

export function previewNewYear2027Greeting(nombre) {
  const { content, options } = buildNewYear2027Greeting(nombre);
  return renderEmailTemplate({ ...options, content });
}
