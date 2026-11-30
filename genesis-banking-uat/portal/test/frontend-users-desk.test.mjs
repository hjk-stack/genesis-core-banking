import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startWorkstationAdmissionFixture,cookiePair,loginRequest} from './helpers/workstation-admission-fixture.mjs';
import {WORKSTATION_BANK_ORIGIN} from '../src/workstation-admission.mjs';
import {FRONTEND_USERS_URL,FRONTEND_DOCUMENT_URL} from '../src/frontend-users.mjs';

// The approved checklist: "avis.land hands this over through a signed, read-only link ... The ID documents are kept in the bank's
// protected storage, visible only to bank administrators." The whole way at the bank's own desk: the refresh reads avis.land with
// the status capability of the desk's own admission, as the Withdraw window does.
let fixture;const asked=[];
const member={key:'p:desk-member',name:'Desk Fixture Member',email:'desk.member@example.test',status:'BUSINESS',registeredAt:'2026-04-01T08:00:00.000Z',
 member:{status:'active'},contact:null,accounts:[],cards:[],shops:[],
 bio:{id:'b'.repeat(32),state:'operative',missing:[],screening:'clear',decision:null,profile:null,documentTypes:{id:'id-card',address:null},scan:null,updatedAt:'2026-04-02T08:00:00.000Z',
  documents:[{kind:'id',index:0,name:'id card.pdf',contentType:'application/pdf',size:9,uploadedAt:'2026-04-02T08:00:00.000Z',version:'4'.repeat(32)}]}};
before(async()=>{fixture=await startWorkstationAdmissionFixture({services:{
 [FRONTEND_USERS_URL]:options=>{asked.push(JSON.parse(options.body));return Response.json({users:[member],next:null,total:1});},
 [FRONTEND_DOCUMENT_URL]:options=>{asked.push(JSON.parse(options.body));return new Response('%PDF desk',{headers:{'content-type':'application/pdf'}});}}});});
after(async()=>{await fixture?.close();});

test('at the bank\'s own desk the administrator refreshes the copy, finds the user, opens the document and sets the restriction',async()=>{
 const admission=await fixture.admit(),login=await fixture.request('/api/login',loginRequest(admission.cookie));
 assert.equal(login.status,200);
 const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]),csrf=JSON.parse(login.body).csrf,capability=admission.issued.value.statusCapability;
 const get=path=>fixture.request('/api/'+path,{headers:{cookie}});
 const post=(path,body)=>fixture.request('/api/'+path,{method:'POST',body:JSON.stringify(body),headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,
  'content-type':'application/json','sec-fetch-site':'same-origin','x-csrf-token':csrf,'idempotency-key':randomUUID()}});
 const started=await post('frontend-users/refresh',{});
 assert.equal(started.status,200);assert.equal(JSON.parse(started.body).running,true);
 let status;
 for(let n=0;n<200;n++){status=JSON.parse((await get('frontend-users/status')).body);if(!status.running)break;await new Promise(r=>setTimeout(r,25));}
 assert.deepEqual([status.running,status.total,status.last.users,status.last.documents,status.last.error],[false,1,1,1,null]);
 assert.equal(asked.length,2);assert.ok(asked.every(a=>a.capability===capability),'avis.land is asked with this desk\'s own admission');
 assert.deepEqual(asked[1],{capability,id:'b'.repeat(32),kind:'id',index:0,version:'4'.repeat(32)});
 const found=JSON.parse((await get('frontend-users?q=desk%20fixture')).body);
 assert.deepEqual(found.rows.map(r=>[r.key,r.status,r.controls.restriction,r.controls.maxBalance]),[['p:desk-member','BUSINESS','OPEN','2000']]);
 const file=await get('frontend-users/document?key=p%3Adesk-member&kind=id&position=0');
 assert.equal(file.status,200);assert.equal(file.body,'%PDF desk');
 assert.equal(file.headers['content-type'],'application/pdf');assert.equal(file.headers['x-content-type-options'],'nosniff');assert.equal(file.headers['cache-control'],'private, no-store');
 assert.match(file.headers['content-security-policy'],/sandbox/);assert.equal(file.headers['content-disposition'],"inline; filename*=UTF-8''id%20card.pdf");
 const saved=await post('frontend-users/controls',{key:'p:desk-member',restriction:'REVIEW',acceptedWithoutDocuments:false,limitCurrency:'EUR',maxBalance:'2000',maxTransfer:'500',maxMonth:'2000'});
 assert.equal(saved.status,200);
 const user=JSON.parse((await get('frontend-users/user?key=p%3Adesk-member')).body);
 assert.deepEqual([user.controls.restriction,Number(user.controls.maxTransfer),user.documents.map(d=>[d.kind,d.position,d.file_name])],['REVIEW',500,[['id',0,'id card.pdf']]]);
 for(const response of [started,saved,login])assert.equal(response.body.includes(capability),false,'the capability never leaves the bank');
 assert.equal((await get('frontend-users/document?key=p%3Adesk-member&kind=address&position=0')).status,404);
});
