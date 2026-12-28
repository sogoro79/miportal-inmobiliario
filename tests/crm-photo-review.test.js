import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { parsePhotoReviewQuery, createPhotoReviewLoader } from "../utils/import/inmowebPhotoReview.js";
const query={externalId:"A",candidateId:"507f1f77bcf86cd799439095",side:"crm",index:"0"};
test("photo review does not accept a URL, owner, invalid index, or extra parameter",()=>{
  assert.deepEqual(parsePhotoReviewQuery(query),{...query,index:0});
  for(const invalid of [{...query,url:"https://example.test"}, {...query,owner:"foreign"},
    {...query,index:"-1"}, {...query,index:"500"}, {...query,side:"other"}, {...query,candidateId:"random"},
    {...query,externalId:"https://example.test"}, {...query,index:["0"]}]) assert.equal(parsePhotoReviewQuery(invalid),null);
});
test("photo proxy requires a server-selected target, rejects changed targets and non-images without returning URL", async()=>{
  let reads=0, downloads=0, allowed=true, changed=false;
  const load=createPhotoReviewLoader({resolveTarget:async()=>{reads++;return allowed?{url:changed&&reads%2===0?"https://example.test/new":"https://example.test/private?token=secret"}:null;},
    fetchPhoto:async()=>{downloads++;return Buffer.from([255,216,255,1]);}});
  assert.equal((await load({},query)).mime,"image/jpeg");assert.equal(reads,2);assert.equal(downloads,1);
  changed=true;await assert.rejects(()=>load({},query),{status:404});assert.equal(downloads,2);
  allowed=false;await assert.rejects(()=>load({},query),{status:404});assert.equal(downloads,2);
  const invalid=createPhotoReviewLoader({resolveTarget:async()=>({url:"https://example.test"}),fetchPhoto:async()=>Buffer.from("<svg>")});
  await assert.rejects(()=>invalid({},query),{status:404});
});
test("photo comparison is lazy, side navigation independent and requests only candidate coordinates",async()=>{
  function element(tag){return {tag,children:[],setAttribute(){},append(n){this.children.push(n);},replaceChildren(){this.children=[];}}}
  const window={}, requests=[], revoked=[];
  vm.runInNewContext(fs.readFileSync(new URL("../public/js/inmoweb-comparison.js",import.meta.url),"utf8"),
    {window,document:{createElement:element},setTimeout(){},URL:{createObjectURL(){return "blob:local";},revokeObjectURL(url){revoked.push(url)}}});
  const root=element("div"),flatten=n=>[n,...n.children.flatMap(flatten)];
  const run={runId:"A",newReviewExpiresAt:new Date(Date.now()+60000).toISOString(),
    newReviews:[{externalId:"A",fields:{referencia:"CRM"},candidates:[{candidateId:query.candidateId,reference:"HOME",score:30,
      photoCounts:{crm:3,home:2},comparison:[]}]}]};
  window.renderInmowebNewReview(root,run,"A",async()=>run,undefined,async request=>{requests.push(request);return {}});
  await flatten(root).find(n=>n.textContent==="Revisar posibles duplicados").onclick();
  assert.equal(requests.length,0);
  const toggle=flatten(root).find(n=>n.textContent==="Comparar fotografías");toggle.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(requests)),[
    {externalId:"A",candidateId:query.candidateId,side:"crm",index:"0"},
    {externalId:"A",candidateId:query.candidateId,side:"home",index:"0"}]);
  const next=flatten(root).filter(n=>n.textContent==="Siguiente");
  await next[1].onclick();assert.equal(requests[2].side,"home");assert.equal(requests[2].index,"1");
  const img=flatten(root).filter(n=>n.tag==="img");
  assert.equal(img.length,2);img.forEach(n=>{assert.equal(n.src,"blob:local");n.onload()});
  assert.equal(revoked.length,2);
  toggle.onclick();assert.equal(flatten(root).some(n=>n.tag==="img"),false);
});
