import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = path => fs.readFileSync(new URL("../" + path, import.meta.url), "utf8");
const profileScript = read("public/js/communication-preferences.js");
const campaignScript = read("public/js/admin-campaign.js");
const tick = () => new Promise(resolve => setImmediate(resolve));

function profile(initial) {
  const handlers = {}, events = {}, calls = [];
  const radios = ["si","no"].map(value => ({value, checked:false, disabled:true}));
  const form = {querySelectorAll:()=>radios, addEventListener:(type,fn)=>handlers[type]=fn};
  const button = {disabled:true}, status = {}, copy = {};
  const elements = {comunicacionesPerfilForm:form, guardarComunicacionesPerfil:button,
    estadoComunicacionesPerfil:status, comunicacionesPerfilTexto:copy};
  const data = state => ({comunicacionesEstado:state,textoVersion:"v2",texto:"Preferencia"});
  let fail = false;
  vm.runInNewContext(profileScript,{document:{getElementById:id=>elements[id]},
    localStorage:{getItem:()=>"token"},window:{addEventListener:(type,fn)=>events[type]=fn},
    fetch:async(_url,options)=>{
      calls.push(options);
      if(options.method==="PATCH" && fail) throw Error("offline");
      const state=options.method==="GET"?initial:JSON.parse(options.body).aceptaComunicaciones?"autorizado":"no_autorizado";
      return {ok:true,json:async()=>data(state)};
    }});
  return {button,status,radios,calls,choose(value){radios.forEach(r=>r.checked=r.value===value);handlers.change();},
    submit:()=>handlers.submit({preventDefault(){}}), notice:state=>events["hc24:communication-preference-changed"]({detail:data(state)}),
    fail:()=>{fail=true;}};
}

test("profile save is visibly disabled and activates only for changed preferences", async()=>{
  const html=read("public/perfil.html");
  assert.match(html,/#guardarComunicacionesPerfil:disabled\s*\{[^}]*background:[^}]*cursor: not-allowed/);
  const p=profile("autorizado"); await tick();
  assert.equal(p.button.disabled,true);
  assert.match(p.status.textContent,/No hay cambios pendientes/);
  await p.submit(); assert.equal(p.calls.length,1);
  p.choose("no"); assert.equal(p.button.disabled,false);
  assert.match(p.status.textContent,/cambios sin guardar/);
  p.choose("si"); assert.equal(p.button.disabled,true);
  assert.match(p.status.textContent,/No hay cambios pendientes/);
  p.choose("no"); await p.submit();
  assert.equal(p.button.disabled,true);
  assert.match(p.status.textContent,/no autorizado.*Preferencia guardada/);
  assert.deepEqual(JSON.parse(p.calls[1].body),{aceptaComunicaciones:false,comunicacionesVersion:"v2"});
});

test("unknown preference and login notice keep the same explicit consent behavior",async()=>{
  const p=profile("sin_confirmar"); await tick();
  assert.equal(p.button.disabled,true);
  assert.equal(p.radios.some(r=>r.checked),false);
  p.choose("si"); assert.equal(p.button.disabled,false);
  p.notice("autorizado"); assert.equal(p.button.disabled,true);
  assert.match(p.status.textContent,/No hay cambios pendientes/);
  assert.equal(p.calls.length,1);
});

test("failed preference save does not claim that a change was saved",async()=>{
  const p=profile("autorizado"); await tick();
  p.choose("no"); p.fail(); await p.submit();
  assert.match(p.status.textContent,/No se pudo confirmar/);
  p.choose("si"); assert.match(p.status.textContent,/No se pudo confirmar/);
});

function campaign(initial) {
  const elements=new Map(), calls=[];
  function element(){
    return {dataset:{},children:[],textContent:"",addEventListener(type,fn){this[type]=fn;},
      replaceChildren(){this.children=[];this.textContent="";}, append(...nodes){this.children.push(...nodes);},
      querySelectorAll(){return this.children.flatMap(row=>row.children.filter(child=>child.type==="checkbox"));}};
  }
  const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  vm.runInNewContext(campaignScript,{document:{getElementById:get,createElement:element,querySelector:()=>null},
    localStorage:{getItem:()=>"token"},window:{confirm:()=>false},
    fetch:async(path,options)=>{calls.push({path,options});return {ok:true,json:async()=>initial};}});
  return {get:id=>get("communication"+id),calls};
}
test("campaign differentiates no consent, no available recipients, and available recipients without sending",async()=>{
  for(const [count,recipients,history,expected] of [
    [0,[],[],"Todavía no hay usuarios"],
    [1,[],[{nombre:"Test",email:"test@example.test",status:"accepted"}],"No quedan destinatarios"],
    [1,[],[{nombre:"Test",email:"test@example.test",status:"uncertain"}],"No quedan destinatarios"],
    [1,[{id:"1",nombre:"Test",email:"test@example.test"}],[],"Hay usuarios autorizados"]
  ]) {
    const p=campaign({counts:{autorizado:count,sin_confirmar:7,no_autorizado:0,elegibles:recipients.length,accepted:history.filter(x=>x.status==="accepted").length},history,recipients,maxBatch:10});
    await p.get("LoadRecipients").click();
    assert.match(recipients.length?p.get("CampaignStatus").textContent:p.get("RecipientList").textContent,new RegExp(expected));
    assert.equal(p.get("SendCampaign").disabled,true);
    assert.equal(p.get("SelectAll").disabled,!recipients.length);
    assert.deepEqual(p.calls.map(c=>c.options.method),["GET"]);
    if(history.some(x=>x.status==="uncertain"))assert.equal(p.get("CampaignBadge").textContent,"Revisar resultados");
    if(recipients.length){p.get("SelectAll").checked=true;p.get("SelectAll").change();assert.equal(p.get("SendCampaign").disabled,false);await p.get("SendCampaign").click();assert.equal(p.calls.length,1);}
  }
});
