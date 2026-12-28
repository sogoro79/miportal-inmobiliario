import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const script=fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8");
const elm=tag=>({tag,children:[],append(...items){this.children.push(...items)},replaceChildren(){this.children=[]}});
const flatten=node=>[node,...node.children.flatMap(flatten)];
function setup(age=0){
  const origin=Date.parse("2026-12-28T18:00:00Z");
  let time=origin+age;
  const timers=[],window={};
  vm.runInNewContext(script,{window,document:{createElement:elm},setTimeout(fn,delay){timers.push({fn,at:time+delay})},
    Date:class extends Date{static now(){return time}}});
  const run={runId:"test",comparisonReviewExpiresAt:new Date(origin+1800000).toISOString(),
    snapshotExpiresAt:new Date(origin+300000).toISOString(),expiresAt:new Date(origin+1200000).toISOString(),
    comparisons:[{externalId:"A",reference:"CH-A",expectedContentRevision:3,changes:[{field:"precio",local:{kind:"value",value:1},crm:{kind:"value",value:2}}]}]};
  const output=elm("main");let writes=0,refreshes=0;
  window.renderInmowebComparisons(output,run,async()=>({...run,snapshotState:time>origin+300000?"unavailable":"valid"}),
    async()=>{writes++},async()=>{refreshes++});
  const button=label=>flatten(output).find(n=>n.tag==="button"&&n.textContent===label);
  return {button,output,writes:()=>writes,refreshes:()=>refreshes,advance(ms){time=origin+ms;for(const timer of timers.filter(x=>x.at<=time))timer.fn()}};
}
test("a los 10 minutos sigue mostrando diferencias y permite actualizar, pero no escribir",async()=>{
  const h=setup(600000);
  await h.button("Ver diferencias").onclick();
  assert.ok(flatten(h.output).some(n=>String(n.textContent).includes("HomeClick24:")));
  assert.equal(h.button("Aplicar Precio"),undefined);
  await h.button("Actualizar simulación").onclick();
  assert.equal(h.refreshes(),1);assert.equal(h.writes(),0);
});
test("el botón de aplicar caduca a los cinco minutos aunque el detalle siga abierto",async()=>{
  const h=setup();
  await h.button("Ver diferencias").onclick();
  const apply=h.button("Aplicar Precio");assert.ok(apply);
  h.advance(300001);
  assert.equal(apply.disabled,true);
  await apply.onclick();assert.equal(h.writes(),0);
  assert.ok(h.button("Ver diferencias"));
  h.advance(1800001);assert.equal(h.button("Ver diferencias"),undefined);
  await h.button("Actualizar simulación").onclick();assert.equal(h.refreshes(),1);
});
