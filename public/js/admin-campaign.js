(() => {
  const get = id => document.getElementById("communication" + id);
  const loadButton=get("LoadRecipients"), sendButton=get("SendCampaign"), selectAll=get("SelectAll");
  if(!loadButton||!sendButton||!selectAll)return;
  let recipients=[], selected=new Set(), maxBatch=10, busy=false, loaded=false;
  const labels={accepted:"Aceptado por el proveedor",reserved:"Pendiente de comprobación",uncertain:"Resultado no confirmado",skipped:"Omitido por cambio de autorización"};
  const status=(message,error=false)=>{get("CampaignStatus").textContent=message;get("CampaignStatus").dataset.error=String(error);};
  async function request(path,body) {
    const headers={Authorization:"Bearer "+localStorage.getItem("adminToken")};
    const options={cache:"no-store",method:body?"POST":"GET",headers};
    if(body){headers["Content-Type"]="application/json";options.body=JSON.stringify(body);}
    const res=await fetch("/admin/comunicaciones/ano-nuevo-2027/"+path,options);
    const data=await res.json();
    if(!res.ok)throw new Error(data.error||"No se pudo completar la solicitud.");
    return data;
  }
  function controls() {
    get("SelectedCount").textContent=selected.size+" seleccionados";
    sendButton.disabled=busy||!loaded||!selected.size;
    loadButton.disabled=busy;
    selectAll.disabled=busy||!loaded||!recipients.length;
    selectAll.checked=recipients.length>0&&selected.size===Math.min(recipients.length,maxBatch);
    selectAll.indeterminate=selected.size>0&&!selectAll.checked;
    get("RecipientList").querySelectorAll('input[type="checkbox"]').forEach(input=>{
      input.checked=selected.has(input.value);
      input.disabled=busy||(!input.checked&&selected.size>=maxBatch);
    });
  }
  function render(data) {
    maxBatch=data.maxBatch;
    recipients=data.recipients;
    selected.clear();
    const counts=data.counts;
    get("CampaignBadge").textContent=data.history.some(item=>["reserved","uncertain"].includes(item.status))?"Revisar resultados":counts.accepted?"Con envíos":"Borrador";
    get("CountYes").textContent=counts.autorizado;
    get("CountPending").textContent=counts.sin_confirmar;
    get("CountNo").textContent=counts.no_autorizado;
    get("CountEligible").textContent=counts.elegibles;
    const list=get("RecipientList");list.replaceChildren();
    if(!recipients.length) {
      if(!counts.autorizado) list.textContent="Todavía no hay usuarios que hayan autorizado las comunicaciones comerciales.";
      else list.textContent="No quedan destinatarios autorizados disponibles para esta campaña. Los envíos registrados no se repiten; consulta el historial para ver sus resultados.";
    }
    for(const user of recipients) {
      const row=document.createElement("label");row.className="communication-recipient-row";
      const input=document.createElement("input");input.type="checkbox";input.value=user.id;
      const label=document.createElement("span");const name=document.createElement("strong");name.textContent=user.nombre||"Usuario";
      const email=document.createElement("span");email.textContent=user.email;label.append(name,email);row.append(input,label);list.append(row);
      input.addEventListener("change",()=>{if(input.checked&&selected.size<maxBatch)selected.add(user.id);else selected.delete(user.id);controls();});
    }
    const history=get("History");history.replaceChildren();
    if(!data.history.length)history.textContent="Todavía no se ha realizado ningún envío definitivo.";
    for(const item of data.history) {
      const row=document.createElement("div");row.className="communication-history-row";
      const person=document.createElement("div"),name=document.createElement("strong"),email=document.createElement("span");
      name.textContent=item.nombre||"Usuario";email.textContent=item.email||"";person.append(name,email);
      const state=document.createElement("span");state.dataset.state=item.status;state.textContent=labels[item.status]||"Sin confirmar";
      const date=document.createElement("span");date.textContent=item.completedAt||item.createdAt?new Date(item.completedAt||item.createdAt).toLocaleString("es-ES"):"—";
      row.append(person,state,date);history.append(row);
    }
    loaded=true;controls();
  }
  async function refresh(preserveStatus=false) {
    if(busy)return;busy=true;loaded=false;selected.clear();controls();
    if(!preserveStatus)status("Consultando destinatarios…");
    try{render(await request("destinatarios"));if(!preserveStatus)status(recipients.length ? "Hay usuarios autorizados pendientes de recibir esta comunicación." : "Destinatarios e historial actualizados.");}
    catch(error){status(error.message,true);}
    finally{busy=false;controls();}
  }
  loadButton.addEventListener("click",()=>refresh());
  selectAll.addEventListener("change",()=>{selected.clear();if(selectAll.checked)for(const user of recipients.slice(0,maxBatch))selected.add(user.id);controls();});
  sendButton.addEventListener("click",async()=>{
    if(busy||!loaded||!selected.size)return;
    const ids=[...selected];
    const names=recipients.filter(user=>selected.has(user.id)).map(user=>user.email).join("\n");
    if(!window.confirm("ENVÍO REAL — Felicitación de Año Nuevo 2027\n\n"+ids.length+" destinatarios:\n"+names+"\n\n¿Confirmas que quieres enviarla ahora?"))return;
    busy=true;controls();status("Enviando la campaña. No cierres esta página…");
    try {
      const data=await request("enviar",{confirm:true,ids});
      const accepted=data.results.filter(x=>x.status==="accepted").length;
      const uncertain=data.results.filter(x=>x.status==="uncertain").length;
      const skipped=data.results.length-accepted-uncertain;
      status("Resultado del lote: "+accepted+" aceptados por el proveedor · "+uncertain+" sin confirmar · "+skipped+" omitidos.",uncertain>0);
    } catch(error) {status(error.message,true);}
    finally {busy=false;await refresh(true);}
  });
  document.querySelector('a[href="#comunicaciones-admin"]')?.addEventListener("click",()=>refresh());
})();
