import {createHash} from 'node:crypto';
import {fault} from './core.mjs';

// The Withdraw window (the bank owner's CRYPTO_PLATFORM_Section.pdf, the sending-out cards: Payment data, Beneficiary, Amount,
// Verification code). The bank owner: "instead for sending crypto is opening a code mismatch window with not functional details
// ... the existing must be deleted", and for its code: "This is normally the google authenticator or the email code".
// A withdrawal is reviewed by the existing transfer engine (preparePayment) and sent (confirmPayment) only once AVIS has checked
// the person's code for exactly that withdrawal - its coin, network, amount and address. The bank asks AVIS with the status
// capability of this browser's AVIS sign-in (src/workstation-admission.mjs), which never leaves the bank.
export const WITHDRAWAL_CODE_URL='https://avis.land/bank/workstations/withdrawal-code';
export const WITHDRAWAL_CONFIRM_URL='https://avis.land/bank/workstations/withdrawal-confirm';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An amount as a person reads it: the engine's 2.500000000000000000 is 2.5.
const plain=value=>{const text=String(value??'');return text.includes('.')?text.replace(/0+$/,'').replace(/\.$/,''):text;};

// What AVIS checks the code for: the same fields, in the same order, as avis.land's withdrawalOperation (bank-email-access.mjs).
export function withdrawalOperation(row){
 const operation={requestId:String(row.request_id),currency:String(row.currency_code),network:String(row.network),
  amount:plain(row.instruction?.amount),address:String(row.instruction?.cryptoAddress??'')};
 return {operation,digest:createHash('sha256').update(JSON.stringify(operation)).digest('hex')};
}

export class CryptoWithdrawals {
 constructor(pool,{fetcher=fetch}={}){this.pool=pool;this.fetcher=fetcher;}

 // AVIS's answer, read piece by piece to at most 8 KiB as the admission status is (workstation-admission.mjs), so a longer one is
 // never held whole: its sign-in refusal, a wait, a code not accepted, or none.
 async avis(url,body){
  let response,answer=null;
  try{response=await this.fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
   headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body)});}
  catch{fault('CRYPTO_WITHDRAW_UNAVAILABLE',null,503);}
  try{
   if(Number(response.headers?.get('content-length'))>8192)throw Error('too long');
   const chunks=[];let size=0;
   for await(const part of response.body??[]){size+=part.length;if(size>8192)throw Error('too long');chunks.push(Buffer.from(part));}
   answer=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{answer=null;}
  if(response.ok&&answer&&typeof answer==='object')return answer;
  if(response.status===401&&/admission verification/i.test(String(answer?.error||'')))fault('CRYPTO_WITHDRAW_SIGN_IN',null,403);
  if(response.status===429)fault('CRYPTO_WITHDRAW_WAIT','code',429);
  if([400,401].includes(response.status))fault('CRYPTO_WITHDRAW_CODE','code',422);
  fault('CRYPTO_WITHDRAW_UNAVAILABLE',null,503);
 }

 // A withdrawal this person reviewed and has not sent: the code is asked and checked for it alone.
 async reviewed(actor,requestId){
  if(!uuid.test(String(requestId||'')))fault('PAYMENT_REQUEST_CLOSED','requestId',409);
  const row=(await this.pool.query(`SELECT request_id,actor_id,payment_method,currency_code,network,instruction,message_hash,status
   FROM avis_core_v2.asset_transfer_requests WHERE request_id=$1`,[requestId])).rows[0];
  if(!row||row.payment_method!=='CRYPTO'||String(row.actor_id)!==String(actor.id)||row.status!=='REVIEW')fault('PAYMENT_REQUEST_CLOSED','requestId',409);
  return row;
 }

 // Payment data, Beneficiary and Amount: the engine's review (approved coin and network, balances, the network fee), nothing booked.
 async review(actor,input,key,invoke){
  const review=await invoke('preparePayment',{method:'CRYPTO',cryptoAccount:input?.cryptoAccount,cryptoDestination:'EXTERNAL',
   cryptoAddress:input?.address,receiverName:'Withdrawal',amount:input?.amount,reference:'Withdrawal'},key);
  const i=review.instruction||{};
  return {requestId:review.id,currency:i.currency,network:i.network,amount:plain(i.amount),address:i.cryptoAddress,
   fee:i.networkFeeMaximum??null,feeCurrency:i.networkFeeCurrency??null,mode:review.mode};
 }

 // "Send code": AVIS emails a code for this withdrawal, or answers that the person's authenticator gives it.
 async code(actor,input,capability){
  const {operation}=withdrawalOperation(await this.reviewed(actor,input?.requestId));
  const answer=await this.avis(WITHDRAWAL_CODE_URL,{capability,operation});
  if(!['authenticator','email'].includes(answer.method))fault('CRYPTO_WITHDRAW_UNAVAILABLE',null,503);
  return {method:answer.method,expiresAt:answer.method==='email'?answer.expiresAt??null:null};
 }

 // The code AVIS accepted for exactly this withdrawal sends it - once, as the engine's transfer of the reviewed message.
 async confirm(actor,input,capability,key,invoke){
  const row=await this.reviewed(actor,input?.requestId),{operation,digest}=withdrawalOperation(row),code=String(input?.code??'').trim();
  if(!/^\d{6}$/.test(code))fault('INVALID_FIELD','code');
  const answer=await this.avis(WITHDRAWAL_CONFIRM_URL,{capability,operation,code});
  if(answer.verified!==true||answer.digest!==digest)fault('CRYPTO_WITHDRAW_CODE','code',422);
  return invoke('confirmPayment',{requestId:row.request_id,messageHash:row.message_hash},key);
 }
}
