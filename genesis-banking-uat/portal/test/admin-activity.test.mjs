import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WORKSTATION_BANK_ORIGIN} from '../src/workstation-admission.mjs';
import {activityName,activitySubject} from '../src/admin-activity.mjs';
import {startWorkstationAdmissionFixture,loginRequest,cookiePair} from './helpers/workstation-admission-fixture.mjs';
import {exampleForm} from './helpers/fin-example.mjs';
import {buildFinMessage} from '../public/fin-message.mjs';

// The Super Admin's protocol (src/admin-activity.mjs). The bank owner: "make a protocol listing into a data collector about the
// activities each user does. That data collector protocol must be accessible only to my Super-Admin access and mounted into my admin
// registrar by side of each bank admin as a popup window and pdf printer". Fictional administrators, principals and PINs.
const json=response=>JSON.parse(response.body);
const PROTOCOL='/api/services/admin-activity';
const activityHeaders={typ:'AVIS-ADMIN-ACTIVITY-REQUEST+JWT'};
const activityClaims={iss:'https://avis.land/admin/bank-activity',aud:'AVIS_BANK_ADMIN_ACTIVITY_V1',path:PROTOCOL};
// The protocol is written once the bank has answered: read again until it holds what was asked.
async function rowsOf(pool,principal,count){
 for(let i=0;i<200;i++){
  const rows=(await pool.query('SELECT * FROM avis_core_v2.admin_activity WHERE principal=$1 ORDER BY activity_id',[principal])).rows;
  if(rows.length>=count)return rows;await new Promise(resolve=>setTimeout(resolve,10));
 }
 assert.fail('the protocol holds '+count+' entries');
}

test('the actions are named in words, and only the fields that say what an action concerned are kept - never a PIN or a password',()=>{
 assert.deepEqual([activityName('/api/login'),activityName('/api/fin-terminal/incoming'),activityName('/api/fin-terminal/peers/EXAMPLE_PEER/transact'),
  activityName('/api/payments/transfer','confirmPayment'),activityName('/api/fx/quote','quoteFx'),activityName('/api/unknown/route')],
  ['Sign-in','FinTerminal · incoming transfer registered','FinTerminal · transaction executed','Payment sent','Quote fx','Unknown · route']);
 assert.deepEqual(activitySubject({password:'not-kept',pin:'135790',pin1:'135790',pin2:'246802',current:'111111',code:'123456',slot:1,
  form:{uetr:'9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',amount:'1000.00',currency:'EUR',debtorName:'Not kept'},selection:{bookingAccountId:'account-1'}}),
  {slot:1,uetr:'9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',amount:'1000.00',currency:'EUR',bookingAccountId:'account-1'});
});

test('each bank administrator\'s sign-in, actions done or refused and sign-out are written in their protocol, read by avis.land for the Super Admin alone',async()=>{
 const bank=await startWorkstationAdmissionFixture();
 try{
  // An administrator AVIS signed in, with FinTerminal access.
  const principal='portal:example-profile';
  const admission=await bank.admit({principal});
  Object.assign(bank.statuses.get(admission.issued.value.statusCapability),{name:'Example Bank Admin',finTerminal:true,owner:false,finTerminalAdministrators:[{name:'Example Bank Admin'}]});
  const wrong=await bank.request('/api/login',loginRequest(admission.cookie,'operator','wrong-password'));assert.ok(wrong.status>=400);
  const login=await bank.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
  const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]),csrf=json(login).csrf;
  const post=(path,body,headers={})=>bank.request(path,{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json',
   'sec-fetch-site':'same-origin','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID(),...headers},body:JSON.stringify(body)});
  // Done: a message checked, a PIN made. Refused: a booking no longer open, a request without its CSRF token.
  assert.equal((await post('/api/fin-terminal/validate',{form:exampleForm(),xml:buildFinMessage(exampleForm())})).status,200);
  assert.equal((await post('/api/fin-terminal/pins',{slot:1,pin:'135790'})).status,200);
  assert.equal((await post('/api/crypto/suspense/release',{bookingId:'00000000-0000-4000-8000-000000000099'})).status,404);
  assert.equal((await post('/api/crypto/suspense/return',{bookingId:'00000000-0000-4000-8000-000000000098'},{'x-csrf-token':'forged'})).status,403);
  assert.equal((await bank.request('/api/logout',{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'sec-fetch-site':'same-origin'}})).status,200);
  const rows=await rowsOf(bank.pool,principal,7);
  assert.deepEqual(rows.map(row=>[row.action,row.outcome,row.status,row.code,row.name,row.username]),[
   ['Sign-in','REFUSED',wrong.status,json(wrong).code,'Example Bank Admin','operator'],
   ['Sign-in','DONE',200,null,'Example Bank Admin','operator'],
   ['FinTerminal · XML validated','DONE',200,null,'Example Bank Admin','operator'],
   ['FinTerminal · PIN set','DONE',200,null,'Example Bank Admin','operator'],
   ['Suspense · booking moved into the client\'s wallet','REFUSED',404,'CRYPTO_SUSPENSE_BOOKING','Example Bank Admin','operator'],
   ['Suspense · booking taken back','REFUSED',403,'CSRF','Example Bank Admin','operator'],
   ['Sign-out','DONE',200,null,'Example Bank Admin','operator']]);
  // On what: the message's UETR, amount and currency; the PIN's slot - never the PIN or the password.
  assert.deepEqual(rows[2].subject,{uetr:exampleForm().uetr,amount:exampleForm().amount,currency:exampleForm().currency,messageType:exampleForm().messageType});
  assert.deepEqual([rows[3].subject,rows[4].subject],[{slot:1},{bookingId:'00000000-0000-4000-8000-000000000099'}]);
  assert.ok(!JSON.stringify(rows).includes('135790')&&!JSON.stringify(rows).includes('fixture-password')&&!JSON.stringify(rows).includes('wrong-password'));
  // Written once: never changed, never deleted.
  await assert.rejects(bank.pool.query("UPDATE avis_core_v2.admin_activity SET outcome='DONE' WHERE principal=$1",[principal]),/APPEND_ONLY_RECORD/);
  await assert.rejects(bank.pool.query('DELETE FROM avis_core_v2.admin_activity WHERE principal=$1',[principal]),/APPEND_ONLY_RECORD/);
  // Read by avis.land for the owner, signed for this purpose: that administrator's protocol, newest first, between two days.
  const read=(input,{prefix='Activity-JWS ',header=activityHeaders,claims=activityClaims,host}={})=>{const raw=JSON.stringify(input);
   return bank.request(PROTOCOL,{method:'POST',headers:{'content-type':'application/json',authorization:bank.signed(raw,{prefix,header,claims}),...(host?{host}:{})},body:raw});};
  const today=new Date().toISOString().slice(0,10),answer=await read({principal});
  assert.equal(answer.status,200);
  assert.deepEqual(json(answer).entries.map(entry=>entry.action),rows.map(row=>row.action).reverse());
  assert.deepEqual(Object.keys(json(answer).entries[0]).sort(),['action','at','code','name','outcome','path','status','subject','username']);
  assert.equal(json(await read({principal,from:today,to:today})).entries.length,7);
  assert.deepEqual(json(await read({principal,to:'2026-01-01'})).entries,[]);
  assert.deepEqual(json(await read({principal:'portal:another-profile'})).entries,[]);
  assert.equal((await read({principal,from:'yesterday'})).status,422);
  // Never with another purpose's signature, and only at the bank desk's own address.
  assert.deepEqual([(await read({principal},{prefix:'Workstation-JWS ',header:{},claims:{path:PROTOCOL}})).status,json(await read({principal},{claims:{...activityClaims,aud:'AVIS_BANK_WORKSTATION_V1'}})).code],
   [401,'ADMIN_ACTIVITY_AUTH']);
  assert.equal((await read({principal},{host:'127.0.0.1'})).status,404);
  assert.equal((await bank.request(PROTOCOL,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({principal})})).status,401);
 }finally{await bank.close();}
});
