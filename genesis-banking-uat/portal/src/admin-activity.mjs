import {fault} from './core.mjs';

// The Super Admin's protocol of each bank administrator's activities. The bank owner: "make a protocol listing into a data collector
// about the activities each user does. That data collector protocol must be accessible only to my Super-Admin access and mounted into
// my admin registrar by side of each bank admin as a popup window and pdf printer". Every sign-in and every action an administrator
// sends to the bank, done or refused, is written once (migration 074): when, who - AVIS's principal and name for the sign-in, the
// bank's user name -, what, on what, and how it ended. avis.land's register reads it for the owner alone, signed
// (POST /api/services/admin-activity, src/checkout-pos-auth.mjs ADMIN_ACTIVITY).

// What a route does, in words: by its path - the same whether the bank did it or refused it before running it -, else by the
// operation it runs (confirmPayment: "Confirm payment"), else by its path's words.
const PATHS=new Map([
 ['/api/login','Sign-in'],['/api/logout','Sign-out'],
 ['/api/fin-terminal/drafts','FinTerminal · draft saved'],['/api/fin-terminal/validate','FinTerminal · XML validated'],
 ['/api/fin-terminal/incoming','FinTerminal · incoming transfer registered'],['/api/fin-terminal/mode','FinTerminal · ROBOTIC STP / MANUAL INTERVENTION'],
 ['/api/fin-terminal/pins','FinTerminal · PIN set'],['/api/fin-terminal/four-eyes','FinTerminal · 4-Eyes switched'],
 ['/api/fin-terminal/converter','FinTerminal · converter route set'],['/api/fin-terminal/peers','FinTerminal · Peer Server registered'],
 ['/api/fin-terminal/listener','FinTerminal · Port 8443'],
 ['/api/crypto/suspense/release','Suspense · booking moved into the client\'s wallet'],['/api/crypto/suspense/return','Suspense · booking taken back'],
 ['/api/crypto/suspense/wallets','Suspense · currency added'],['/api/payments/review','Payment prepared'],['/api/payments/transfer','Payment sent'],
 ['/api/crypto/trading/delegate-wallet','Robot · coins allocated'],['/api/crypto/trading/revoke-wallet','Robot · allocation released'],
 ['/api/crypto/wallet/visibility','Crypto · wallet card shown or removed'],['/api/crypto/activate','Crypto · currency activated']]);
const PATTERNS=[
 [/^\/api\/fin-terminal\/drafts\/[0-9a-f-]{36}$/,'FinTerminal · draft'],
 [/^\/api\/fin-terminal\/peers\/[A-Z0-9_]{1,35}\/messages$/,'FinTerminal · message to the Peer Server'],
 [/^\/api\/fin-terminal\/peers\/[A-Z0-9_]{1,35}\/transfers$/,'FinTerminal · Cash Wire dispatched'],
 [/^\/api\/fin-terminal\/peers\/[A-Z0-9_]{1,35}\/transact$/,'FinTerminal · transaction executed'],
 [/^\/api\/fin-terminal\/peers\/[A-Z0-9_]{1,35}\/addresses\/remove$/,'FinTerminal · whitelisted IP removed'],
 [/^\/api\/fin-terminal\/peers\/[A-Z0-9_]{1,35}\/addresses$/,'FinTerminal · whitelisted IP added']];
const capital=text=>text.charAt(0).toUpperCase()+text.slice(1);
export function activityName(path,operation=null){
 if(PATHS.has(path))return PATHS.get(path);
 for(const [pattern,name] of PATTERNS)if(pattern.test(path))return name;
 if(operation)return capital(String(operation).replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase());
 return capital(String(path).replace(/^\/api\//,'').split('/').filter(Boolean).join(' · '));
}

// On what: only these fields of the request, read where the bank's pages put them - never a PIN, a password, a code or a key.
const SUBJECT=['uetr','amount','currency','messageType','direction','accountId','bookingId','userId','assetId','network','quantity',
 'cryptoAccount','receiverUserId','draftId','requestId','profileId','reference','bookingAccountId','nostroAccountId','tokenWalletId',
 'cashAccountId','delegationId','visible','enabled','minutes','slot','on','method','fiat','asset','address'];
export function activitySubject(body){
 const subject={};
 for(const part of [body,body?.form,body?.selection])if(part&&typeof part==='object'&&!Array.isArray(part))
  for(const name of SUBJECT){
   const value=part[name];if(subject[name]!==undefined||value==null||value==='')continue;
   if(typeof value==='string')subject[name]=value.slice(0,140);else if(typeof value==='number'||typeof value==='boolean')subject[name]=value;
  }
 return subject;
}

const bounded=(value,max)=>typeof value==='string'&&value.trim()?value.trim().slice(0,max):null;
// One activity, as it ended: done (the bank answered 2xx/3xx) or refused, with the bank's code for it.
export async function recordActivity(db,{who,path,operation=null,body={},status,code=null}){
 await db.query(`INSERT INTO avis_core_v2.admin_activity(principal,name,username,actor_id,action,path,subject,outcome,status,code)
  VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
  [bounded(who?.principal,300),bounded(who?.name,80),bounded(who?.username,100),bounded(who?.actorId,200),activityName(path,operation).slice(0,120),
   String(path).slice(0,300),JSON.stringify(activitySubject(body)),status<400?'DONE':'REFUSED',status,status<400?null:bounded(code,80)]);
}

// An administrator's protocol, newest first: of AVIS's principal for them, between two days (both included) when given.
const DAY=/^\d{4}-\d{2}-\d{2}$/;
export async function activityProtocol(db,input){
 const principal=bounded(input?.principal,300);if(!principal)fault('INVALID_FIELD','principal');
 for(const field of ['from','to'])if(input[field]!=null&&input[field]!==''&&(!DAY.test(input[field])||Number.isNaN(Date.parse(input[field]))))fault('INVALID_FIELD',field);
 const limit=Number.isSafeInteger(input.limit)&&input.limit>0?Math.min(input.limit,5000):2000;
 return (await db.query(`SELECT at,name,username,action,path,subject,outcome,status,code FROM avis_core_v2.admin_activity
  WHERE principal=$1 AND ($2::date IS NULL OR at>=$2::date) AND ($3::date IS NULL OR at<$3::date+1)
  ORDER BY at DESC,activity_id DESC LIMIT $4`,[principal,input.from||null,input.to||null,limit])).rows
  .map(row=>({at:new Date(row.at).toISOString(),name:row.name,username:row.username,action:row.action,path:row.path,subject:row.subject,
   outcome:row.outcome,status:Number(row.status),code:row.code}));
}
