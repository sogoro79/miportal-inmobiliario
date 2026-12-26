import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const script = readFileSync(new URL("../public/js/communication-login-notice.js", import.meta.url), "utf8");
const key = "hc24:comunicaciones:login";
function setup(initial = "sin_confirmar") {
  const local = new Map([["token","token-a"],["usuario",JSON.stringify({_id:"user-a"})]]);
  const session = new Map([[key,"user-a"]]);
  const storage = map => ({getItem: k => map.get(k) ?? null, removeItem: k => map.delete(k)});
  let state = initial;
  const calls = [], events = [], dialogs = [];
  function element() {
    const listeners = {};
    return {textContent:"", disabled:false, addEventListener:(type,fn)=>{listeners[type]=fn;}, click:()=>listeners.click?.(), trigger:type=>listeners[type]?.()};
  }
  const doc = {getElementById:()=>null, querySelector:()=>null,
    head:{appendChild:link=>link.onload?.()},
    body:{appendChild:d=>dialogs.push(d)},
    createElement(tag) {
      if(tag==="link") return {};
      const dlg=element(); const selectors=new Map();
      Object.assign(dlg,{open:false,setAttribute(){},querySelector(s){if(!selectors.has(s))selectors.set(s,element());return selectors.get(s);},
        showModal(){this.open=true;},close(){this.open=false;this.trigger("close");},remove(){this.removed=true;}});
      return dlg;
    }};
  const context = {localStorage:storage(local),sessionStorage:storage(session),document:doc,
    window:{dispatchEvent:e=>events.push(e)},CustomEvent:class {constructor(type,options){this.type=type;this.detail=options.detail;}},
    fetch:async (url,options)=>{
      calls.push({url,method:options.method,body:options.body ? JSON.parse(options.body):null});
      if(options.method==="PATCH")state=JSON.parse(options.body).aceptaComunicaciones?"autorizado":"no_autorizado";
      return {ok:true,json:async()=>({comunicacionesEstado:state,texto:"Texto",textoVersion:"2026-12-26-v2"})};
    }};
  return {run:()=>vm.runInNewContext(script,context),session,dialogs,calls,events};
}
test("a dismissal is not a refusal; only another login can trigger it again",async()=>{
  const x=setup();
  await x.run(); assert.equal(x.dialogs.length,1); assert.equal(x.session.has(key),false);
  x.dialogs[0].querySelector(".hc24-notice-later").click();
  assert.equal(x.dialogs[0].removed,true); assert.equal(x.calls.filter(c=>c.method==="PATCH").length,0);
  await x.run(); assert.equal(x.dialogs.length,1);
  x.session.set(key,"user-a"); await x.run(); assert.equal(x.dialogs.length,2);
});
for(const [selector,accepted] of [[".hc24-notice-yes",true],[".hc24-notice-no",false]]) {
  test("explicit choice "+accepted+" is saved and not shown on the next login",async()=>{
    const x=setup(); await x.run();
    await x.dialogs[0].querySelector(selector).click();
    assert.deepEqual(x.calls.at(-1).body,{aceptaComunicaciones:accepted,comunicacionesVersion:"2026-12-26-v2",origen:"aviso_login"});
    assert.equal(x.events.length,1);assert.equal(x.dialogs[0].removed,true);
    x.session.set(key,"user-a"); await x.run(); assert.equal(x.dialogs.length,1);
  });
}
test("existing refusal and authorization are not prompted",async()=>{
  for(const s of ["autorizado","no_autorizado"]) {const x=setup(s);await x.run();assert.equal(x.dialogs.length,0);assert.equal(x.session.has(key),false);}
});
