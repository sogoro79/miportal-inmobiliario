import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { duplicateComparisonRows } from "../utils/import/crmDuplicateComparison.js";

test("duplicate rows compare public fields without inferring missing values or leaking private data", () => {
  const rows = duplicateComparisonRows({ localidad: "Cadiz", precio: 2000, piscina: true, terraza: false,
    banos: 0, habitaciones: 3, superficie: 180, provincia: "[omitido]" },
    { localidad: "Cádiz", precio: 1700, piscina: false, terraza: false, banos: 0,
    habitaciones: 3, habitacionesEstado: "desconocido", superficie: 180, provincia: "https://example.test/?token=SECRET",
    descripcion: "private", imagenes: ["https://example.test/SECRET"], usuarioId: "private" });
  const by = Object.fromEntries(rows.map(r => [r.field,r]));
  assert.equal(by.localidad.state,"same");
  assert.deepEqual(by.precio,{field:"precio",crm:2000,home:1700,state:"different"});
  assert.equal(by.piscina.state,"different");
  assert.equal(by.terraza.state,"same");
  assert.equal(by.banos.state,"same");
  assert.equal(by.habitaciones.home,null);
  assert.equal(by.habitaciones.state,"unknown");
  assert.equal(by.superficie.state,"same");
  assert.equal(by.garaje.state,"unknown");
  assert.equal(by.provincia.state,"unknown");
  assert.doesNotMatch(JSON.stringify(rows),/https:|SECRET|private|descripcion|imagenes|usuarioId/);
});

test("shared candidate UI isolates candidates, displays real values and requires an authorized callback and confirmation", async () => {
  function element(tag){return {tag,children:[],setAttribute(){},append(child){this.children.push(child);},
    replaceChildren(){this.children=[];}};}
  const window={}, marks=[]; let confirmed=false;
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},setTimeout(){},confirm(){return confirmed;}});
  const candidates = ["one","two"].map(candidateId=>({candidateId,evidenceHash:"a".repeat(64),reference:candidateId,title:"Existing " + candidateId,
    score:34,evidence:["mismo precio"],contradictions:["Piscina diferente"],
    comparison: [{field:"precio",crm:2000,home:1700,state:"different"},
      {field:"terraza",crm:false,home:false,state:"same"},
      {field:"garaje",crm:null,home:false,state:"unknown"}]}));
  const run = { runId:"run",newReviewExpiresAt:new Date(Date.now()+60000).toISOString(),decisionReviewExpiresAt:new Date(Date.now()+60000).toISOString(),
    newReviews:[{externalId:"A",fields:{referencia:"CH911"},candidates}] };
  const flatten=n=>[n,...n.children.flatMap(flatten)];
  for (const admin of [false,true]) {
    const root=element("div");
    window.renderInmowebNewReview(root,run,"A",async()=>run,admin?async c=>{marks.push(c.candidateId);return {ok:true}}:undefined);
    await flatten(root).find(n=>n.textContent==="Revisar posibles duplicados").onclick();
    const cards=flatten(root).filter(n=>n.className==="crm-duplicate-card");
    assert.equal(cards.length,2);
    for(const card of cards) {
      const nodes=flatten(card);
      assert.equal(nodes.filter(n=>n.tag==="table").length,1);
      const texts=nodes.map(n=>n.textContent).join(" ");
      assert.match(texts,/CH911/);
      assert.match(texts,/Diferente/);assert.match(texts,/Coincide/);assert.match(texts,/No comparable/);
      assert.match(texts,/No informado/);
      assert.equal(nodes.some(n=>n.tag==="img"||n.tag==="input"),false);
      assert.equal(nodes.filter(n=>n.className==="crm-duplicate-mark").length,admin?1:0);
    }
    assert.equal(marks.length,0);
    if(admin) {
      const mark=flatten(cards[1]).find(n=>n.className==="crm-duplicate-mark");
      await mark.onclick();assert.equal(marks.length,0);
      confirmed=true;await mark.onclick();assert.deepEqual(marks,["two"]);
    }
  }
});
