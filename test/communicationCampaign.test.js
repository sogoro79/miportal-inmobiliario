import test from "node:test";
import assert from "node:assert/strict";
import { communicationPreference, readCommunicationPreference } from "../utils/communicationPreferences.js";
import { campaignOverview, isCampaignEligible, sendCampaignBatch, createUnsubscribeToken, verifyUnsubscribeToken, unsubscribeMatches } from "../utils/communicationCampaign.js";
const secret="test-key";
const id="0123456789abcdef01234567", adminId="0123456789abcdef01234568";
const user={_id:id,role:"user",activo:true,verificado:true,email:"prueba@example.test",nombre:"Prueba",...communicationPreference(true,"perfil")};
function harness(overrides={}) {
  const events=[], history=new Map();
  let current={...user};
  const deps={ids:[id],adminId,secret,findUser:async()=>current,
    reserve:async entry=>{if(history.has(entry._id))return false;history.set(entry._id,entry);return true;},
    finish:async(key,status)=>{history.get(key).status=status;},
    send:async(u,url,key)=>{events.push({u,url,key});return true;},...overrides};
  return {deps,events,history,setUser:u=>{current=u;}};
}
test("only verified active opted-in user accounts qualify",()=>{
  assert.equal(isCampaignEligible(user),true);
  for(const change of [{role:"admin"},{activo:false},{verificado:false},{comunicacionesEstado:"sin_confirmar"},{comunicacionesEstado:"no_autorizado"},{comunicacionesFecha:null}])assert.equal(isCampaignEligible({...user,...change}),false);
  assert.equal(campaignOverview([user,{...user,role:"admin"}],[]).counts.elegibles,1);
});
test("manual batch sends once, with personalized signed unsubscribe link, and excludes duplicates",async()=>{
  const h=harness();
  assert.equal((await sendCampaignBatch(h.deps))[0].status,"accepted");
  assert.equal((await sendCampaignBatch(h.deps))[0].status,"duplicate");
  assert.equal(h.events.length,1);
  assert.equal(unsubscribeMatches(user,verifyUnsubscribeToken(new URL(h.events[0].url).searchParams.get("token"),secret)),true);
  assert.equal(campaignOverview([user],[...h.history.values()]).counts.elegibles,0);
});
test("a withdrawal between reservation and sending prevents dispatch",async()=>{
  const h=harness();let count=0;h.deps.findUser=async()=>++count===1?user:{...user,...communicationPreference(false,"perfil")};
  assert.equal((await sendCampaignBatch(h.deps))[0].status,"skipped");
  assert.equal(h.events.length,0);
});
test("ambiguous provider response is recorded and never retried",async()=>{
  const h=harness({send:async()=>false});
  assert.equal((await sendCampaignBatch(h.deps))[0].status,"uncertain");
  assert.equal((await sendCampaignBatch(h.deps))[0].status,"duplicate");
});
test("concurrent sends reserve the same recipient once",async()=>{
  const h=harness();const results=await Promise.all([sendCampaignBatch(h.deps),sendCampaignBatch(h.deps)]);
  assert.deepEqual(results.flat().map(x=>x.status).sort(),["accepted","duplicate"]);
  assert.equal(h.events.length,1);
});
test("signed unsubscribe token rejects tampering and different email accounts",()=>{
  const token=createUnsubscribeToken(user,secret);
  assert.equal(verifyUnsubscribeToken(token+"x",secret),null);
  assert.equal(verifyUnsubscribeToken(token,"wrong"),null);
  assert.equal(unsubscribeMatches({...user,email:"other@example.test"},verifyUnsubscribeToken(token,secret)),false);
  assert.equal(readCommunicationPreference(communicationPreference(false,"baja_email")).comunicacionesEstado,"no_autorizado");
  assert.throws(()=>communicationPreference(true,"baja_email"));
});
test("invalid batch cannot send",async()=>{
  const h=harness();await assert.rejects(sendCampaignBatch({...h.deps,ids:[id,id]}));assert.equal(h.events.length,0);
});
