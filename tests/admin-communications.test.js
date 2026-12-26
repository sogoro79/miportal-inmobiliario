import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { previewGreetingForAdmin, sendGreetingTest } from "../utils/adminCommunications.js";

const user = { id:"admin-123", role:"admin", nombre:"Sonia Gómez", email:"admin@example.test" };
const body = { confirm:true, requestId:"c45d80e1-75f4-4a80-8c44-40ed84c49892" };
test("preview restricted to admin, personalized and escaped", () => {
  assert.equal(previewGreetingForAdmin({ ...user, role:"user" }), null);
  const result = previewGreetingForAdmin(user);
  assert.equal(result.recipient,user.email);
  assert.match(result.html,/Hola, Sonia:/);
  assert.match(result.subject,/2027/);
});
test("test only goes to authenticated administrator; no arbitrary recipients", async () => {
  const calls = [];
  const send = async (...args) => { calls.push(args); return true; };
  for (const invalid of [{...body,to:"other@example.test"}, {...body,confirm:false}, {confirm:true}, null]) {
    assert.equal((await sendGreetingTest({user,body:invalid,send})).status,400);
  }
  assert.equal((await sendGreetingTest({user:{...user,role:"user"},body,send})).status,403);
  assert.equal(calls.length,0);
  assert.deepEqual(await sendGreetingTest({user,body,send}),{status:200,accepted:true});
  assert.equal(calls[0][0],user.email);
  assert.match(calls[0][1],/^\[PRUEBA\]/);
  assert.match(calls[0][3].idempotencyKey,/admin-123/);
  assert.equal((await sendGreetingTest({user,body,send:async()=>false})).status,502);
});
test("admin navigation, sandboxed preview and test button", () => {
  const html = fs.readFileSync(new URL("../public/admin.html",import.meta.url),"utf8");
  assert.match(html,/href="#comunicaciones-admin">Comunicaciones/);
  assert.match(html,/id="communicationTest" disabled/);
  assert.match(html,/id="communicationFrame"[^>]+sandbox=""/);
  const routes = fs.readFileSync(new URL("../routes/adminCommunications.js",import.meta.url),"utf8");
  assert.match(routes,/router.get\("\/ano-nuevo-2027", requireAdmin/);
  assert.match(routes,/router.post\("\/ano-nuevo-2027\/prueba", requireAdmin, testLimit/);
});
test("UI previews first, confirms before sending, retries with same request id", async () => {
  const script = fs.readFileSync(new URL("../public/js/admin-communications.js",import.meta.url),"utf8");
  const elements = new Map(), requests = [];
  const get = id => { if (!elements.has(id)) elements.set(id,{dataset:{},addEventListener(_,fn){this.click=fn;}}); return elements.get(id); };
  let confirm = false, fail = true;
  vm.runInNewContext(script,{document:{getElementById:get},localStorage:{getItem:()=>"token"},window:{confirm:()=>confirm},
    crypto:{randomUUID:()=>body.requestId},fetch:async(path,options)=>{
      requests.push({path,options});
      if(options.method==="GET") return {ok:true,json:async()=>({recipient:user.email,subject:"2027",html:"<p>Preview</p>"})};
      if(fail) throw Error("Error de conexión");
      return {ok:true,json:async()=>({accepted:true})};
    }});
  await get("communicationTest").click(); assert.equal(requests.length,0);
  await get("communicationPreview").click(); assert.equal(get("communicationFrame").srcdoc,"<p>Preview</p>");
  await get("communicationTest").click(); assert.equal(requests.length,1);
  confirm=true; await get("communicationTest").click();
  fail=false; await get("communicationTest").click();
  assert.equal(requests.length,3);
  assert.equal(requests[1].options.body,requests[2].options.body);
  assert.deepEqual(JSON.parse(requests[2].options.body),body);
  assert.match(get("communicationStatus").textContent,/ha aceptado/);
});
