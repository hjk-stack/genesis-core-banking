import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CryptoWithdrawals,withdrawalOperation,WITHDRAWAL_CODE_URL,WITHDRAWAL_CONFIRM_URL} from '../src/crypto-withdrawals.mjs';

// The Withdraw window's server side (src/crypto-withdrawals.mjs), AVIS and the database as fixtures. Fictional data only.
const admin={id:'withdraw-admin',admin:true},requestId='11111111-1111-4111-8111-111111111111',address='0x'+'ab'.repeat(20);
const row=(extra={})=>({request_id:requestId,actor_id:admin.id,payment_method:'CRYPTO',currency_code:'AG',network:'ETHEREUM',
 instruction:{amount:'1.5',cryptoAddress:address},message_hash:'review-hash',status:'REVIEW',...extra});
const pool=rows=>({query:async(_sql,args)=>({rows:rows.filter(r=>r.request_id===args[0])})});
const answer=(status,body)=>async()=>new Response(typeof body==='string'?body:JSON.stringify(body),{status});
const refused=(code,status)=>error=>error.code===code&&(status===undefined||error.status===status);

test('a withdrawal is named to AVIS as avis.land names it: request, coin, network, amount, address, in that order',()=>{
 const {operation,digest}=withdrawalOperation(row());
 assert.deepEqual(Object.keys(operation),['requestId','currency','network','amount','address']);
 assert.deepEqual(operation,{requestId,currency:'AG',network:'ETHEREUM',amount:'1.5',address});
 assert.equal(digest,createHash('sha256').update('{"requestId":"'+requestId+'","currency":"AG","network":"ETHEREUM","amount":"1.5","address":"'+address+'"}').digest('hex'));
 assert.equal(withdrawalOperation(row({instruction:{amount:'2.500000000000000000',cryptoAddress:address}})).operation.amount,'2.5','an amount as a person reads it');
 assert.equal(withdrawalOperation(row({instruction:{amount:'10000000000.000000000000000000',cryptoAddress:address}})).operation.amount,'10000000000');
 assert.equal(WITHDRAWAL_CODE_URL,'https://avis.land/bank/workstations/withdrawal-code');
 assert.equal(WITHDRAWAL_CONFIRM_URL,'https://avis.land/bank/workstations/withdrawal-confirm');
});

test('the code is asked and checked only for a withdrawal its person reviewed and has not sent',async()=>{
 const asked=[],fetcher=async url=>{asked.push(url);return Response.json({method:'email',expiresAt:'2026-11-28T20:00:00.000Z'});};
 for(const [rows,input] of [[[row()],{requestId:'not-a-request'}],[[],{requestId}],[[row({actor_id:'someone-else'})],{requestId}],
  [[row({status:'OUTGOING'})],{requestId}],[[row({payment_method:'BANK'})],{requestId}]]){
  await assert.rejects(new CryptoWithdrawals(pool(rows),{fetcher}).code(admin,input,'capability'),refused('PAYMENT_REQUEST_CLOSED',409));
  await assert.rejects(new CryptoWithdrawals(pool(rows),{fetcher}).confirm(admin,{...input,code:'123456'},'capability','key',async()=>assert.fail('sent')),refused('PAYMENT_REQUEST_CLOSED',409));
 }
 assert.equal(asked.length,0,'nothing is asked of AVIS');
 assert.deepEqual(await new CryptoWithdrawals(pool([row()]),{fetcher}).code(admin,{requestId},'capability'),{method:'email',expiresAt:'2026-11-28T20:00:00.000Z'});
 assert.deepEqual(asked,[WITHDRAWAL_CODE_URL]);
 assert.deepEqual(await new CryptoWithdrawals(pool([row()]),{fetcher:answer(200,{method:'authenticator'})}).code(admin,{requestId},'capability'),{method:'authenticator',expiresAt:null});
});

test('AVIS answers are said in plain words: sign in again, wait, code not accepted, or try again',async()=>{
 const code=fetcher=>new CryptoWithdrawals(pool([row()]),{fetcher}).code(admin,{requestId},'capability');
 await assert.rejects(code(answer(401,{error:'Bank admission verification required.'})),refused('CRYPTO_WITHDRAW_SIGN_IN',403));
 await assert.rejects(code(answer(429,{error:'A code was just sent. Ask again in a moment.'})),refused('CRYPTO_WITHDRAW_WAIT',429));
 await assert.rejects(code(answer(401,{error:'The code was not accepted.'})),refused('CRYPTO_WITHDRAW_CODE',422));
 await assert.rejects(code(answer(400,{error:'The withdrawal is not complete.'})),refused('CRYPTO_WITHDRAW_CODE',422));
 await assert.rejects(code(answer(503,{error:'Workstation access could not be completed.'})),refused('CRYPTO_WITHDRAW_UNAVAILABLE',503));
 await assert.rejects(code(async()=>{throw new Error('offline');}),refused('CRYPTO_WITHDRAW_UNAVAILABLE',503));
 await assert.rejects(code(answer(200,' '.repeat(9000))),refused('CRYPTO_WITHDRAW_UNAVAILABLE'),'an oversized answer is no answer');
 await assert.rejects(code(answer(200,{method:'sms'})),refused('CRYPTO_WITHDRAW_UNAVAILABLE'));
});

test('an AVIS answer is read piece by piece only to 8 KiB: a long one is cut off, never held whole',async()=>{
 // Two megabytes, a kilobyte at a time: only the first nine are read.
 let pieces=0;
 const long=new ReadableStream({pull(controller){if(++pieces>2048)return controller.close();controller.enqueue(new Uint8Array(1024).fill(32));}});
 const code=fetcher=>new CryptoWithdrawals(pool([row()]),{fetcher}).code(admin,{requestId},'capability');
 await assert.rejects(code(async()=>new Response(long)),refused('CRYPTO_WITHDRAW_UNAVAILABLE',503));
 assert.ok(pieces<=12,'reading stops at the limit');
 await assert.rejects(code(async()=>new Response(JSON.stringify({method:'authenticator'}),{headers:{'content-length':'9000'}})),refused('CRYPTO_WITHDRAW_UNAVAILABLE',503),
  'an answer that says it is larger is not read');
});

test('only the code AVIS accepted for exactly this withdrawal sends it, as the reviewed message',async()=>{
 const sent=[],invoke=async(method,input,key)=>{sent.push({method,input,key});return {current_status:'OUTGOING',chain_status:'SUBMITTED',tx_hash:'0x'+'c'.repeat(64)};};
 const {operation,digest}=withdrawalOperation(row());
 const confirm=(fetcher,code='123456')=>new CryptoWithdrawals(pool([row()]),{fetcher}).confirm(admin,{requestId,code},'capability','transfer-key',invoke);
 await assert.rejects(confirm(answer(200,{verified:true,digest}),'12345'),refused('INVALID_FIELD'));
 await assert.rejects(confirm(answer(401,{error:'The code was not accepted.'})),refused('CRYPTO_WITHDRAW_CODE',422));
 await assert.rejects(confirm(answer(200,{verified:true,digest:'0'.repeat(64)})),refused('CRYPTO_WITHDRAW_CODE'),'an answer for another withdrawal sends nothing');
 await assert.rejects(confirm(answer(200,{verified:false,digest})),refused('CRYPTO_WITHDRAW_CODE'));
 assert.equal(sent.length,0);
 let asked;
 const result=await confirm(async(url,options)=>{asked={url,body:JSON.parse(options.body)};return Response.json({verified:true,method:'authenticator',digest});});
 assert.deepEqual(asked,{url:WITHDRAWAL_CONFIRM_URL,body:{capability:'capability',operation,code:'123456'}});
 assert.deepEqual(sent,[{method:'confirmPayment',input:{requestId,messageHash:'review-hash'},key:'transfer-key'}]);
 assert.equal(result.tx_hash,'0x'+'c'.repeat(64));
});

test('the review asks the transfer engine for an external send of the chosen wallet and shows its network fee',async()=>{
 const seen=[],invoke=async(method,input,key)=>{seen.push({method,input,key});
  return {id:requestId,mode:'BLOCKCHAIN',instruction:{currency:'AG',network:'ETHEREUM',amount:'1.5',cryptoAddress:address,networkFeeMaximum:'0.000146',networkFeeCurrency:'ETH'}};};
 const review=await new CryptoWithdrawals(pool([])).review(admin,{cryptoAccount:'wallet-account',address,amount:'1.5'},'review-key',invoke);
 assert.deepEqual(seen,[{method:'preparePayment',key:'review-key',input:{method:'CRYPTO',cryptoAccount:'wallet-account',cryptoDestination:'EXTERNAL',
  cryptoAddress:address,receiverName:'Withdrawal',amount:'1.5',reference:'Withdrawal'}}]);
 assert.deepEqual(review,{requestId,currency:'AG',network:'ETHEREUM',amount:'1.5',address,fee:'0.000146',feeCurrency:'ETH',mode:'BLOCKCHAIN'});
});
