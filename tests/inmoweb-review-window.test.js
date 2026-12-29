import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createProviderSnapshots, SNAPSHOT_REQUIRED } from '../utils/import/providerSnapshots.js';
import { createInmowebRunReader } from '../utils/import/inmowebRunView.js';
import { prepareSyncPlan, snapshotDigest, runVersions } from '../utils/import/syncPlan.js';
import { buildFeedSnapshot } from '../utils/importers/importerRegistry.js';
import { providerSnapshotStore } from './helpers/providerSnapshotStore.js';
const xml=fs.readFileSync(new URL('./fixtures/crm/inmoweb-synthetic.xml',import.meta.url),'utf8');
const snap=buildFeedSnapshot(xml,{feedType:'inmoweb'});
const q=value=>({select(){return this},lean(){return Promise.resolve(value)}});
async function setup(t){
  t.mock.method(console,'warn',()=>{});
  let time=Date.parse('2026-11-25T18:00:00Z'), portfolios=0, revoked=false;
  const initial=time, db=providerSnapshotStore();
  const source={_id:'507f1f77bcf86cd799439011',usuarioId:'507f1f77bcf86cd799439012',activo:true,feedType:'inmoweb',feedUrlHash:'a'.repeat(64)};
  const run={...runVersions,...prepareSyncPlan(snap,[]),_id:'507f1f77bcf86cd799439013',usuarioId:source.usuarioId,
    importSourceId:source._id,sourceIdentityHash:source.feedUrlHash,feedType:'inmoweb',status:'simulated',
    snapshotComplete:false,newSnapshotComplete:true,providerNormalizationVersion:1,snapshotDigest:snapshotDigest(snap),
    startedAt:new Date(time),expiresAt:new Date(time+1200000),actorAdminId:'admin',delegationId:'grant'};
  const env={CRM_FEED_URL_KEY_V1:crypto.randomBytes(32).toString('base64')};
  const snapshots=createProviderSnapshots({now:()=>time,SnapshotModel:db.Model,env});
  await snapshots.bind({run,usuarioId:run.usuarioId,fetched:{xml,captureId:snapshots.record({xml,usuarioId:run.usuarioId,sourceHash:run.sourceIdentityHash,fetchedAt:new Date(time).toISOString()})}});
  const delegation={actorAdminId:'admin',id:'grant',assert:async()=>{if(revoked)throw Error('revoked')}};
  const options={providerSnapshots:snapshots,now:()=>new Date(time),env,
    PropiedadModel:{find(){portfolios++;return q([])}},ImportSourceModel:{findOne:()=>q(source)},ImportSyncRunModel:{findOne:()=>q(run)}};
  const args={run,source,usuarioId:run.usuarioId};
  return {db,run,source,args,snapshots,options,delegation,initial,advance:ms=>{time=initial+ms},revoke:()=>{revoked=true},portfolios:()=>portfolios,
    review:(externalId=snap.properties[0].data.externalId,review='ficha')=>createInmowebRunReader(options).evaluate(run,run.usuarioId,source,delegation,{externalId,review}),
    normal:()=>createInmowebRunReader(options).evaluate(run,run.usuarioId,source,delegation)};
}
for(const [age,valid] of [[0,true],[300000,true],[300001,true],[1799000,true],[1800000,false],[1800001,false]]){
 test(`NEW review at ${age} ms: ${valid}`,async t=>{
   const h=await setup(t),before=structuredClone([...h.db.docs.values()]);h.advance(age);
   const dto=await h.review();assert.equal(Boolean(dto.newReviews?.length),valid);
   assert.equal(h.portfolios(),0);assert.deepEqual([...h.db.docs.values()],before);
   assert.equal(h.db.effects.inserts,1);assert.equal(h.db.effects.inits,1);
   if(valid){assert.equal(+new Date(dto.newReviewExpiresAt),h.initial+1800000);await h.review(undefined,'duplicates');assert.equal(h.portfolios(),1);}
   if(age>300000){await assert.rejects(()=>h.snapshots.get(h.args),{code:SNAPSHOT_REQUIRED});assert.equal(dto.newImportEligible,false);}
 });
}
for(const kind of ['owner','source','run','digest','version','snapshot','externalId','delegation']){
 test(`long review rejects ${kind}`,async t=>{
   const h=await setup(t);h.advance(900000);
   if(kind==='owner')h.run.usuarioId='foreign';
   if(kind==='source')h.source.feedUrlHash='b'.repeat(64);
   if(kind==='run')h.run._id='507f1f77bcf86cd799439099';
   if(kind==='digest')h.run.snapshotDigest='b'.repeat(64);
   if(kind==='version')h.run.normalizationVersion=999;
   if(kind==='snapshot')h.db.docs.values().next().value.encryptedSnapshot='corrupt';
   if(kind==='delegation')h.revoke();
   assert.equal((await h.review(kind==='externalId'?'foreign':undefined)).newReviews,undefined);
   assert.equal(h.portfolios(),0);assert.equal(h.db.effects.inserts,1);
 });
}
test('normal run keeps NEW lazy and import/freshness unchanged; review never installs an import lease',async t=>{
 const h=await setup(t);h.advance(900000);
 assert.equal((await h.normal()).newReviews,undefined);assert.equal(h.portfolios(),0);
 const dto=await h.review();assert.ok(dto.newReviews);assert.equal(dto.snapshotState,'unavailable');assert.equal(dto.newImportEligible,false);
 await assert.rejects(()=>h.snapshots.readPersisted(h.args),{code:SNAPSHOT_REQUIRED});
 await assert.rejects(()=>h.snapshots.get(h.args),{code:SNAPSHOT_REQUIRED});
 assert.equal(h.db.effects.inserts,1);
});
test('clock expiring during candidate query discards result and delegation revoked mid-read also blocks',async t=>{
 for(const revoke of [false,true]){
  const h=await setup(t);h.advance(900000);
  h.options.PropiedadModel.find=()=>{if(revoke)h.revoke();else h.advance(1800000);return q([])};
  assert.equal((await h.review(undefined,'duplicates')).newReviews,undefined);
 }
});

test('existing-property comparison is read-only through minute 30; import stays expired', async t => {
  const h=await setup(t);
  const local={...snap.properties[0].data,_id:'507f1f77bcf86cd799439014',source:'crm',
    usuarioId:h.run.usuarioId,importSourceId:h.run.importSourceId,contentRevision:5,precio:1};
  Object.assign(h.run,prepareSyncPlan(snap,[local]));
  h.options.PropiedadModel.find=()=>q([local]);
  const before=structuredClone([...h.db.docs.values()]);
  for(const age of [0,300000,300001,1200001,1799999]){
    h.advance(age);
    const dto=await h.normal();
    assert.ok(dto.comparisons?.some(row=>row.changes?.some(c=>c.field==='precio')));
    assert.equal(+new Date(dto.comparisonReviewExpiresAt),h.initial+1800000);
    if(age>300000){
      assert.equal(dto.snapshotState,'unavailable');
      assert.equal(dto.newImportEligible,false);
      await assert.rejects(()=>h.snapshots.get(h.args),{code:SNAPSHOT_REQUIRED});
    }
  }
  h.advance(1800000);
  assert.equal((await h.normal()).comparisons,undefined);
  assert.deepEqual([...h.db.docs.values()],before);
  assert.equal(h.db.effects.inserts,1);
});
test('long comparison fails closed if delegation is revoked or a run changes while reading',async t=>{
  for(const mode of ['revoked','changed','expired']){
    const h=await setup(t);
    const local={...snap.properties[0].data,_id:'507f1f77bcf86cd799439014',source:'crm',
      usuarioId:h.run.usuarioId,importSourceId:h.run.importSourceId,contentRevision:5,precio:1};
    Object.assign(h.run,prepareSyncPlan(snap,[local]));
    h.advance(600000);
    h.options.PropiedadModel.find=()=>{
      if(mode==='revoked')h.revoke();
      if(mode==='changed')h.options.ImportSyncRunModel.findOne=()=>q({...h.run,status:'completed'});
      if(mode==='expired')h.advance(1800000);
      return q([local]);
    };
    assert.equal((await h.normal()).comparisons,undefined);
  }
});

test("NEW cards remain readable after minute five without enabling import or querying the portfolio", async t => {
  const h=await setup(t);
  for(const age of [0,300001,1799999]) {
    h.advance(age);
    const dto=await h.normal();
    assert.ok(dto.results.some(row=>row.type==="NEW" && row.preview?.fotos===2));
    assert.equal(dto.newReviews,undefined);
    assert.equal(h.portfolios(),0);
    if(age>300000) assert.equal(dto.newImportEligible,false);
  }
  h.advance(1800000);
  assert.ok((await h.normal()).results.every(row=>!row.preview));
});

test('decisions use the 30-minute review window without reinstating the 5-minute import lease', async t => {
  const h=await setup(t);
  const local={...snap.properties[0].data,_id:'507f1f77bcf86cd799439014',usuarioId:h.run.usuarioId,
    source:'manual',referencia:'MANUAL-OTHER'};
  const externalId=snap.properties[0].data.externalId;
  let saved=null, duplicate=null, live=structuredClone(snap);
  h.options.PropiedadModel={find:()=>q([local]),findOne:()=>q(null)};
  h.options.DifferentDecisionModel={
    find:()=>q(saved?[saved]:[]),init:async()=>{},
    updateOne:async(filter,update)=>{saved={...filter,...update.$set};return {upsertedCount:1}},
    deleteOne:async(filter)=>{if(!saved || +filter.reviewedAt!==+saved.reviewedAt)return {deletedCount:0};saved=null;return {deletedCount:1}}
  };
  h.options.DuplicateDecisionModel={find:()=>q([]),findOne:()=>q(duplicate),init:async()=>{},
    updateOne:async(filter,update)=>{duplicate={...filter,...update.$set};return {upsertedCount:1}}};
  h.options.loadDecisionSnapshot=async()=>({snapshot:live,fetchedAt:h.options.now().toISOString()});
  const context={run:h.run,owner:h.run.usuarioId,delegation:h.delegation};
  const reader=createInmowebRunReader(h.options);
  h.advance(600000);
  const dto=await h.review(externalId,'duplicates');
  assert.equal(+new Date(dto.decisionReviewExpiresAt),h.initial+1800000);
  assert.equal(dto.newImportEligible,false);
  const candidate=dto.newReviews[0].candidates.find(c=>c.candidateId===local._id);
  assert.ok(candidate);
  const request={externalId,candidateId:local._id,evidenceHash:candidate.evidenceHash};
  live.properties[0].data.precio+=1;
  await assert.rejects(()=>reader.recordDifferent(context,request),{status:409});
  assert.equal(saved,null);
  live=structuredClone(snap);
  assert.deepEqual(await reader.recordDifferent(context,request),{ok:true});
  assert.ok(saved);
  const undo={...request,reviewedAt:saved.reviewedAt.toISOString()};
  h.advance(1799999);
  assert.deepEqual(await reader.undoDifferent(context,undo),{ok:true});
  assert.equal(saved,null);
  assert.deepEqual(await reader.recordDuplicate(context,request),{ok:true});
  assert.equal(duplicate.propiedadId,local._id);
  await assert.rejects(()=>h.snapshots.get(h.args),{code:SNAPSHOT_REQUIRED});
  h.advance(1800000);
  await assert.rejects(()=>reader.recordDifferent(context,request),{status:409});
});
