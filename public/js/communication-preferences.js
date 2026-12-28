(() => {
  const form = document.getElementById("comunicacionesPerfilForm");
  if (!form) return;
  const token = localStorage.getItem("token");
  if (!token) return;
  const button = document.getElementById("guardarComunicacionesPerfil");
  const status = document.getElementById("estadoComunicacionesPerfil");
  const radios = [...form.querySelectorAll('input[type="radio"]')];
  let saved = null;
  let version = null;
  let busy = true;
  let receivedNoticeUpdate = false;
  let preferenceUncertain = false;
  window.addEventListener("hc24:communication-preference-changed", event => {
    receivedNoticeUpdate = true;
    showPreference(event.detail);
    busy = false;
    refreshControls();
  });
  function refreshControls() {
    radios.forEach(radio => { radio.disabled = busy; });
    const checked = radios.find(radio => radio.checked);
    button.disabled = busy || !checked || checked.value === saved;
  }
  function savedStatus() {
    return saved === "si" ? "Estado: autorizado." :
      saved === "no" ? "Estado: no autorizado." : "Estado: sin confirmar. Puedes elegir si quieres recibir comunicaciones.";
  }
  function showPreference(data) {
    preferenceUncertain = false;
    version = data.textoVersion;
    saved = data.comunicacionesEstado === "autorizado" ? "si" :
      data.comunicacionesEstado === "no_autorizado" ? "no" : null;
    radios.forEach(radio => { radio.checked = radio.value === saved; });
    document.getElementById("comunicacionesPerfilTexto").textContent = data.texto;
    status.textContent = savedStatus() + (saved === null ? "" : " No hay cambios pendientes.");
  }
  async function request(method, value) {
    const options = { method, cache: "no-store", headers: { Authorization: "Bearer " + token } };
    if (method === "PATCH") {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify({ aceptaComunicaciones: value === "si", comunicacionesVersion: version });
    }
    const response = await fetch("/usuarios/me/comunicaciones", options);
    if (!response.ok) throw new Error("Error de comunicación");
    return response.json();
  }
  form.addEventListener("change", () => {
    refreshControls();
    if (busy || preferenceUncertain) return;
    const checked = radios.find(radio => radio.checked);
    status.textContent = savedStatus() + (checked && checked.value !== saved ?
      " Tienes cambios sin guardar." : saved === null ? "" : " No hay cambios pendientes.");
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const checked = radios.find(radio => radio.checked);
    if (busy || !checked || checked.value === saved) return;
    busy = true;
    refreshControls();
    status.textContent = "Guardando…";
    try {
      showPreference(await request("PATCH", checked.value));
      status.textContent = savedStatus() + " Preferencia guardada. No hay cambios pendientes.";
    } catch {
      preferenceUncertain = true;
      status.textContent = "No se pudo confirmar el cambio. Recarga la página para consultar el estado antes de intentarlo de nuevo.";
      return;
    } finally {
      busy = false;
      refreshControls();
    }
  });
  request("GET").then(data => {
    if (receivedNoticeUpdate) return;
    showPreference(data);
    busy = false;
    refreshControls();
  }).catch(() => {
    if (receivedNoticeUpdate) return;
    status.textContent = "No se pudo cargar tu preferencia. Recarga la página para intentarlo de nuevo.";
  });
})();
