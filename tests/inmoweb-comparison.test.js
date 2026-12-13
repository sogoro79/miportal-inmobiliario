import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { buildFeedSnapshot } from "../utils/importers/importerRegistry.js";
import { compareInmowebProperty, readInmowebComparisons } from "../utils/import/inmowebComparison.js";
import { createInmowebRunReader } from "../utils/import/inmowebRunView.js";
import { prepareSyncPlan, runVersions, snapshotDigest } from "../utils/import/syncPlan.js";
import { createSyncEnroller } from "../utils/import/syncEnroll.js";
import { encryptFeedUrl } from "../utils/import/feedUrlCrypto.js";
import { randomBytes } from "node:crypto";
import { createSyncApplier } from "../utils/import/syncApply.js";
import { createMissingHider } from "../utils/import/syncHideMissing.js";
import { createReappearedRestorer } from "../utils/import/syncRestoreReappeared.js";
import { createInmowebChangeApplier } from "../utils/import/inmowebApplyChange.js";
import { inmowebImageFingerprints, INMOWEB_IMAGE_FINGERPRINT_VERSION } from "../utils/import/inmowebImageBaseline.js";

const xml = fs.readFileSync(new URL("./fixtures/crm/inmoweb-synthetic.xml", import.meta.url), "utf8");
const snapshot = buildFeedSnapshot(xml, { feedType: "inmoweb" });
const record = snapshot.properties[0];
const property = { ...record.data, _id: "property", source: "crm", usuarioId: "507f1f77bcf86cd799439099", importSourceId: "source",
  contentRevision: 5, precio: 1 };
const source = { _id: "source", usuarioId: "507f1f77bcf86cd799439099", activo: true, feedType: "inmoweb", feedUrlHash: "a".repeat(64) };
const run = { _id: "507f1f77bcf86cd799439097", usuarioId: "507f1f77bcf86cd799439099", importSourceId: "source", feedType: "inmoweb",
  status: "simulated", snapshotComplete: false, newSnapshotComplete: true, providerNormalizationVersion: 1,
  sourceIdentityHash: source.feedUrlHash, snapshotDigest: snapshotDigest(snapshot), ...runVersions,
  expiresAt: new Date(Date.now()+1200000), ...prepareSyncPlan(snapshot, [property]) };
const find = rows => ({ find(filter) {
  assert.deepEqual(filter, { usuarioId: "507f1f77bcf86cd799439099", importSourceId: "source", source: "crm", externalId: { $in: ["0001"] } });
  return { lean: async () => rows };
} });

test("compara valores fiables, excluye periodicidad derivada y solo cuenta las fotos", () => {
  const local = { ...property, titulo: "Título anterior", descripcion: "Descripción privada anterior",
    habitaciones: 5, banos: 4, superficie: 220, localidad: "Otra", provincia: "Otra",
    tipoOperacion: "alquiler", tipoInmueble: "chalet", terraza: false, piscina: false, garaje: false,
    periodicidadPrecio: "mes", imagenes: [] };
  const dto = compareInmowebProperty(local, record);
  assert.equal(dto.changes.length, 14);
  assert.equal(dto.uncertain, true);
  const fields = Object.fromEntries(dto.changes.map(c => [c.field,c]));
  assert.equal(fields.precio.crm.value, 210000);
  assert.equal(fields.imagenes.crm.value, 2);
  assert.equal(fields.descripcion.crm.kind, "text");
  assert.equal(fields.descripcion.local.value, "Descripción privada anterior");
  assert.equal(fields.descripcion.crm.value, "Datos inventados exclusivamente para tests.");
  assert.equal(fields.descripcion.local.redacted, false);
  assert.equal(fields.descripcion.crm.redacted, false);
  assert.doesNotMatch(JSON.stringify(dto), /https?:|token=|Bearer /);
  assert.deepEqual(compareInmowebProperty({ ...record.data, imagenes: ["host-A","host-B"] }, record).changes, []);
});

test("una etiqueta omitida no vacía datos; conserva cero y false, excluye null y derivados", () => {
  const modified = xml.replace("<banos>1</banos>", "<banos>0</banos>").replace("<dormitorios>2</dormitorios>", "")
    .replace("privado</caracteristica>", "no</caracteristica>").replace('<operacion id="1">','<operacion id="2">')
    .replace("Piso sintético","Texto largo ".repeat(30)).replace("<construida>90</construida>",'<construida xsi:nil="true"/>');
  const input = buildFeedSnapshot(modified,{feedType:"inmoweb"}).properties[0];
  const fields = Object.fromEntries(compareInmowebProperty({ ...property, banos: undefined },input).changes.map(c => [c.field,c]));
  assert.equal(fields.habitaciones, undefined);
  assert.equal(fields.banos.crm.value, 0);
  assert.equal(fields.banos.local.kind, "absent");
  assert.equal(fields.garaje.crm.value, false);
  assert.equal(fields.superficie, undefined);
  assert.equal(fields.periodicidadPrecio, undefined);
  assert.equal(fields.titulo, undefined);
});

test("la simulación observa la revisión sin habilitar ningún escritor", () => {
  assert.equal(run.plan[0].expectedContentRevision, 5);
  assert.equal(run.plan[0].blocked,true);
  assert.equal(run.plan[0].enrollmentEligible,false);
  assert.equal(run.missingCount,0);
  assert.equal(prepareSyncPlan(snapshot,[{...property,externalId:"ausente"}]).missingCount,0);
});

for (const change of [{ contentRevision:6 },{ source:"manual" },{ usuarioId:"otro" },{ importSourceId:"otra" },{ _id:"sustituto" }]) {
  test("sin detalle para estado o identidad distinta "+JSON.stringify(change), async () => {
    const dto = await readInmowebComparisons(run,snapshot,find([{...property,...change}]));
    assert.deepEqual(dto,[{externalId:"0001",stale:true}]);
  });
}

test("el lector autorizado revalida delegación y vencimiento después de leer; ningún refetch", async () => {
  const now = Date.now();
  let time = now, reads = 0, validGrant = true;
  const PropiedadModel = find([property]);
  const delegated = {...run,actorAdminId:"admin",delegationId:"grant"};
  const grant = { id:"grant",actorAdminId:"admin", async assert(){if (!validGrant) throw Error("revocada");} };
  const reader = createInmowebRunReader({now:()=>new Date(time),PropiedadModel,
    providerSnapshots:{async readPersisted(){reads++;return {snapshot,expiresAt:new Date(now+300000)};}}});
  assert.equal((await reader.evaluate(delegated,"507f1f77bcf86cd799439099",source,grant)).comparisons[0].changes[0].field,"precio");
  validGrant=false;
  assert.equal((await reader.evaluate(delegated,"507f1f77bcf86cd799439099",source,grant)).comparisons,undefined);
  assert.equal(reads,1);
  validGrant=true;
  time+=300001;
  assert.equal((await reader.evaluate(delegated,"507f1f77bcf86cd799439099",source,grant)).comparisons,undefined);
  time=now;
  PropiedadModel.find=()=>({lean:async()=>{validGrant=false;return [property];}});
  await assert.rejects(reader.evaluate(delegated,"507f1f77bcf86cd799439099",source,grant),/revocada/);
});

for(const [factory,code] of [[createSyncApplier,"INMOWEB_ACTION_DISABLED"],[createMissingHider,"MISSING_RUN_CHANGED"],
  [createReappearedRestorer,"REAPPEARED_SOURCE_CHANGED"]]) {
  test("llamada directa al escritor rechazada: "+code,async()=>{
    const model = value => ({findOne:async()=>value});
    const execute = factory({ImportSyncRunModel:model(run),ImportSourceModel:model(source),UsuarioModel:model({activo:true})});
    await assert.rejects(execute({usuarioId:"507f1f77bcf86cd799439099",runId:"507f1f77bcf86cd799439097",externalIds:["0001"]}),{code});
  });
}

test("componente compartido abre detalle con nueva lectura y sin acciones de escritura",async()=>{
  function element(tag){return {tag,children:[],append(child){this.children.push(child);},replaceChildren(){this.children=[];}};}
  const window={};
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},setTimeout(){}});
  const dto={...run,snapshotExpiresAt:run.expiresAt,comparisons:await readInmowebComparisons(run,snapshot,find([property]))};
  const output=element("div");
  let reads=0;
  window.renderInmowebComparisons(output,dto,async()=>{reads++;return dto;});
  function flatten(node){return [node,...node.children.flatMap(flatten)];}
  const buttons=flatten(output).filter(n=>n.tag==="button");
  assert.deepEqual(buttons.map(b=>b.textContent),["Ver diferencias"]);
  assert.ok(!flatten(output).some(n=>n.tag==="input"));
  await buttons[0].onclick();
  assert.equal(reads,1);
  const text=flatten(output).map(n=>n.textContent).join(" ");
  assert.match(text,/origen sin determinar/);
  assert.match(text,/HomeClick24:.*CRM:/);
  assert.match(text,/no ocultará ningún anuncio/i);
  assert.match(text,/Sin señales de reaparecidos/);
});

test("presenta cambios solo de fotos como cambio en imágenes", async () => {
  function element(tag){return {tag,children:[],append(child){this.children.push(child);},replaceChildren(){this.children=[];}};}
  const window={};
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},setTimeout(){}});
  const until = new Date(Date.now()+120000).toISOString();
  const dto = {
    ...run,
    snapshotExpiresAt: until,
    expiresAt: until,
    comparisons: [{
      externalId: "CH140",
      reference: "CH140",
      title: "HOUSE IN EL PUERTO",
      uncertain: true,
      changes: [{ field: "imagenes", local: { kind: "value", value: 21 }, crm: { kind: "value", value: 22 } }]
    }]
  };
  const output=element("div");
  window.renderInmowebComparisons(output,dto,async()=>dto);
  function flatten(node){return [node,...node.children.flatMap(flatten)];}
  const text=flatten(output).map(n=>n.textContent).join(" ");
  assert.match(text,/Cambio en imágenes/);
  assert.doesNotMatch(text,/origen sin determinar/);
});

test("no se reconstruye una revisión legacy ni se comparan dos coincidencias ambiguas", async () => {
  const legacy = {...run, plan: run.plan.map(({expectedContentRevision, ...entry}) => entry)};
  assert.deepEqual(await readInmowebComparisons(legacy,snapshot,find([property])),[{externalId:"0001",unavailable:true}]);
  assert.deepEqual(await readInmowebComparisons(run,snapshot,find([property,property])),[{externalId:"0001",stale:true}]);
  const absent = compareInmowebProperty({...record.data, imagenes:["host-A"]},
    buildFeedSnapshot(xml.replace(/<imagenes>[\s\S]*?<\/imagenes>/,""),{feedType:"inmoweb"}).properties[0]);
  assert.deepEqual(absent.changes,[]);
});

test("la revisión no habilita enroll ni permite pedir una nueva descarga al intentarlo", async () => {
  const env = { CRM_FEED_URL_KEY_V1: randomBytes(32).toString("base64") };
  const configured = {...source, ...encryptFeedUrl("https://example.test/fixture",env)};
  const enroll = createSyncEnroller({ env, ImportSourceModel:{findOne:async()=>configured},
    fetchXml:async()=>assert.fail("refetch inesperado") });
  await assert.rejects(enroll({usuarioId:source.usuarioId,importSourceId:source._id,
    externalIds:[property.externalId]}), {code:"SYNC_SOURCE_NOT_CONFIGURED"});
});

test("el texto de presentación no entrega etiquetas, URL ni credenciales incrustadas", () => {
  const local = {...property,titulo:"<b>Casa</b> https://example.test/?token=abc Bearer privado"};
  const review = compareInmowebProperty(local,record);
  assert.doesNotMatch(JSON.stringify(review),/https:|<b>|token=abc|privado/);
});


for (const field of ["precio", "titulo", "descripcion", "habitaciones", "banos", "superficie",
  "localidad", "provincia", "tipoOperacion", "tipoInmueble", "garaje", "piscina", "terraza",
  "periodicidadPrecio", "imagenes"]) {
  test("ignora evidencia no fiable para " + field, () => {
    for (const local of [false, true, 0, "", 3]) {
      for (const mode of ["unknown", "absent", "null", "undefined", "omitted"]) {
        const input = structuredClone(record);
        input.data[field] = mode === "null" ? null : mode === "undefined" ? undefined : "desconocido";
        if (mode === "unknown") input.reviewUnknown = [field];
        if (mode === "absent") input.reviewAbsent.push(field);
        if (mode === "omitted") delete input.data[field];
        assert.deepEqual(compareInmowebProperty({ ...record.data, [field]: local }, input).changes, []);
      }
    }
  });
}
for (const [local, incoming] of [[false,true],[true,false]]) {
  test("preserva booleano explícito " + incoming, () => {
    const input = structuredClone(record); input.data.garaje = incoming;
    const changes = compareInmowebProperty({ ...record.data, garaje: local }, input).changes;
    assert.equal(changes.length, 1); assert.equal(changes[0].crm.value, incoming);
  });
}
test("preserva cero y números explícitos", () => {
  for (const [local,incoming] of [[0,4],[3,0],[3,4]]) {
    const input = structuredClone(record); input.data.habitaciones = incoming;
    const changes = compareInmowebProperty({ ...record.data, habitaciones:local }, input).changes;
    assert.equal(changes.length,1); assert.equal(changes[0].crm.value,incoming);
  }
});
test("descripción vacía suministrada se distingue de ausencia y null", () => {
  const input = structuredClone(record); input.data.descripcion = "";
  assert.deepEqual(compareInmowebProperty(record.data,input).changes[0].crm,{kind:"text",value:"",redacted:false});
  input.reviewAbsent.push("descripcion");
  assert.deepEqual(compareInmowebProperty(record.data,input).changes,[]);
});
test("CH906 desconocidos no generan tarjeta; precio explícito sí", async () => {
  const input = structuredClone(record);
  input.reviewUnknown = ["garaje","piscina","terraza"];
  for (const field of input.reviewUnknown) delete input.data[field];
  const local = {...property,...record.data,referencia:"CH906",garaje:false,piscina:false,terraza:false};
  const snap = {...snapshot,properties:[input]};
  assert.deepEqual(compareInmowebProperty(local,input).changes,[]);
  assert.deepEqual(await readInmowebComparisons(run,snap,find([local])),[]);
  input.data.precio += 100;
  const rows = await readInmowebComparisons(run,snap,find([local]));
  assert.deepEqual(rows[0].changes.map(c=>c.field),["precio"]);
});
test("fotos solo comparan recuentos fiables", () => {
  assert.deepEqual(compareInmowebProperty({...record.data,imagenes:null},record).changes,[]);
  const input=structuredClone(record);
  input.warnings.push("INMOWEB_IMAGE_URL_REJECTED");
  assert.deepEqual(compareInmowebProperty({...record.data,imagenes:[]},input).changes,[]);
  assert.deepEqual(compareInmowebProperty({...record.data,imagenes:["a","b"]},record).changes,[]);
});


test("aplica un único campo InmoWeb permitido con CAS y deja fotos/descripción fuera", async () => {
  const local = { ...property, _id: "507f1f77bcf86cd799439095", precio: 1, contentRevision: 5 };
  const writes = [];
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const PropiedadModel = {
    findOne(){ return query(local); },
    async updateOne(filter, update) {
      writes.push({filter,update});
      assert.equal(filter.contentRevision,5);
      assert.equal(update.$set.precio,210000);
      assert.equal(update.$inc.contentRevision,1);
      return { matchedCount: 1 };
    }
  };
  const ImportSourceModel = { findOne: async()=>source };
  const ImportSyncRunModel = { findOne(){ return query({...run, plan:[{...run.plan[0], propiedadId: local._id, expectedContentRevision:5}]}); } };
  const providerSnapshots = { async readPersisted(){ return { snapshot, expiresAt:new Date(Date.now()+60000) }; } };
  const apply = createInmowebChangeApplier({PropiedadModel,ImportSourceModel,ImportSyncRunModel,providerSnapshots});
  const result = await apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field:"precio",expectedContentRevision:5});
  assert.equal(result.code,"INMOWEB_CHANGE_APPLIED");
  assert.equal(writes.length,1);
  for (const field of ["imagenes"]) {
    await assert.rejects(apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field,expectedContentRevision:5}),
      {code:"INMOWEB_CHANGE_SELECTION_INVALID"});
  }
});

test("rechaza cambio InmoWeb si la propiedad cambió después de la revisión", async () => {
  const local = { ...property, _id:"507f1f77bcf86cd799439095", precio:1, contentRevision:6 };
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const apply = createInmowebChangeApplier({
    PropiedadModel:{findOne(){return query(local);}},
    ImportSourceModel:{findOne:async()=>source},
    ImportSyncRunModel:{findOne(){return query({...run,plan:[{...run.plan[0],propiedadId:local._id,expectedContentRevision:5}]});}},
    providerSnapshots:{async readPersisted(){return {snapshot,expiresAt:new Date(Date.now()+60000)};}}
  });
  await assert.rejects(apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field:"precio",expectedContentRevision:5}),
    {code:"INMOWEB_CHANGE_PROPERTY_CHANGED"});
});


test("baseline de imágenes InmoWeb identifica añadidas, retiradas y reordenadas sin exponer URLs", async () => {
  const local = {
    ...property,
    imagenes: ["cloud-a", "cloud-b"],
    crmImageFingerprints: inmowebImageFingerprints(record.data.imagenes),
    crmImageFingerprintVersion: INMOWEB_IMAGE_FINGERPRINT_VERSION
  };
  const same = await readInmowebComparisons(run, snapshot, find([local]));
  assert.equal(same.some(row => row.changes?.some(change => change.field === "imagenes")), false);

  const replacedSnapshot = structuredClone(snapshot);
  replacedSnapshot.properties[0].data.imagenes = [
    record.data.imagenes[0],
    "https://images.example.test/replacement.jpg"
  ];
  const replaced = await readInmowebComparisons(run, replacedSnapshot, find([local]));
  assert.equal(replaced[0].imageChange.available, true);
  assert.equal(replaced[0].imageChange.added, 1);
  assert.equal(replaced[0].imageChange.removed, 1);
  assert.equal(replaced[0].imageChange.reordered, false);
  assert.doesNotMatch(JSON.stringify(replaced), /replacement\.jpg|images\.example\.test/);

  const reorderedSnapshot = structuredClone(snapshot);
  reorderedSnapshot.properties[0].data.imagenes = [...record.data.imagenes].reverse();
  const reordered = await readInmowebComparisons(run, reorderedSnapshot, find([local]));
  assert.equal(reordered[0].imageChange.added, 0);
  assert.equal(reordered[0].imageChange.removed, 0);
  assert.equal(reordered[0].imageChange.reordered, true);
});

test("sin baseline histórica de fotos solo informa recuento y no inventa qué imagen cambió", async () => {
  const local = { ...property, imagenes: ["cloud-a"] };
  const rows = await readInmowebComparisons(run, snapshot, find([local]));
  assert.equal(rows[0].imageChange.available, false);
  assert.equal(rows[0].changes.find(change => change.field === "imagenes").crm.value, 2);
});


test("descripción InmoWeb limpia puede aplicarse después de revisarla", async () => {
  const cleanSnapshot = structuredClone(snapshot);
  cleanSnapshot.properties[0].data.descripcion = "Descripción nueva limpia para revisión.";
  const local = { ...property, descripcion: "Descripción anterior.", contentRevision: 5 };
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const writes = [];
  const apply = createInmowebChangeApplier({
    PropiedadModel: {
      findOne(){ return query(local); },
      async updateOne(filter, update) {
        writes.push({ filter, update });
        assert.equal(update.$set.descripcion, "Descripción nueva limpia para revisión.");
        return { matchedCount: 1 };
      }
    },
    ImportSourceModel:{findOne:async()=>source},
    ImportSyncRunModel:{findOne(){return query({...run, snapshotDigest: snapshotDigest(cleanSnapshot),
      plan:[{...run.plan[0], propiedadId: local._id, expectedContentRevision:5}]});}},
    providerSnapshots:{async readPersisted(){return {snapshot:cleanSnapshot,expiresAt:new Date(Date.now()+60000)};}}
  });
  const result = await apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field:"descripcion",expectedContentRevision:5});
  assert.equal(result.code,"INMOWEB_CHANGE_APPLIED");
  assert.equal(writes.length,1);
});

test("descripción con contenido redactado se muestra para revisión pero no puede aplicarse", async () => {
  const redactedSnapshot = structuredClone(snapshot);
  redactedSnapshot.properties[0].data.descripcion = "Visita https://example.test/?token=privado para más información";
  const local = { ...property, descripcion: "Descripción anterior.", contentRevision: 5 };
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const apply = createInmowebChangeApplier({
    PropiedadModel:{findOne(){return query(local);}},
    ImportSourceModel:{findOne:async()=>source},
    ImportSyncRunModel:{findOne(){return query({...run, snapshotDigest: snapshotDigest(redactedSnapshot),
      plan:[{...run.plan[0], propiedadId: local._id, expectedContentRevision:5}]});}},
    providerSnapshots:{async readPersisted(){return {snapshot:redactedSnapshot,expiresAt:new Date(Date.now()+60000)};}}
  });
  await assert.rejects(apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field:"descripcion",expectedContentRevision:5}),
    {code:"INMOWEB_CHANGE_DESCRIPTION_REDACTED"});
});


test("cambio de operación InmoWeb ajusta también la periodicidad de forma coherente", async () => {
  const operationSnapshot = structuredClone(snapshot);
  operationSnapshot.properties[0].data.tipoOperacion = "alquiler";
  operationSnapshot.properties[0].data.periodicidadPrecio = "desconocida";
  const local = { ...property, tipoOperacion: "venta", periodicidadPrecio: null, contentRevision: 5 };
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const writes = [];
  const apply = createInmowebChangeApplier({
    PropiedadModel: {
      findOne(){ return query(local); },
      async updateOne(filter, update) {
        writes.push({filter,update});
        assert.equal(update.$set.tipoOperacion, "alquiler");
        assert.equal(update.$set.periodicidadPrecio, "desconocida");
        return { matchedCount: 1 };
      }
    },
    ImportSourceModel:{findOne:async()=>source},
    ImportSyncRunModel:{findOne(){return query({...run, snapshotDigest:snapshotDigest(operationSnapshot),
      plan:[{...run.plan[0], propiedadId: local._id, expectedContentRevision:5}]});}},
    providerSnapshots:{async readPersisted(){return {snapshot:operationSnapshot,expiresAt:new Date(Date.now()+60000)};}}
  });
  const result = await apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field:"tipoOperacion",expectedContentRevision:5});
  assert.equal(result.code,"INMOWEB_CHANGE_APPLIED");
  assert.equal(writes.length,1);
});

test("campos delicados de ubicación y tipo no se aplican automáticamente", async () => {
  const query = value => ({ select(){return this;}, lean: async()=>value });
  const apply = createInmowebChangeApplier({
    PropiedadModel:{findOne(){return query({...property,contentRevision:5});}},
    ImportSourceModel:{findOne:async()=>source},
    ImportSyncRunModel:{findOne(){return query({...run,plan:[{...run.plan[0],propiedadId:property._id,expectedContentRevision:5}]});}},
    providerSnapshots:{async readPersisted(){return {snapshot,expiresAt:new Date(Date.now()+60000)};}}
  });
  for (const field of ["localidad","provincia","tipoInmueble"]) {
    await assert.rejects(apply({usuarioId:run.usuarioId,runId:run._id,externalId:"0001",field,expectedContentRevision:5}),
      {code:"INMOWEB_CHANGE_SELECTION_INVALID"});
  }
});


test("reaparecidos InmoWeb se muestran solo como señal informativa", async () => {
  function element(tag){return {tag,children:[],append(child){this.children.push(child);},replaceChildren(){this.children=[];}};}
  const window={};
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},setTimeout(){}});
  const until = new Date(Date.now()+120000).toISOString();
  const dto = {
    ...run,
    snapshotExpiresAt: until,
    expiresAt: until,
    comparisons: [],
    results: [{ externalId:"CH999", type:"REAPPEARED", changedFields:["precio","titulo"], restoreEligible:false }]
  };
  const output=element("div");
  window.renderInmowebComparisons(output,dto,async()=>dto);
  function flatten(node){return [node,...node.children.flatMap(flatten)];}
  const text=flatten(output).map(n=>n.textContent).join(" ");
  assert.match(text,/CH999/);
  assert.match(text,/Precio, Título/);
  assert.match(text,/no restaurará anuncios automáticamente/i);
  assert.equal(flatten(output).filter(n=>n.tag==="button").length,0);
});
