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
  const comparisonFields = { precio: "Precio", tipoOperacion: "Operación", tipoInmueble: "Tipo de inmueble",
    localidad: "Localidad", provincia: "Provincia", habitaciones: "Dormitorios", banos: "Baños",
    superficie: "Superficie construida", superficieParcela: "Parcela", piscina: "Piscina", terraza: "Terraza", garaje: "Garaje" };
  const comparisonStates = { same: "Coincide", different: "Diferente", unknown: "No comparable" };
  function comparisonValue(value, field) {
    if (value == null || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return "No informado";
    if (field === "superficieParcela") return value + " m²";
    return format({ kind: "value", value }, field);
  }
  // A single photo per side is fetched only on explicit request; no provider URLs in the DOM.
  window.fetchCrmReviewPhoto = async (path, token) => {
    if (!token) throw new Error("Sesión no disponible.");
    const response = await fetch(path, { headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error" });
    if (!response.ok) throw new Error("Foto no disponible.");
    const blob = await response.blob();
    if (!["image/jpeg", "image/png", "image/webp"].includes(blob.type) || blob.size > 8 * 1024 * 1024)
      throw new Error("Foto no disponible.");
    return blob;
  };
  function renderPhotoPair(card, candidate, reference, loadPhoto, valid) {
    if (typeof loadPhoto !== "function" || !candidate.photoCounts || !candidate.candidateId) return;
    const counts = candidate.photoCounts;
    if (!(counts.crm > 0 || counts.home > 0)) { append(card, "p", "No hay fotografías disponibles para comparar."); return; }
    const toggle = append(card, "button", "Comparar fotografías");
    toggle.type = "button";
    toggle.className = "crm-photo-toggle";
    toggle.setAttribute("aria-expanded", "false");
    const panel = document.createElement("div");
    panel.className = "crm-photo-panel";
    card.append(panel);
    let shown = false;
    toggle.onclick = () => {
      if (shown) {
        shown = false; panel.replaceChildren();
        toggle.textContent = "Comparar fotografías"; toggle.setAttribute("aria-expanded", "false"); return;
      }
      if (!valid()) { panel.replaceChildren(); append(panel, "p", "Revisión caducada. Actualiza la simulación."); return; }
      shown = true;
      toggle.textContent = "Cerrar fotografías"; toggle.setAttribute("aria-expanded", "true");
      panel.replaceChildren();
      append(panel, "p", "Compara las fotos manualmente. El orden puede ser diferente y no demuestra que sea el mismo inmueble.");
      const grid = document.createElement("div"); grid.className = "crm-photo-grid"; panel.append(grid);
      for (const [side, title] of [["crm", "Nuevo · CRM" + (reference ? " (" + reference + ")" : "")],
        ["home", "HomeClick24" + (candidate.reference ? " (" + candidate.reference + ")" : "")]]) {
        const col = document.createElement("section"); col.className = "crm-photo-column"; grid.append(col);
        append(col, "h6", title);
        const count = counts[side];
        if (!Number.isSafeInteger(count) || count < 1 || count > 500) { append(col, "p", "No hay fotos disponibles."); continue; }
        const frame = document.createElement("div"); frame.className = "crm-photo-frame"; col.append(frame);
        const controls = document.createElement("div"); controls.className = "crm-photo-controls"; col.append(controls);
        const prev = append(controls, "button", "Anterior"); prev.type = "button";
        const counter = append(controls, "span", ""); counter.setAttribute("aria-live", "polite");
        const next = append(controls, "button", "Siguiente"); next.type = "button";
        let index = 0, busy = false;
        async function showPhoto() {
          if (busy) return;
          if (!shown || col.isConnected === false || !valid()) return;
          busy = true; prev.disabled = next.disabled = true;
          counter.textContent = (index + 1) + " / " + count;
          frame.replaceChildren(); append(frame, "p", "Cargando foto…");
          try {
            const blob = await loadPhoto({ candidateId: candidate.candidateId, side, index: String(index) });
            if (!shown || col.isConnected === false || !valid()) return;
            const url = URL.createObjectURL(blob);
            const img = document.createElement("img");
            img.alt = "Foto " + (index + 1) + " · " + title;
            const release = () => URL.revokeObjectURL(url);
            img.onload = release;
            img.onerror = () => { release(); frame.replaceChildren(); append(frame, "p", "No se pudo mostrar esta foto."); };
            setTimeout(release, 15000);
            frame.replaceChildren(); frame.append(img); img.src = url;
          } catch {
            if (shown && col.isConnected !== false) {
              frame.replaceChildren(); append(frame, "p", "Foto no disponible. Puedes pasar a otra.");
              const retry = append(frame, "button", "Reintentar"); retry.type = "button"; retry.onclick = showPhoto;
            }
          } finally {
            busy = false; prev.disabled = index === 0; next.disabled = index >= count - 1;
          }
        }
        prev.onclick = () => { if (!busy && index > 0) { index--; return showPhoto(); } };
        next.onclick = () => { if (!busy && index < count - 1) { index++; return showPhoto(); } };
        showPhoto();
      }
    };
  }
  function duplicateCard(parent, candidate, reference) {
    const card = document.createElement("article");
    card.className = "crm-duplicate-card";
    parent.append(card);
    append(card, "h6", [candidate.reference, candidate.title].filter(Boolean).join(" · ") || "Anuncio existente");
    const rows = Array.isArray(candidate.comparison) ? candidate.comparison.filter(row =>
      row && Object.hasOwn(comparisonFields, row.field) && Object.hasOwn(comparisonStates, row.state)) : [];
    if (rows.length) {
      const table = document.createElement("table");
      table.className = "crm-duplicate-table";
      table.setAttribute("aria-label", "Comparación de datos del CRM y HomeClick24");
      const head = document.createElement("thead"), header = document.createElement("tr");
      for (const label of ["Característica", "Nuevo · CRM" + (reference ? " (" + reference + ")" : ""), "En HomeClick24", "Resultado"]) {
        const cell = append(header, "th", label);
        cell.setAttribute("scope", "col");
      }
      head.append(header); table.append(head);
      const body = document.createElement("tbody");
      for (const row of rows) {
        const tr = document.createElement("tr");
        const field = append(tr, "th", comparisonFields[row.field]);
        field.setAttribute("scope", "row");
        append(tr, "td", comparisonValue(row.crm, row.field));
        append(tr, "td", comparisonValue(row.home, row.field));
        const result = append(tr, "td", comparisonStates[row.state]);
        result.className = "crm-duplicate-state " + row.state;
        body.append(tr);
      }
      table.append(body); card.append(table);
    } else append(card, "p", "Comparación por campos no disponible. Consulta los indicios del detector.");
    const signals = document.createElement("details");
    signals.className = "crm-duplicate-signals";
    append(signals, "summary", "Indicios del detector · puntuación interna: " + candidate.score);
    append(signals, "p", "Coincidencias: " + (candidate.evidence?.join("; ") || "Ninguna detectada."));
    append(signals, "p", "Contradicciones: " + (candidate.contradictions?.join("; ") || "Ninguna detectada en los datos comparables."));
    card.append(signals);
    return card;
  }
  window.renderInmowebNewReview = (output, run, externalId, reload, markDuplicate, loadPhoto, markDifferent, undoDifferent) => {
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
            append(detail, "p", "Compara los datos de cada candidato. Las coincidencias no demuestran que sea el mismo inmueble; la puntuación del detector no es una probabilidad.");
            const markButtons = [];
            const extended = Date.parse(current.decisionReviewExpiresAt);
            const writeUntil = Number.isFinite(extended) ? Math.min(extended, expires, currentExpiry)
              : Math.min(Date.parse(current.snapshotExpiresAt), Date.parse(current.expiresAt), expires, currentExpiry);
            const writeValid = () => Date.now() < writeUntil && (Number.isFinite(extended) || current.snapshotState === "valid");
            if (Number.isFinite(extended)) append(detail, "p", "Puedes guardar o deshacer decisiones durante 30 minutos. Se comprobarán los datos antes de guardar; para importar, sigue vigente el límite de 5 minutos.");
            if (fresh.incomplete) append(detail, "p", "Revisión parcial: algunas propiedades no se pudieron comparar.");
            if (fresh.differentReviewedCount > 0) append(detail, "p", fresh.differentReviewedCount + " coincidencia(s) descartada(s) previamente como inmuebles diferentes. Se volverán a revisar si cambian los datos.");
            if (fresh.differentReviewed?.length) {
              const discarded = append(detail, "details", "");
              discarded.className = "crm-duplicate-signals";
              append(discarded, "summary", "Coincidencias descartadas (" + fresh.differentReviewed.length + ")");
              if (!writeValid()) append(discarded, "p", "Actualiza la simulación para deshacer una decisión.");
              for (const pair of fresh.differentReviewed) {
                const card = append(discarded, "div", "");
                card.className = "crm-duplicate-card";
                append(card, "h5", (fresh.fields?.referencia || externalId) + " frente a " + (pair.reference || pair.candidateId));
                append(card, "p", pair.title || "");
                append(card, "p", "Inmuebles diferentes · " + new Date(pair.reviewedAt).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid" }));
                if (typeof undoDifferent !== "function") continue;
                const undo = append(card, "button", "Deshacer decisión");
                undo.type = "button";
                undo.className = "crm-duplicate-mark";
                undo.disabled = !writeValid();
                if (!undo.disabled) setTimeout(() => { undo.disabled = true; }, Math.max(0, writeUntil - Date.now() + 1));
                markButtons.push(undo);
                undo.onclick = async () => {
                  if (undo.disabled || !writeValid()) return;
                  if (typeof confirm === "function" && !confirm("¿Quieres recuperar esta coincidencia para revisarla de nuevo? No se modificará ningún anuncio.")) return;
                  markButtons.forEach(b => { b.disabled = true; });
                  buttons.forEach(b => { b.disabled = true; });
                  try {
                    const result = await undoDifferent(pair);
                    if (result?.ok !== true) throw new Error("Unconfirmed");
                    detail.replaceChildren();
                    append(detail, "p", "Decisión deshecha. Vuelve a revisar posibles duplicados para consultar las coincidencias actuales.");
                  } catch {
                    detail.replaceChildren();
                    append(detail, "p", "No se pudo confirmar la recuperación. Actualiza la simulación o vuelve a consultar antes de repetir.");
                  } finally {
                    buttons.forEach(b => { b.disabled = false; });
                  }
                };
              }
            }
            if (!fresh.candidates.length && !fresh.incomplete) append(detail, "p", "No se han encontrado coincidencias fuertes en la cartera actual.");
            for (const candidate of fresh.candidates) {
              const card = duplicateCard(detail, candidate, fresh.fields?.referencia);
              renderPhotoPair(card, candidate, fresh.fields?.referencia, typeof loadPhoto === "function" ? args => loadPhoto({ externalId, ...args }) : undefined,
                () => Date.now() < Math.min(expires, currentExpiry));
              if (typeof markDifferent === "function" && candidate.evidenceHash && candidate.candidateId) {
                const different = append(card, "button", "Son inmuebles diferentes");
                different.type = "button";
                different.className = "crm-duplicate-mark";
                different.disabled = !writeValid();
                if (different.disabled) append(card, "p", "Actualiza la simulación para guardar una decisión.");
                else setTimeout(() => { different.disabled = true; }, Math.max(0, writeUntil - Date.now() + 1));
                markButtons.push(different);
                different.onclick = async () => {
                  if (different.disabled || !writeValid()) return;
                  if (typeof confirm === "function" && !confirm("¿Confirmas que estos dos anuncios corresponden a inmuebles diferentes? Solo se guardará esta pareja; no se importará ni modificará ningún anuncio.")) return;
                  markButtons.forEach(b => { b.disabled = true; });
                  buttons.forEach(b => { b.disabled = true; });
                  try {
                    const result = await markDifferent(candidate);
                    if (result?.ok !== true) throw new Error("Unconfirmed");
                    detail.replaceChildren();
                    append(detail, "p", "Decisión guardada. Son inmuebles diferentes. Puedes volver a revisar posibles duplicados para consultar los candidatos restantes.");
                  } catch {
                    detail.replaceChildren();
                    append(detail, "p", "No se pudo confirmar la decisión. Actualiza la simulación o vuelve a consultar antes de repetir.");
                  } finally {
                    buttons.forEach(b => { b.disabled = false; });
                  }
                };
              }
              if (typeof markDuplicate === "function" && candidate.candidateId && candidate.evidenceHash) {
                const mark = append(card, "button", "Marcar como duplicado revisado");
                mark.type = "button";
                mark.className = "crm-duplicate-mark";
                mark.disabled = !writeValid();
                if (!mark.disabled) setTimeout(() => { mark.disabled = true; }, Math.max(0, writeUntil - Date.now() + 1));
                markButtons.push(mark);
                mark.onclick = async () => {
                  if (mark.disabled) return;
                  if (!writeValid()) return unavailable();
                  if (typeof confirm === "function" && !confirm("¿Confirmas que el inmueble nuevo y este anuncio existente son el mismo? Se guardará la revisión como duplicado; no se modificará el anuncio publicado.")) return;
                  markButtons.forEach(b => { b.disabled = true; });
                  buttons.forEach(b => { b.disabled = true; });
                  try {
                    const result = await markDuplicate(candidate);
                    if (result?.ok !== true) throw new Error("Unconfirmed");
                    detail.replaceChildren();
                    append(detail, "p", "Duplicado revisado guardado. Vuelve a simular para separarlo de los anuncios nuevos.");
                  } catch {
                    detail.replaceChildren();
                    append(detail, "p", "No se pudo guardar la revisión. Vuelve a simular y comprueba el candidato.");
                  } finally {
                    buttons.forEach(b => { b.disabled = false; });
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
