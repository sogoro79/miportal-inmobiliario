(() => {
  const get = id => document.getElementById("communication" + id);
  const previewButton = get("Preview");
  const testButton = get("Test");
  if (!previewButton || !testButton) return;
  let recipient = "";
  let requestId = "";
  let busy = false;
  function status(message, error = false) {
    get("Status").textContent = message;
    get("Status").dataset.error = String(error);
  }
  async function request(path, body) {
    const headers = { Authorization: "Bearer " + localStorage.getItem("adminToken") };
    const options = { method: body ? "POST" : "GET", headers, cache: "no-store" };
    if (body) { headers["Content-Type"] = "application/json"; options.body = JSON.stringify(body); }
    const response = await fetch("/admin/comunicaciones/" + path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403
      ? "La sesión no está autorizada. Vuelve a iniciar sesión." : data.error || "No se pudo completar la solicitud.");
    return data;
  }
  previewButton.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    previewButton.disabled = testButton.disabled = true;
    recipient = "";
    get("PreviewWrap").hidden = true;
    status("Cargando vista previa…");
    try {
      const result = await request("ano-nuevo-2027");
      recipient = result.recipient;
      get("Recipient").textContent = "Correo de prueba: " + recipient;
      get("Subject").textContent = result.subject;
      get("Frame").srcdoc = result.html;
      get("PreviewWrap").hidden = false;
      status("Vista previa lista. Comprueba el diseño antes de enviar.");
    } catch (error) {
      get("Recipient").textContent = "La prueba solo se enviará al correo de tu cuenta administradora.";
      status(error.message, true);
    } finally {
      busy = false;
      previewButton.disabled = false;
      testButton.disabled = !recipient;
    }
  });
  testButton.addEventListener("click", async () => {
    if (busy || !recipient) return;
    if (!window.confirm("¿Enviar una prueba únicamente a " + recipient + "?")) return;
    busy = true;
    previewButton.disabled = testButton.disabled = true;
    status("Enviando correo de prueba…");
    try {
      requestId ||= crypto.randomUUID();
      await request("ano-nuevo-2027/prueba", { confirm: true, requestId });
      requestId = "";
      status("Resend ha aceptado el correo de prueba. Revisa tu bandeja de entrada y spam.");
    } catch (error) {
      status(error.message + " Si reintentas, se conservará la misma clave para evitar duplicados.", true);
    } finally {
      busy = false;
      previewButton.disabled = false;
      testButton.disabled = false;
    }
  });
})();
