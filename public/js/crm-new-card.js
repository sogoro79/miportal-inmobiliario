// Shared by administrator and profile; no transport, selection or write logic here.
(() => {
  const euro = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const number = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
  function add(parent, tag, className, value) {
    const el = document.createElement(tag);
    el.className = className;
    if (value !== undefined) el.textContent = value;
    parent.append(el);
    return el;
  }
  const supplied = v => typeof v === "string" && v.trim();
  const numeric = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const readable = v => supplied(v) ? v.replaceAll("_", " ") : "";
  window.renderCrmNewCard = (card, row, checkbox, status, run) => {
    card.className = "crm-new-card";
    card.textContent = "";
    const fields = row.preview || {};
    const header = add(card, "div", "crm-new-card-header");
    const content = add(header, "div", "crm-new-card-heading");
    if (supplied(fields.referencia)) add(content, "p", "crm-new-card-reference", "Ref. " + fields.referencia);
    const title = supplied(fields.titulo) ? fields.titulo : supplied(fields.referencia) ? "Inmueble " + fields.referencia : "Inmueble " + row.externalId;
    add(content, "h5", "crm-new-card-title", title);
    const location = [...new Set([fields.localidad, fields.provincia].filter(supplied))].join(", ");
    const operation = [readable(fields.tipoOperacion), readable(fields.tipoInmueble), location].filter(Boolean).join(" · ");
    if (operation) add(content, "p", "crm-new-card-location", operation);
    if (checkbox) {
      const selection = add(header, "label", "crm-new-card-selection");
      checkbox.setAttribute("aria-label", "Seleccionar nuevo anuncio " + (fields.referencia || row.externalId));
      selection.append(checkbox);
      add(selection, "span", "", "Seleccionar");
    }
    const facts = add(card, "div", "crm-new-card-facts");
    if (numeric(fields.precio)) add(facts, "strong", "crm-new-card-price", euro.format(fields.precio));
    const details = [];
    for (const [key, caption, unit] of [
      ["habitaciones", "Dormitorios", ""], ["banos", "Baños", ""], ["superficie", "Superficie", " m²"],
      ["superficieParcela", "Parcela", " m²"], ["fotos", "Fotos del CRM", ""]
    ]) if (numeric(fields[key])) details.push([caption, number.format(fields[key]) + unit]);
    if (details.length) {
      const metrics = add(facts, "dl", "crm-new-card-metrics");
      for (const [caption, value] of details) {
        const metric = add(metrics, "div", "crm-new-card-metric");
        add(metric, "dt", "", caption);
        add(metric, "dd", "", value);
      }
    }
    const extras = [["garaje", "Garaje"], ["piscina", "Piscina"], ["terraza", "Terraza"]]
      .filter(([key]) => fields[key] === true).map(([,label]) => label);
    if (extras.length) add(facts, "p", "crm-new-card-extras", extras.join(" · "));
    if (!row.preview) add(facts, "p", "crm-new-card-location", "Resumen no disponible para esta revisión.");
    const notice = add(card, "p", checkbox ? "crm-new-card-status ready" : "crm-new-card-status", status);
    if (checkbox && run && typeof setTimeout === "function") {
      const until = Math.min(Date.parse(run.expiresAt), run.snapshotExpiresAt ? Date.parse(run.snapshotExpiresAt) : Infinity);
      if (Number.isFinite(until)) setTimeout(() => {
        notice.className = "crm-new-card-status";
        notice.textContent = "Actualiza la simulación para importar.";
      }, Math.max(0, until - Date.now() + 1));
    }
  };
})();
