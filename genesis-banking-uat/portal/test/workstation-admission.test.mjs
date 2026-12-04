import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {WorkstationAdmission,WORKSTATION_BANK_ORIGIN,WORKSTATION_ADMISSION_SECONDS} from '../src/workstation-admission.mjs';
import {startWorkstationAdmissionFixture,handoffPath,cookiePair,navigationHeaders,loginRequest} from './helpers/workstation-admission-fixture.mjs';

let fixture;
before(async()=>{fixture=await startWorkstationAdmissionFixture();});
after(async()=>{await fixture?.close();});
const hash=value=>createHash('sha256').update(value).digest('hex');
const pathOf=value=>{const url=new URL(value);return url.pathname+url.search;};
const json=response=>JSON.parse(response.body);
const denied=response=>{assert.equal(response.status,403);assert.equal(json(response).code,'BANK_WORKSTATION_REQUIRED');};
const unauthorized=response=>{assert.equal(response.status,401);assert.equal(json(response).code,'UNAUTHORIZED');};
// Access refused, whichever way: an unauthorized session or a workstation that is no longer admitted.
const refused=response=>assert.ok([401,403].includes(response.status),'access must be refused, got '+response.status);
// The bank now serves its own sign-in page instead of a redirect to avis.land (the owner: "the bank must have its own login").
const servesSignIn=response=>{assert.equal(response.status,200);assert.match(response.headers['content-type'],/^text\/html/);assert.ok(response.body.includes('id="login-form"'),'the bank shows its own sign-in form');assert.ok(!response.body.includes('/access/start'),'no redirect to avis.land');};

test('bank hostname starts authorized login while JSON APIs, health, and other hosts remain protected',async()=>{
 const document=await fixture.request('/',{headers:navigationHeaders});
 servesSignIn(document);
 unauthorized(await fixture.request('/api/session'));
 assert.equal((await fixture.request('/healthz')).status,200);
 for(const path of ['/access/start','/access/complete?state=x&code=y',handoffPath]){
  const response=await fixture.request(path,{headers:{host:'banking.avis.exchange','x-forwarded-host':'bank.avispay.online'}});
  assert.equal(response.status,404);assert.equal(json(response).code,'NOT_FOUND');
 }
 const existing=await fixture.request('/',{headers:{host:'banking.avis.exchange',...navigationHeaders}});
 assert.equal(existing.status,200);assert.doesNotMatch(existing.body,/You are not authorized to access this platform\./);
 assert.match(existing.headers['content-security-policy'],/script-src 'self'/);
 assert.equal(fixture.authentications.length,0);
});

test('bank bootstrap keeps a distinct verifier HttpOnly and exposes only its S256 challenge',async()=>{
 const pending=await fixture.start();
 assert.equal(pending.url.origin,'https://avis.land');assert.equal(pending.url.pathname,'/bank/workstations/connect');
 assert.equal(pending.url.searchParams.get('code_challenge_method'),'S256');
 assert.equal(pending.url.searchParams.size,3);
 const verifier=pending.cookie.split('=')[1];
 assert.notEqual(verifier,pending.state);assert.notEqual(verifier,pending.codeChallenge);
 assert.equal(createHash('sha256').update(verifier).digest('base64url'),pending.codeChallenge);
 assert.ok(!pending.response.headers.location.includes(verifier));
 assert.match(pending.response.headers['set-cookie'][0],/HttpOnly; Secure; Path=\/; SameSite=Lax; Max-Age=120$/);
 assert.equal(pending.response.headers['referrer-policy'],'no-referrer');
 const row=(await fixture.pool.query('SELECT * FROM avis_core_v2.workstation_device_handoffs WHERE state_hash=$1',[hash(pending.state)])).rows[0];
 assert.equal(row.code_challenge,pending.codeChallenge);assert.equal(row.code_hash,null);
 assert.ok(!JSON.stringify(row).includes(verifier),'database pending state must not contain the verifier');
 assert.equal((await fixture.pool.query('SELECT count(*)::int AS n FROM avis_core_v2.operator_sessions')).rows[0].n,0);
});

test('dedicated service profile rejects unsigned, cross-purpose, changed-body and expired signatures',async()=>{
 const pending=await fixture.start(),raw=JSON.stringify(fixture.grant(pending));
 for(const options of [
  {authorization:''},
  {authorization:fixture.signed(raw,{header:{typ:'AVIS-POS-REQUEST+JWT'},claims:{iss:'https://avis.land/checkout',aud:'AVIS_BANK_POS_V1'},prefix:'Pos-JWS '})},
  {authorization:fixture.signed(raw,{claims:{aud:'AVIS_BANK_INDEX_V1'}})},
  {authorization:fixture.signed(raw,{claims:{exp:Math.floor(Date.now()/1000)-1}})},
  {authorization:fixture.signed(raw),body:raw+' '},
  {authorization:fixture.signed(raw,{claims:{path:'/api/services/checkout-pos/request'}})}
 ]){
  const response=await fixture.request(handoffPath,{method:'POST',headers:{authorization:options.authorization,'content-type':'application/json'},body:options.body||raw});
  assert.equal(response.status,401);
 }
 assert.equal((await fixture.pool.query('SELECT code_hash FROM avis_core_v2.workstation_device_handoffs WHERE state_hash=$1',[hash(pending.state)])).rows[0].code_hash,null);
});

test('signed handoff binds an existing bank state and a bounded non-operator grant',async()=>{
 const pending=await fixture.start();
 for(const patch of [
  {state:randomBytes(32).toString('base64url')},
  {codeChallenge:randomBytes(32).toString('base64url')},
  {expiresAt:new Date(Date.now()-1).toISOString()},
  {expiresAt:new Date(Date.now()+(WORKSTATION_ADMISSION_SECONDS+3600)*1000).toISOString()},
  {actor:'fineract:1'}, {admin:true}, {statusUrl:'https://other.invalid/'},
  {approvalId:'not-a-real-approval-id'}
 ])denied((await fixture.issue(pending,patch)).response);
 const issued=await fixture.issue(pending);assert.equal(issued.response.status,200);
 const callback=new URL(issued.redirectUrl);
 assert.equal(callback.origin,WORKSTATION_BANK_ORIGIN);assert.equal(callback.pathname,'/access/complete');
 assert.equal(callback.searchParams.get('state'),pending.state);assert.equal(callback.searchParams.size,2);
 assert.ok(!issued.redirectUrl.includes(issued.value.statusCapability));
 assert.deepEqual(Object.keys(json(issued.response)),['redirectUrl']);
 const replay=await fixture.request(handoffPath,{method:'POST',headers:{'content-type':'application/json',authorization:issued.authorization},body:issued.raw});
 assert.equal(replay.status,401,'signed service jti is atomically one-use');
});

test('a stolen signed handoff/code and fabricated public-challenge cookie cannot admit another browser',async()=>{
 const pending=await fixture.start(),issued=await fixture.issue(pending);assert.equal(issued.response.status,200);
 const path=pathOf(issued.redirectUrl);
 denied(await fixture.request(path));
 denied(await fixture.request(path,{headers:{cookie:'__Host-avis_bank_pending='+pending.codeChallenge}}));
 denied(await fixture.request(path,{headers:{cookie:'__Host-avis_bank_pending='+pending.state}}));
 denied(await fixture.request(path,{headers:{cookie:pending.cookie+'; '+pending.cookie}}));
 denied(await fixture.request(path+'&code=duplicate',{headers:{cookie:pending.cookie}}));
 const complete=await fixture.request(path,{headers:{cookie:pending.cookie}});
 assert.equal(complete.status,200);
 denied(await fixture.request(path,{headers:{cookie:pending.cookie}}));
 assert.equal((await fixture.pool.query('SELECT count(*)::int AS n FROM avis_core_v2.operator_sessions')).rows[0].n,0,'admission never creates an operator session');
});

test('concurrent callback consumption produces only one admission cookie',async()=>{
 const pending=await fixture.start(),issued=await fixture.issue(pending),path=pathOf(issued.redirectUrl);
 const results=await Promise.all([1,2].map(()=>fixture.request(path,{headers:{cookie:pending.cookie}})));
 assert.deepEqual(results.map(result=>result.status).sort(),[200,403]);
 const successes=results.filter(result=>result.status===200);
 assert.equal(successes[0].headers['set-cookie'].filter(value=>value.startsWith('__Host-avis_bank_admission=')).length,1);
});

test('redemption rejects expired pending state and revocation before completion',async()=>{
 const expired=await fixture.start(),expiredIssue=await fixture.issue(expired);
 await fixture.pool.query("UPDATE avis_core_v2.workstation_device_handoffs SET expires_at=now()-interval '1 second' WHERE state_hash=$1",[hash(expired.state)]);
 denied(await fixture.request(pathOf(expiredIssue.redirectUrl),{headers:{cookie:expired.cookie}}));
 const revoked=await fixture.start(),revokedIssue=await fixture.issue(revoked);
 fixture.statuses.set(revokedIssue.value.statusCapability,{active:false});
 denied(await fixture.request(pathOf(revokedIssue.redirectUrl),{headers:{cookie:revoked.cookie}}));
});

test('completion commits the bank origin with only a hashed script before Strict-cookie navigation',async()=>{
 const admission=await fixture.admit(),response=admission.complete;
 assert.equal(response.headers['referrer-policy'],'no-referrer');assert.match(response.headers['cache-control'],/no-store/);
 assert.ok(response.headers['set-cookie'].some(value=>/^__Host-avis_bank_admission=[A-Za-z0-9_-]{43}; HttpOnly; Secure; Path=\/; SameSite=Strict; Max-Age=/.test(value)));
 assert.ok(response.headers['set-cookie'].some(value=>value.startsWith('__Host-avis_bank_pending=;')&&value.endsWith('Max-Age=0')));
 const script=response.body.match(/<script>([^<]+)<\/script>/)?.[1];assert.match(script,/avisFinTerminalAfterAdmission/);assert.match(script,/location\.replace\(next===\'\/fin-terminal\'\?next:\'\/\'\)/);
 const digest=createHash('sha256').update(script).digest('base64');
 assert.match(response.headers['content-security-policy'],new RegExp("script-src 'sha256-"+digest.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+"'"));
 assert.ok(!response.body.includes(admission.issued.value.statusCapability));
 const page=await fixture.request('/',{headers:{cookie:admission.cookie,...navigationHeaders}});assert.equal(page.status,200);
 const session=await fixture.request('/api/session',{headers:{cookie:admission.cookie}});assert.equal(session.status,401);assert.equal(json(session).code,'UNAUTHORIZED');
});

test('only real bank password and administrator permission create a bank operator session',async()=>{
 const admission=await fixture.admit();
 for(const [username,password,status] of [['operator','wrong-password',401],['customer','fixture-password',403],['mfa-required','fixture-password',403]]){
  const response=await fixture.request('/api/login',loginRequest(admission.cookie,username,password));assert.equal(response.status,status);
 }
 const response=await fixture.request('/api/login',loginRequest(admission.cookie,'second-operator'));
 assert.equal(response.status,200);assert.equal(json(response).username,'second-operator');assert.equal(json(response).admin,true);
 const bankCookie=cookiePair(response.headers['set-cookie'][0]),combined=admission.cookie+'; '+bankCookie;
 const stored=(await fixture.pool.query('SELECT actor_id,workstation_admission_id,workstation_sha256 FROM avis_core_v2.operator_sessions WHERE token_hash=$1',[hash(bankCookie.split('=')[1])])).rows[0];
 assert.equal(stored.actor_id,'fineract:84');assert.ok(stored.workstation_admission_id);assert.equal(stored.workstation_sha256,null);
 assert.equal((await fixture.request('/api/session',{headers:{cookie:combined}})).status,200);
 assert.equal((await fixture.request('/api/session',{headers:{cookie:bankCookie}})).status,403);
 assert.equal((await fixture.request('/api/session',{headers:{cookie:combined,host:'banking.avis.exchange'}})).status,403);
 denied(await fixture.request('/api/login/mobile',loginRequest(admission.cookie)));
});

test('bank login origin/CSRF rules remain independent from the signed service exception',async()=>{
 const admission=await fixture.admit();
 const cross=await fixture.request('/api/login',loginRequest(admission.cookie,'operator','fixture-password',{origin:'https://avis.land','sec-fetch-site':'cross-site'}));
 assert.equal(cross.status,403);assert.equal(json(cross).code,'CSRF');
 const login=await fixture.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
 const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]);
 // Sign out is this bank's own same-origin request only: another site can never sign it out.
 for(const headers of [{origin:'https://avis.land','sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-origin'},{origin:WORKSTATION_BANK_ORIGIN,'sec-fetch-site':'same-site'}]){
  const refused=await fixture.request('/api/logout',{method:'POST',headers:{cookie,'content-type':'application/json',...headers},body:'{}'});
  assert.equal(refused.status,403);assert.equal(json(refused).code,'CSRF');
 }
 assert.equal((await fixture.request('/api/session',{headers:{cookie}})).status,200);
 const allowed=await fixture.request('/api/logout',{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin','x-csrf-token':json(login).csrf},body:'{}'});
 assert.equal(allowed.status,200);
 unauthorized(await fixture.request('/api/session',{headers:{cookie}}));
});

// The bank owner: "The bank must have login and log off operative" and "The sign in and out must be manually".
test('sign out ends the bank session and its sign-in at once, in whatever state they are',async()=>{
 const admission=await fixture.admit(),login=await fixture.request('/api/login',loginRequest(admission.cookie));
 const bankCookie=cookiePair(login.headers['set-cookie'][0]),cookie=admission.cookie+'; '+bankCookie;
 const signOut=headers=>fixture.request('/api/logout',{method:'POST',headers:{origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin',...headers},body:'{}'});
 const out=await signOut({cookie});assert.equal(out.status,200);
 assert.ok(out.headers['set-cookie'].some(value=>/^avis_session=;.*Max-Age=0/.test(value)));
 assert.ok(out.headers['set-cookie'].some(value=>/^__Host-avis_bank_admission=;.*Max-Age=0/.test(value)));
 const count=async(table,value)=>(await fixture.pool.query(`SELECT count(*)::int AS n FROM avis_core_v2.${table} WHERE token_hash=$1`,[hash(value.split('=')[1])])).rows[0].n;
 assert.equal(await count('workstation_device_admissions',admission.cookie),0);assert.equal(await count('operator_sessions',bankCookie),0);
 // Its next visit starts at the sign-in, never on a dark page.
 const next=await fixture.request('/',{headers:{cookie,...navigationHeaders}});
 servesSignIn(next);
 const terminal=await fixture.request('/fin-terminal',{headers:{cookie,...navigationHeaders}});
 assert.equal(terminal.status,200);assert.match(terminal.headers['content-type'],/^text\/html/);
 unauthorized(await fixture.request('/api/session',{headers:{cookie}}));
 // A sign-in without its bank session, one already ended, and a browser with nothing left sign out all the same.
 const alone=await fixture.admit();assert.equal((await signOut({cookie:alone.cookie})).status,200);
 assert.equal(await count('workstation_device_admissions',alone.cookie),0);
 const ended=await fixture.admit();
 await fixture.pool.query("UPDATE avis_core_v2.workstation_device_admissions SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[hash(ended.cookie.split('=')[1])]);
 assert.equal((await signOut({cookie:ended.cookie})).status,200);assert.equal(await count('workstation_device_admissions',ended.cookie),0);
 assert.equal((await signOut({})).status,200);
});

test('a sign-in has no timer of its own: AVIS bounds it, and its bank session lasts exactly as long',async()=>{
 const days=30,ends=new Date(Date.now()+days*86400000).toISOString(),admission=await fixture.admit({expiresAt:ends});
 const ages=values=>values.map(value=>Number(/Max-Age=(\d+)/.exec(value)?.[1]));
 const [kept]=ages(admission.complete.headers['set-cookie'].filter(value=>value.startsWith('__Host-avis_bank_admission=')));
 assert.ok(kept>days*86400-60&&kept<=days*86400,'the sign-in is kept for the time AVIS gave it');
 const login=await fixture.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
 const [lasts]=ages(login.headers['set-cookie']),bankCookie=cookiePair(login.headers['set-cookie'][0]);
 assert.ok(lasts>days*86400-60&&lasts<=days*86400,'no hour of its own on the bank session');
 const stored=(await fixture.pool.query('SELECT expires_at FROM avis_core_v2.operator_sessions WHERE token_hash=$1',[hash(bankCookie.split('=')[1])])).rows[0];
 assert.equal(new Date(stored.expires_at).toISOString(),ends);
 assert.equal((await fixture.request('/api/session',{headers:{cookie:admission.cookie+'; '+bankCookie}})).status,200);
});

test('a device-admitted session is re-checked on every request: a revoked or unreachable authority loses access',async()=>{
 const admission=await fixture.admit(),capability=admission.issued.value.statusCapability,original=fixture.statuses.get(capability);
 const login=await fixture.request('/api/login',loginRequest(admission.cookie)),cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]);
 assert.equal((await fixture.request('/api/session',{headers:{cookie}})).status,200);
 // Each request re-reads the admission behind the session: revoked or expired, or an authority that cannot be reached, loses
 // access, and access returns once it is good again. The exact refusal (unauthorized, or workstation-required) is not the point.
 for(const patch of [{active:false},{expiresAt:new Date(Date.now()-1).toISOString()}]){
  fixture.statuses.set(capability,{...original,...patch});refused(await fixture.request('/api/session',{headers:{cookie}}));
  fixture.statuses.set(capability,original);assert.equal((await fixture.request('/api/session',{headers:{cookie}})).status,200);
 }
 for(const mode of ['unavailable','oversized']){
  fixture.statusMode(mode);refused(await fixture.request('/api/session',{headers:{cookie}}));
  fixture.statusMode('normal');assert.equal((await fixture.request('/api/session',{headers:{cookie}})).status,200);
 }
 // An admission that now names another device or person drops the session at once.
 fixture.statuses.set(capability,{...original,deviceId:'dv-another-device'});refused(await fixture.request('/api/session',{headers:{cookie}}));
});

test('a new tab on the same approved device preserves its password session, another device cannot reuse it',async()=>{
 const first=await fixture.admit(),login=await fixture.request('/api/login',loginRequest(first.cookie)),bankCookie=cookiePair(login.headers['set-cookie'][0]);
 const same=await fixture.admit(Object.fromEntries(['principal','deviceId','approvalId','generation'].map(key=>[key,first.issued.value[key]])));
 assert.equal((await fixture.request('/api/session',{headers:{cookie:same.cookie+'; '+bankCookie}})).status,200);
 const other=await fixture.admit({principal:first.issued.value.principal});
 // Asked for the bank's own sign-in again (401) - never the AVIS sign-in once more in a circle - and the session it brought ends.
 const reused=await fixture.request('/api/session',{headers:{cookie:other.cookie+'; '+bankCookie}});
 assert.equal(reused.status,401);assert.equal(json(reused).code,'UNAUTHORIZED');
 assert.equal((await fixture.request('/api/session',{headers:{cookie:first.cookie+'; '+bankCookie}})).status,401);
});

test('anonymous bootstrap rate limiting stops writes and expires its bounded memory buckets',async()=>{
 let now=1000,writes=0;
 const controller=new WorkstationAdmission({query:async()=>{writes++;return {rows:[{state_hash:'test'}]};}},{now:()=>now});
 const req={socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':'different-on-every-call'}};
 for(let n=0;n<60;n++)await controller.start(req);
 await assert.rejects(controller.start(req),error=>error.code==='TOO_MANY_ATTEMPTS'&&error.status===429);assert.equal(writes,60);
 now+=60000;await controller.start(req);assert.equal(writes,61);
});

test('bootstrap cleans expired state and limits retained live pending rows',async()=>{
 const pending=await fixture.start();
 await fixture.pool.query("UPDATE avis_core_v2.workstation_device_handoffs SET expires_at=now()-interval '1 second' WHERE state_hash=$1",[hash(pending.state)]);
 await fixture.start();assert.equal((await fixture.pool.query('SELECT state_hash FROM avis_core_v2.workstation_device_handoffs WHERE state_hash=$1',[hash(pending.state)])).rows.length,0);
 const rows=Array.from({length:1000},()=>({hash:randomBytes(32).toString('hex'),challenge:randomBytes(32).toString('base64url')}));
 await fixture.pool.query(`INSERT INTO avis_core_v2.workstation_device_handoffs(state_hash,code_challenge,expires_at)
  SELECT item->>'hash',item->>'challenge',now()+interval '120 seconds' FROM jsonb_array_elements($1::jsonb) item`,[JSON.stringify(rows)]);
 const count=async()=>Number((await fixture.pool.query('SELECT count(*) AS n FROM avis_core_v2.workstation_device_handoffs')).rows[0].n),before=await count();
 denied(await fixture.request('/access/start'));assert.equal(await count(),before);
});

// The Withdraw window (src/crypto-withdrawals.mjs): crypto is withdrawn under this browser's AVIS sign-in alone, and no longer
// through "Register a payment" (the bank owner: "the existing must be deleted").
test('crypto goes out through the Withdraw window alone, under the AVIS sign-in',async()=>{
 // Its own bank, so the sign-ins of the tests above leave this one's start throttle untouched.
 const bank=await startWorkstationAdmissionFixture();
 try{
  const admission=await bank.admit(),login=await bank.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
  const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]);
  const post=(path,body)=>bank.request(path,{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin','x-csrf-token':json(login).csrf},body:JSON.stringify(body)});
  const asked=bank.serviceRequests.length;
  for(const path of ['/api/crypto/withdraw/code','/api/crypto/withdraw/confirm']){
   const response=await post(path,{requestId:randomUUID(),code:'123456'});
   assert.equal(response.status,409);assert.equal(json(response).code,'PAYMENT_REQUEST_CLOSED');
  }
  assert.ok(bank.serviceRequests.slice(asked).every(request=>request.url.endsWith('/admission-status')),'no code is asked for a withdrawal nobody reviewed');
  const old=await post('/api/payments/review',{method:'CRYPTO',cryptoAccount:randomUUID(),cryptoDestination:'EXTERNAL',cryptoAddress:'0x'+'2'.repeat(40),amount:'1'});
  assert.equal(old.status,409);assert.equal(json(old).code,'CRYPTO_WITHDRAW_ONLY');
  // A crypto request reviewed before this change is not sent through "Register a payment" either.
  const source=(await bank.pool.query('SELECT account_id FROM avis_core_v2.ledger_accounts ORDER BY account_id LIMIT 1')).rows[0].account_id,id=randomUUID();
  await bank.pool.query(`INSERT INTO avis_core_v2.asset_transfer_requests(request_id,actor_id,payment_method,source_account_id,source_user_id,currency_code,network,amount,
   instruction,message_content,message_hash,delivery_mode) VALUES($1,'fixture','CRYPTO',$2,1,'AG','ETHEREUM',1,'{}','{}',$3,'MANUAL')`,[id,source,'0'.repeat(64)]);
  try{
   const transfer=await post('/api/payments/transfer',{requestId:id,messageHash:'0'.repeat(64)});
   assert.equal(transfer.status,409);assert.equal(json(transfer).code,'CRYPTO_WITHDRAW_ONLY');
  }finally{await bank.pool.query('DELETE FROM avis_core_v2.asset_transfer_requests WHERE request_id=$1',[id]);}
  assert.equal((await post('/api/payments/crypto-receiver',{receiverUserId:'1'})).status,404);
  // A bank session with no AVIS sign-in behind it withdraws nothing.
  const other={host:'banking.avis.exchange',origin:'https://banking.avis.exchange','content-type':'application/json','sec-fetch-site':'same-origin'};
  const plain=await bank.request('/api/login',{method:'POST',headers:other,body:JSON.stringify({username:'operator',password:'fixture-password'})});
  assert.equal(plain.status,200);
  const refused=await bank.request('/api/crypto/withdraw/review',{method:'POST',headers:{...other,cookie:cookiePair(plain.headers['set-cookie'][0]),'x-csrf-token':json(plain).csrf},
   body:JSON.stringify({cryptoAccount:randomUUID(),address:'0x'+'2'.repeat(40),amount:'1'})});
  assert.equal(refused.status,403);assert.equal(json(refused).code,'CRYPTO_WITHDRAW_SIGN_IN');
 }finally{await bank.close();}
});

test('the Purchase window names its bank page for a card payment to return to; the AVIS.Land checkout names none',async()=>{
 const bank=await startWorkstationAdmissionFixture();
 try{
  const admission=await bank.admit(),login=await bank.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
  const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]);
  const start=body=>bank.request('/api/crypto/basket/start',{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin','x-csrf-token':json(login).csrf},body:JSON.stringify(body)});
  const returnOf=async response=>(await bank.pool.query('SELECT return_origin FROM avis_core_v2.crypto_basket_sessions WHERE token_hash=$1',[createHash('sha256').update(json(response).token).digest('hex')])).rows[0].return_origin;
  const window=await start({window:true}),checkout=await start({});
  assert.equal(window.status,200);assert.equal(checkout.status,200);
  assert.equal(await returnOf(window),WORKSTATION_BANK_ORIGIN);assert.equal(await returnOf(checkout),null);
  const reopen=await bank.request('/api/crypto/basket/card',{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin','x-csrf-token':json(login).csrf},body:JSON.stringify({id:'00000000-0000-4000-8000-000000000099'})});
  assert.deepEqual([reopen.status,json(reopen).code],[404,'BASKET_ORDER'],'Stripe\'s page opens again only for the buyer\'s own open card order');
 }finally{await bank.close();}
});

// The Suspense wallets (src/crypto-suspense.mjs): their own view, and the administrator's move of a booking into the client's wallet
// or its taking back, over the bank's own address - a request needs its idempotency key, and names an open booking.
test('the Suspense wallets are read, and a booking moved into the wallet or taken back by the administrator over the bank\'s own address',async()=>{
 const bank=await startWorkstationAdmissionFixture();
 try{
  const admission=await bank.admit(),login=await bank.request('/api/login',loginRequest(admission.cookie));assert.equal(login.status,200);
  const cookie=admission.cookie+'; '+cookiePair(login.headers['set-cookie'][0]);
  const held=await bank.request('/api/views/cryptosuspense',{headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'sec-fetch-site':'same-origin'}});
  assert.equal(held.status,200);assert.ok(Array.isArray(json(held).rows));
  for(const path of ['/api/crypto/suspense/release','/api/crypto/suspense/return']){
   const moved=await bank.request(path,{method:'POST',headers:{cookie,origin:WORKSTATION_BANK_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin',
    'x-csrf-token':json(login).csrf,'idempotency-key':randomUUID()},body:JSON.stringify({bookingId:'00000000-0000-4000-8000-000000000099'})});
   assert.deepEqual([moved.status,json(moved).code,json(moved).message],[404,'CRYPTO_SUSPENSE_BOOKING','This booking is no longer open in the Suspense wallet.'],path);
  }
 }finally{await bank.close();}
});
