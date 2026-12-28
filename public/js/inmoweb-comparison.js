(() => {
  const labels = { precio: "Precio", titulo: "Título", descripcion: "Descripción", habitaciones: "Dormitorios",
    banos: "Baños", superficie: "Superficie construida", localidad: "Localidad", provincia: "Provincia",
    tipoOperacion: "Operación", tipoInmueble: "Tipo", garaje: "Garaje", piscina: "Piscina", terraza: "Terraza",
    periodicidadPrecio: "Periodicidad del precio", imagenes: "Fotos" };
  const euro = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 2,
    minimumFractionDigits: 0 });
  function format(cell, field) {
    if (cell.kind === "absent") return "Sin campo";
    if (cell.kind === "null") return cell.derived ? "Sin valor (derivado)" : "Sin valor";
    if (cell.kind === "unknown") return cell.derived ? "Desconocido (derivado)" : "Desconocido";
    if (cell.kind === "text") return "Con descripción";
    const v = cell.value;
    const text = typeof v === "boolean" ? (v ? "Sí" : "No") : field === "precio" ? euro.format(v)
      : field === "superficie" ? v + " m²" : String(v).replaceAll("_", " ");
    return cell.kind === "derived" ? text + " (derivado)" : text;
  }
  function append(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  window.renderInmowebNewReview = (output, run, externalId, reload, markDuplicate) => {
    const box = document.createElement("div");
    box.className = "crm-new-review-actions";
    output.append(box);
    const detail = document.createElement("div");
    detail.className = "crm-new-review-detail";
    detail.setAttribute("aria-live", "polite");
    const unavailable = () => {
      detail.replaceChildren();
      append(detail, "p", "Revisión no disponible. Vuelve a simular.");
    };
    const expires = run.newReviewExpiresAt ? Date.parse(run.newReviewExpiresAt)
      : Math.min(Date.parse(run.snapshotExpiresAt), Date.parse(run.expiresAt));
    const buttons = [];
    for (const [caption, candidates] of [["Ver ficha", false], ["Revisar posibles duplicados", true]]) {
      const button = append(box, "button", caption);
      button.type = "button";
      buttons.push(button);
      button.onclick = async () => {
        detail.replaceChildren();
        buttons.forEach(b => { b.disabled = true; });
        try {
          if (!(Date.now() < expires) || typeof reload !== "function") return unavailable();
          const current = await reload({ externalId, review: candidates ? "duplicates" : "ficha" });
          const fresh = current?.newReviews?.find(row => row.externalId === externalId);
          const currentExpiry = current?.newReviewExpiresAt ? Date.parse(current.newReviewExpiresAt)
            : Math.min(Date.parse(current?.snapshotExpiresAt), Date.parse(current?.expiresAt));
          if (current?.runId !== run.runId || !fresh || !(Date.now() < Math.min(expires, currentExpiry))) return unavailable();
          if (!candidates) {
            const names = { ...labels, externalId: "ExternalId", referencia: "Referencia",
              superficieParcela: "Parcela", fotos: "Número de fotos" };
            for (const [field, value] of Object.entries(fresh.fields)) {
              if (!Object.hasOwn(names, field)) continue;
              append(detail, "p", names[field] + ": " + format({ kind: "value", value }, field));
            }
          } else {
            append(detail, "h5", "Posibles coincidencias");
            append(detail, "p", "Ayuda para revisión humana. El score no es una probabilidad ni una autorización para importar.");
            if (fresh.incomplete) append(detail, "p", "Revisión parcial: algunas propiedades no se pudieron comparar.");
            if (!fresh.candidates.length && !fresh.incomplete) append(detail, "p", "No se han encontrado coincidencias fuertes en la cartera actual.");
            for (const candidate of fresh.candidates) {
              append(detail, "strong", [candidate.reference, candidate.title].filter(Boolean).join(" · "));
              append(detail, "p", "Score interno: " + candidate.score);
              append(detail, "p", "Coincidencias: " + candidate.evidence.join("; "));
              append(detail, "p", "Contradicciones: " + (candidate.contradictions.join("; ") || "Ninguna detectada en los datos comparables."));
              if (typeof markDuplicate === "function" && candidate.candidateId) {
                const mark = append(detail, "button", "Marcar como duplicado revisado");
                mark.type = "button";
                mark.onclick = async () => {
                  mark.disabled = true;
                  try {
                    await markDuplicate(candidate);
                    detail.replaceChildren();
                    append(detail, "p", "Duplicado revisado guardado. Vuelve a simular para separarlo de los anuncios nuevos.");
                  } catch {
                    mark.disabled = false;
                    append(detail, "p", "No se pudo guardar la revisión. Vuelve a simular y comprueba el candidato.");
                  }
                };
              }
            }
          }
        } catch { unavailable(); }
        finally { buttons.forEach(b => { b.disabled = false; }); }
      };
    }
    output.append(detail);
    if (Date.now() < expires) setTimeout(unavailable, Math.max(0, expires - Date.now() + 1));
  };
  window.renderInmowebComparisons = (output, run, reload, applyChange, refreshSimulation) => {
    const section = document.createElement("section");
    section.className = "crm-results-section";
    output.append(section);
    append(section, "h4", "Actualizados · para revisar");
    const rows = document.createElement("div");
    section.append(rows);
    const reviewExpiry = data => data.comparisonReviewExpiresAt ? Date.parse(data.comparisonReviewExpiresAt)
      : Math.min(Date.parse(data.snapshotExpiresAt), Date.parse(data.expiresAt));
    const reviewValid = (data, time = Date.now()) => data.comparisonReviewExpiresAt
      ? time < reviewExpiry(data) : time <= reviewExpiry(data);
    const writeExpiry = data => Math.min(Date.parse(data.snapshotExpiresAt), Date.parse(data.expiresAt));
    const writeValid = data => data.snapshotState !== "unavailable" && Date.now() <= Date.parse(data.snapshotExpiresAt) &&
      Date.now() < Date.parse(data.expiresAt);
    const refresh = parent => {
      if (typeof refreshSimulation !== "function") return;
      const button = append(parent, "button", "Actualizar simulación");
      button.type = "button";
      button.onclick = async () => {
        button.disabled = true;
        try { await refreshSimulation(); }
        finally { button.disabled = false; }
      };
    };
    const unavailable = () => {
      rows.replaceChildren();
      append(rows, "p", "La revisión ha caducado o ya no está disponible. Actualiza la simulación para consultar las diferencias.");
      refresh(rows);
    };
    const expires = reviewExpiry(run);
    if (!Array.isArray(run.comparisons) || !reviewValid(run)) unavailable();
    else {
      if (run.comparisonReviewExpiresAt) {
        const notice = append(rows, "p", "Puedes consultar las diferencias durante 30 minutos desde la captura. Para aplicar cambios o importar, los datos deben tener como máximo 5 minutos.");
        if (!writeValid(run)) notice.textContent = "Revisión disponible solo para consulta. Actualiza la simulación antes de aplicar cambios o importar.";
        refresh(rows);
        if (writeValid(run)) setTimeout(() => {
          notice.textContent = "Revisión disponible solo para consulta. Actualiza la simulación antes de aplicar cambios o importar.";
        }, Math.max(0, writeExpiry(run) - Date.now() + 1));
      }
      if (!run.comparisons.length) append(rows, "p", "Sin diferencias verificables en esta revisión.");
      for (const row of run.comparisons) {
        const card = document.createElement("article");
        card.className = "crm-review-card";
        rows.append(card);
        if (row.unavailable) { append(card, "p", row.externalId + " · Revisión no disponible para este anuncio"); continue; }
        if (row.stale) { append(card, "p", row.externalId + " · Revisión desactualizada"); continue; }
        append(card, "strong", [row.reference || row.externalId, row.title].filter(Boolean).join(" · "));
        const onlyImages = Array.isArray(row.changes) && row.changes.length > 0 &&
          row.changes.every(change => change.field === "imagenes");
        append(card, "p", onlyImages ? "Cambio en imágenes" :
          row.uncertain ? "Cambios detectados · origen sin determinar" : "Cambios detectados");
        const button = append(card, "button", "Ver diferencias");
        button.type = "button";
        const detail = document.createElement("div");
        card.append(detail);
        button.onclick = async () => {
          detail.replaceChildren();
          button.disabled = true;
          try {
            if (!reviewValid(run)) return unavailable();
            const current = await reload();
            const fresh = current.comparisons?.find(r => r.externalId === row.externalId);
            if (current.runId !== run.runId || !Array.isArray(current.comparisons) ||
                !reviewValid(run) || !reviewValid(current)) return unavailable();
            if (!fresh || fresh.stale || fresh.unavailable) {
              card.replaceChildren();
              append(card, "p", row.externalId + " · Revisión desactualizada");
              refresh(card);
              return;
            }
            const allowed = new Set(["precio", "titulo", "descripcion", "habitaciones", "banos", "superficie", "tipoOperacion", "garaje", "piscina", "terraza"]);
            for (const { field, local, crm } of fresh.changes) {
              let value = "HomeClick24: " + format(local, field) + " · CRM: " + format(crm, field);
              if (field === "descripcion" && local.kind === "text" && crm.kind === "text") {
                value = "HomeClick24: " + (local.value || "(vacía)") + " · CRM: " + (crm.value || "(vacía)") +
                  ((local.redacted || crm.redacted) ? " · Parte del contenido no puede mostrarse íntegramente" : "");
              }
              if (field === "imagenes") {
                value = format(local, field) + " publicadas · " + format(crm, field) + " recibidas del CRM";
                const info = fresh.imageChange;
                if (info?.available) {
                  const parts = [];
                  if (info.added) parts.push(info.added + " añadida" + (info.added === 1 ? "" : "s"));
                  if (info.removed) parts.push(info.removed + " retirada" + (info.removed === 1 ? "" : "s"));
                  if (info.reordered) parts.push("orden modificado");
                  value += " · " + (parts.length ? parts.join(" · ") : "sin cambios identificables en la lista original");
                } else {
                  value += " · Sin referencia histórica para identificar qué foto cambió";
                }
              }
              if (["localidad", "provincia", "tipoInmueble"].includes(field)) {
                value += " · Cambio delicado: revisar manualmente";
              }
              append(detail, "p", labels[field] + ": " + value);
              const descriptionReviewable = field !== "descripcion" || !(local.redacted || crm.redacted);
              if (allowed.has(field) && descriptionReviewable && typeof applyChange === "function" &&
                  writeValid(run) && writeValid(current) &&
                  Number.isSafeInteger(fresh.expectedContentRevision ?? row.expectedContentRevision)) {
                const apply = append(detail, "button", "Aplicar " + labels[field]);
                apply.type = "button";
                const expireApply = () => { apply.disabled = true; apply.textContent = "Actualiza la simulación para aplicar " + labels[field]; };
                setTimeout(expireApply, Math.max(0, Math.min(writeExpiry(run), writeExpiry(current)) - Date.now() + 1));
                apply.onclick = async () => {
                  if (!writeValid(run) || !writeValid(current)) return expireApply();
                  apply.disabled = true;
                  try {
                    const revision = fresh.expectedContentRevision ?? row.expectedContentRevision;
                    await applyChange({ externalId: row.externalId, field, expectedContentRevision: revision });
                    detail.replaceChildren();
                    append(detail, "p", "Cambio aplicado. Vuelve a simular antes de aplicar otro cambio.");
                  } catch {
                    if (writeValid(run) && writeValid(current)) apply.disabled = false;
                    else expireApply();
                    append(detail, "p", "No se pudo aplicar el cambio. Vuelve a simular y revisa de nuevo.");
                  }
                };
              }
            }
          } catch { unavailable(); }
          finally { button.disabled = false; }
        };
      }
      if (run.comparisons.length || run.comparisonReviewExpiresAt) setTimeout(unavailable, Math.max(0, expires - Date.now() + 1));
    }
    append(section, "h4", "Desaparecidos");
    append(section, "p", "No evaluable: InmoWeb no garantiza el envío del catálogo completo. HomeClick24 no ocultará ningún anuncio por no aparecer en una consulta.");
    append(section, "h4", "Reaparecidos");
    const reappeared = Array.isArray(run.results) ? run.results.filter(row => row.type === "REAPPEARED") : [];
    if (!reappeared.length) {
      append(section, "p", "Sin señales de reaparecidos en esta revisión.");
    } else {
      append(section, "p", "Señales detectadas solo para revisión. HomeClick24 no restaurará anuncios automáticamente.");
      for (const row of reappeared) {
        const fields = Array.isArray(row.changedFields) && row.changedFields.length
          ? " · Cambios: " + row.changedFields.map(field => labels[field] || field).join(", ")
          : "";
        append(section, "p", row.externalId + fields + " · No accionable automáticamente");
      }
    }
  };
})();
