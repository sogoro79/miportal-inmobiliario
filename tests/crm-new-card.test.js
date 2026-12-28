import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { attachCrmNewCards } from "../utils/import/crmNewCard.js";

const record = {data:{externalId:"A",referencia:"CH911",titulo:"Casa <b>bonita</b> https://example.test/?token=SECRET",
  localidad:"Chipiona",provincia:"Cádiz",tipoOperacion:"alquiler",tipoInmueble:"chalet",
  precio:2000,habitaciones:3,banos:0,superficie:180,superficieParcela:380,
  piscina:true,terraza:false,garaje:true,imagenes:["https://private.test/photo?secret=42"],
  descripcion:"PRIVATE DESCRIPTION",direccion:"PRIVATE STREET",lat:36,usuarioId:"PRIVATE OWNER"},
  reviewAbsent:["garaje"],reviewUnknown:["habitaciones"],warnings:[],errors:[]};
test("NEW cards only expose known, allowlisted facts and never change eligibility",()=>{
  const dto={results:[{externalId:"A",type:"NEW",importNewEligible:false},{externalId:"B",type:"NEW"},{externalId:"C",type:"UPDATE"},{externalId:"D",type:"NEW"}]};
  const snapshot={properties:[record,{...record,data:{...record.data,externalId:"B"}},{...record,data:{...record.data,externalId:"B"}},
    {...record,data:{...record.data,externalId:"C"}},{...record,data:{...record.data,externalId:"D"},errors:["INVALID"]}]};
  const before=structuredClone(snapshot);
  attachCrmNewCards(dto,snapshot,{inmoweb:true});
  const fields=dto.results[0].preview;
  assert.equal(fields.referencia,"CH911");assert.equal(fields.precio,2000);assert.equal(fields.banos,0);
  assert.equal(fields.fotos,1);assert.equal(fields.terraza,false);assert.equal(fields.garaje,undefined);assert.equal(fields.habitaciones,undefined);
  assert.equal(dto.results[0].importNewEligible,false);
  assert.ok(dto.results.slice(1).every(row=>!row.preview));
  assert.doesNotMatch(JSON.stringify(dto),/https:|SECRET|private\.test|PRIVATE|descripcion|direccion|usuarioId/);
  assert.deepEqual(snapshot,before);
});
test("generic snapshots can use the same presentation without InmoWeb metadata",()=>{
  const dto={results:[{externalId:"A",type:"NEW"}]};
  attachCrmNewCards(dto,{properties:[{data:record.data,errors:[]}]});
  assert.equal(dto.results[0].preview.habitaciones,3);
  assert.equal(dto.results[0].preview.fotos,1);
});
function element(tag){return {tag,children:[],textContent:"",attributes:{},setAttribute(k,v){this.attributes[k]=v},append(n){this.children.push(n)}}}
const flatten=n=>[n,...n.children.flatMap(flatten)];
test("common card renders real facts and the original selection, no image requests or invented data",()=>{
  const window={},document={createElement:element};
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/crm-new-card.js",import.meta.url),"utf8"),{window,document});
  const dto={results:[{type:"NEW",externalId:"A"}]};
  attachCrmNewCards(dto,{properties:[record]},{inmoweb:true});
  const root=element("article"),input=element("input");
  input.type="checkbox";input.value="A";
  window.renderCrmNewCard(root,dto.results[0],input,"Listo para importar");
  const nodes=flatten(root),text=nodes.map(n=>n.textContent).join(" ");
  assert.match(text,/CH911/);assert.match(text,/Chipiona/);assert.match(text,/2.?000.*€/);assert.match(text,/Superficie 180 m²/);
  assert.match(text,/Baños 0/);assert.match(text,/Fotos del CRM 1/);assert.match(text,/Piscina/);
  assert.doesNotMatch(text,/Dormitorios|Garaje|Terraza|SECRET/);
  assert.equal(nodes.filter(n=>n.tag==="input")[0],input);
  assert.equal(input.value,"A");assert.equal(nodes.some(n=>n.tag==="img"),false);
  const fallback=element("article");
  window.renderCrmNewCard(fallback,{externalId:"ID"},null,"No habilitado");
  assert.match(flatten(fallback).map(n=>n.textContent).join(" "),/Resumen no disponible/);
  assert.equal(flatten(fallback).some(n=>n.tag==="input"),false);
});
test("both real pages load common JS and CSS before their CRM scripts",()=>{
  for(const [page,script] of [["admin.html","admin-crm.js"],["perfil.html","crm-sync-ui.js"]]){
    const html=fs.readFileSync(new URL("../public/"+page,import.meta.url),"utf8");
    assert.ok(html.includes("/css/crm-new-card.css?v=3"));
    assert.ok(html.indexOf("/js/crm-new-card.js?v=1")>=0);
    assert.ok(html.indexOf("/js/crm-new-card.js?v=1")<html.indexOf("/js/"+script));
    const code=fs.readFileSync(new URL("../public/js/"+script,import.meta.url),"utf8");
    assert.match(code,/window\.renderCrmNewCard/);
  }
});
