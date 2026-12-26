(async () => {
  const key = "hc24:comunicaciones:login";
  let token, userId;
  try {
    token = localStorage.getItem("token");
    userId = String(JSON.parse(localStorage.getItem("usuario") || "null")?._id || "");
    if (!token || !userId || sessionStorage.getItem(key) !== userId) return;
  } catch { return; }
  const currentSession = () => {
    try { return localStorage.getItem("token") === token && sessionStorage.getItem(key) === userId; }
    catch { return false; }
  };
  const consume = () => {
    try { if (sessionStorage.getItem(key) === userId) sessionStorage.removeItem(key); } catch {}
  };
  const request = async (method, body) => {
    const options = { method, cache: "no-store", headers: { Authorization: "Bearer " + token } };
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const response = await fetch("/usuarios/me/comunicaciones", options);
    if (!response.ok) throw new Error("Preferencia no disponible");
    return response.json();
  };
  let preference;
  try { preference = await request("GET"); } catch { return; }
  if (!currentSession()) return;
  if (preference.comunicacionesEstado !== "sin_confirmar") { consume(); return; }
  if (!preference.texto || !preference.textoVersion || document.getElementById("hc24-communication-notice")) return;
  // No superponer a otro diálogo: queda pendiente hasta otra página.
  if (document.querySelector("dialog[open]")) return;
  const dialog = document.createElement("dialog");
  if (typeof dialog.showModal !== "function") return;
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/css/communication-login-notice.css?v=1";
  // Esperar al estilo antes de abrir, para evitar un destello sin formato.
  await new Promise(resolve => {
    css.onload = resolve;
    css.onerror = resolve;
    document.head.appendChild(css);
  });
  if (!currentSession() || document.querySelector("dialog[open]")) return;
  dialog.id = "hc24-communication-notice";
  dialog.setAttribute("aria-labelledby", "hc24-notice-title");
  dialog.setAttribute("aria-describedby", "hc24-notice-text");
  dialog.innerHTML = `
    <div class="hc24-notice-inner">
      <button type="button" class="hc24-notice-close" aria-label="Cerrar y decidir más adelante">×</button>
      <div class="hc24-notice-brand"><img src="/HomeClick.png" alt="" width="34" height="34"><span>Home<span>Click24</span></span></div>
      <div class="hc24-notice-icon" aria-hidden="true">✉</div>
      <h2 id="hc24-notice-title">¡Sigamos en contacto!</h2>
      <p id="hc24-notice-text"></p>
      <p class="hc24-notice-explain">Tú decides. Es opcional y puedes cambiar tu preferencia en cualquier momento desde tu perfil. No afecta a los avisos necesarios de tu cuenta.</p>
      <div class="hc24-notice-actions">
        <button type="button" class="hc24-notice-yes">Sí, quiero recibir comunicaciones</button>
        <button type="button" class="hc24-notice-no">No, gracias</button>
        <button type="button" class="hc24-notice-later" autofocus>Decidir más adelante</button>
      </div>
      <p class="hc24-notice-status" role="status" aria-live="polite"></p>
      <a class="hc24-notice-privacy" href="/legal.html">Política de privacidad</a>
    </div>`;
  dialog.querySelector("#hc24-notice-text").textContent = preference.texto;
  document.body.appendChild(dialog);
  const close = dialog.querySelector(".hc24-notice-close");
  const later = dialog.querySelector(".hc24-notice-later");
  const yes = dialog.querySelector(".hc24-notice-yes");
  const no = dialog.querySelector(".hc24-notice-no");
  const status = dialog.querySelector(".hc24-notice-status");
  let saving = false;
  const dismiss = () => { if (dialog.open) dialog.close(); };
  close.addEventListener("click", dismiss);
  later.addEventListener("click", dismiss);
  dialog.addEventListener("close", () => { dialog.remove(); });
  async function save(accepted) {
    if (saving || localStorage.getItem("token") !== token) return;
    saving = true;
    yes.disabled = no.disabled = true;
    status.textContent = "Guardando preferencia…";
    try {
      const updated = await request("PATCH", {
        aceptaComunicaciones: accepted,
        comunicacionesVersion: preference.textoVersion,
        origen: "aviso_login"
      });
      if (updated.comunicacionesEstado !== (accepted ? "autorizado" : "no_autorizado")) throw new Error("No confirmada");
      if (localStorage.getItem("token") === token) {
        window.dispatchEvent(new CustomEvent("hc24:communication-preference-changed", { detail: updated }));
      }
      dismiss();
    } catch {
      status.textContent = "No se pudo confirmar el cambio. Puedes intentarlo de nuevo o decidir más adelante.";
    } finally {
      saving = false;
      yes.disabled = no.disabled = false;
    }
  }
  yes.addEventListener("click", () => save(true));
  no.addEventListener("click", () => save(false));
  try {
    dialog.showModal();
    consume();
  } catch { dialog.remove(); }
})();
