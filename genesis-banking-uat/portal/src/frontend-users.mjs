import {createHash,randomUUID} from 'node:crypto';
import {fault} from './core.mjs';

// The bank owner: "The Bank.avispay.online melts into the old system for replacement. this means the existing registration in the
// old banking user data must be taking over and then replacing the old system. But not now that movement will happen but must be
// already mapped (data collected)". The approved checklist: "The bank keeps a mapped copy of every user registered in the old
// Quantum Banking: registration and status, Contact incubator, Bio verification with its documents, accounts and balances, cards
// and shop data. avis.land hands this over through a signed, read-only link. Nothing in the old system changes. The "Frontend
// users" tile shows this copy and refreshes it from avis.land. The ID documents are kept in the bank's protected storage, visible
// only to bank administrators."
//
// The bank reads avis.land with the status capability of the administrator's own sign-in (src/workstation-admission.mjs), as the
// Withdraw window asks for its code; the capability never leaves the bank.
export const FRONTEND_USERS_URL='https://avis.land/bank/workstations/frontend-users';
export const FRONTEND_DOCUMENT_URL='https://avis.land/bank/workstations/frontend-users/document';
export const RESTRICTIONS=Object.freeze(['OPEN','REVIEW','BLOCKED_MONEY','BLOCKED_FULL']);
// "Each limit starts at 2.000 €, or the countervalue at the bank's published rate."
export const DEFAULT_LIMIT='2000';
const STATUSES=['PRIVATE','BUSINESS','VIP','GOLD','INSTITUTE'];
const PAGE_BYTES=8*1024*1024,DOCUMENT_BYTES=10*1024*1024,PAGES=200,LIST=50;
const DOCUMENT_TYPES=new Set(['application/pdf','image/jpeg','image/png','image/webp','image/heic']);
const keyPattern=/^[pe]:[\x21-\x7e]{1,298}$/,amount=/^\d{1,18}(?:\.\d{1,18})?$/;
const adminOnly=actor=>{if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const line=(value,max=200)=>typeof value==='string'||typeof value==='number'?String(value).trim().slice(0,max):'';
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const list=(value,max)=>Array.isArray(value)?value.slice(0,max):[];
const userKey=value=>{if(typeof value!=='string'||!keyPattern.test(value))fault('INVALID_FIELD','key');return value;};

// A user as avis.land hands it over, kept field by field: anything else it carried is left out.
export function mappedUser(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||typeof raw.key!=='string'||!keyPattern.test(raw.key))return null;
 const contact=raw.contact&&typeof raw.contact==='object'?{name:line(raw.contact.name,140),organization:line(raw.contact.organization,160),
  emails:list(raw.contact.emails,5).map(v=>line(v,254)).filter(Boolean),phones:list(raw.contact.phones,5).map(v=>line(v,40)).filter(Boolean),
  street:line(raw.contact.street),postalCode:line(raw.contact.postalCode,30),city:line(raw.contact.city,100),region:line(raw.contact.region,100),country:line(raw.contact.country,100)}:null;
 const b=raw.bio&&typeof raw.bio==='object'?raw.bio:null;
 const bio=b?{id:/^[0-9a-f]{32}$/.test(b.id)?b.id:'',state:line(b.state,20),missing:list(b.missing,5).map(v=>line(v,20)),screening:line(b.screening,20)||null,
  decision:b.decision&&typeof b.decision==='object'?{decision:line(b.decision.decision,10),at:date(b.decision.at),note:line(b.decision.note,300)}:null,
  profile:b.profile&&typeof b.profile==='object'?{legalName:line(b.profile.legalName,140),dateOfBirth:line(b.profile.dateOfBirth,10),nationality:line(b.profile.nationality,60),residenceCountry:line(b.profile.residenceCountry,60)}:null,
  documents:list(b.documents,12).filter(d=>d&&['id','address'].includes(d.kind)&&Number.isInteger(d.index)&&d.index>=0&&d.index<=20&&/^[0-9a-f]{32}$/.test(d.version))
   .map(d=>({kind:d.kind,index:d.index,name:line(d.name),contentType:line(d.contentType,100),size:Number.isSafeInteger(d.size)?d.size:0,uploadedAt:date(d.uploadedAt),version:d.version})),
  documentTypes:{id:line(b.documentTypes?.id,60)||null,address:line(b.documentTypes?.address,60)||null},
  scan:b.scan&&typeof b.scan==='object'?{at:date(b.scan.at),verification:line(b.scan.verification,20)||null,deviceVerified:b.scan.deviceVerified===true}:null,updatedAt:date(b.updatedAt)}:null;
 const accounts=list(raw.accounts,200).filter(a=>a&&typeof a==='object').map(a=>({number:line(a.number,40),type:line(a.type,20),typeLabel:line(a.typeLabel,40),currency:line(a.currency,3),
  balance:/^-?\d{1,18}\.\d{2}$/.test(String(a.balance))?String(a.balance):'0.00',status:line(a.status,20),openedAt:date(a.openedAt),
  ...(a.blockedFor||a.blockNote?{blockedFor:line(a.blockedFor,30),blockNote:line(a.blockNote,300)}:{})}));
 const cards=list(raw.cards,100).filter(c=>c&&typeof c==='object'&&/^\d{4}$/.test(c.last4)).map(c=>({last4:c.last4,kind:line(c.kind,30),kindLabel:line(c.kindLabel,60),state:line(c.state,20),
  blocked:line(c.blocked,30),accountNumber:line(c.accountNumber,40),currency:line(c.currency,3),orderedAt:date(c.orderedAt),deliveredAt:date(c.deliveredAt)}));
 const shops=list(raw.shops,50).filter(s=>s&&typeof s==='object').map(s=>({number:line(s.number,20),name:line(s.name,160),buildingName:line(s.buildingName,120),status:line(s.status,20),
  ownShop:s.ownShop===true,plan:s.plan&&typeof s.plan==='object'?{name:line(s.plan.name,80),period:line(s.plan.period,10),paidUntil:line(s.plan.paidUntil,30),active:s.plan.active===true}:null}));
 const email=line(raw.email,254).toLowerCase(),name=line(raw.name,140)||email||raw.key;
 const status=STATUSES.includes(raw.status)?raw.status:null;
 const record={member:raw.member&&typeof raw.member==='object'?{status:line(raw.member.status,20)}:null,contact,bio,accounts,cards,shops};
 const search=[name,email,raw.key,contact?.organization,contact?.city,contact?.country,...(contact?.phones||[]),...accounts.map(a=>a.number),...shops.flatMap(s=>[s.name,s.number])]
  .filter(Boolean).join(' ').toLowerCase().slice(0,4000);
 return {key:raw.key,name,email:email||null,status,registeredAt:date(raw.registeredAt),record,search};
}

export class FrontendUsers{
 constructor(pool,{core,fetcher=fetch}={}){this.pool=pool;this.core=core;this.fetcher=fetcher;this.running=null;}
 // avis.land's answer, read piece by piece up to its limit, as the Withdraw window reads AVIS (src/crypto-withdrawals.mjs).
 async avis(url,body,max){
  let response;
  try{response=await this.fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
   headers:{'content-type':'application/json',accept:url===FRONTEND_USERS_URL?'application/json':'*/*'},body:JSON.stringify(body)});}
  catch{fault('FRONTEND_USERS_UNAVAILABLE',null,503);}
  if(response.status===401||response.status===403)fault('FRONTEND_USERS_SIGN_IN',null,403);
  // A document replaced at avis.land since its list was read: its new version comes with the next refresh.
  if(response.status===404&&url===FRONTEND_DOCUMENT_URL)return null;
  if(!response.ok)fault('FRONTEND_USERS_UNAVAILABLE',null,503);
  if(Number(response.headers?.get('content-length'))>max)fault('FRONTEND_USERS_UNREADABLE',null,502);
  const chunks=[];let size=0;
  for await(const part of response.body??[]){size+=part.length;if(size>max)fault('FRONTEND_USERS_UNREADABLE',null,502);chunks.push(Buffer.from(part));}
  return {bytes:Buffer.concat(chunks),type:String(response.headers?.get('content-type')||'').split(';')[0].trim().toLowerCase()};
 }
 // The tile's ↻ and its opening: one refresh at a time, read in the background; the window asks how far it is (status).
 async refresh(actor,capability){
  adminOnly(actor);
  if(typeof capability!=='string'||!capability)fault('FRONTEND_USERS_SIGN_IN',null,403);
  if(this.running)return {running:true,refreshId:this.running.id};
  const id=randomUUID();
  await this.pool.query('INSERT INTO avis_core_v2.frontend_user_refreshes(refresh_id,started_by) VALUES($1,$2)',[id,String(actor.id).slice(0,180)]);
  const done=this.read(id,capability).catch(()=>{}).finally(()=>{if(this.running?.id===id)this.running=null;});
  this.running={id,done};
  return {running:true,refreshId:id};
 }
 async read(id,capability){
  let users=0,documents=0;
  try{
   const seen=[];let after='';
   for(let page=0;page<PAGES;page++){
    const {bytes}=await this.avis(FRONTEND_USERS_URL,{capability,...(after?{after}:{})},PAGE_BYTES);
    let answer;try{answer=JSON.parse(bytes.toString('utf8'));}catch{fault('FRONTEND_USERS_UNREADABLE',null,502);}
    if(!answer||!Array.isArray(answer.users))fault('FRONTEND_USERS_UNREADABLE',null,502);
    for(const raw of answer.users){
     const user=mappedUser(raw);if(!user)continue;
     await this.pool.query(`INSERT INTO avis_core_v2.frontend_users(user_key,full_name,email,status,registered_at,record,search,refreshed_at,removed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now(),NULL) ON CONFLICT(user_key) DO UPDATE SET full_name=EXCLUDED.full_name,email=EXCLUDED.email,status=EXCLUDED.status,
      registered_at=EXCLUDED.registered_at,record=EXCLUDED.record,search=EXCLUDED.search,refreshed_at=now(),removed_at=NULL`,
      [user.key,user.name,user.email,user.status,user.registeredAt,JSON.stringify(user.record),user.search]);
     seen.push(user.key);users++;
     documents+=await this.copyDocuments(user,capability);
    }
    if(typeof answer.next!=='string'||!answer.next||answer.next<=after)break;
    after=answer.next;
   }
   // A user no longer in the old bank's list keeps its copy, marked.
   await this.pool.query('UPDATE avis_core_v2.frontend_users SET removed_at=now() WHERE removed_at IS NULL AND NOT (user_key=ANY($1::text[]))',[seen]);
   await this.pool.query('UPDATE avis_core_v2.frontend_user_refreshes SET finished_at=now(),users=$2,documents=$3 WHERE refresh_id=$1',[id,users,documents]);
  }catch(error){
   await this.pool.query('UPDATE avis_core_v2.frontend_user_refreshes SET finished_at=now(),users=$2,documents=$3,error=$4 WHERE refresh_id=$1',
    [id,users,documents,String(error.code||'FRONTEND_USERS_UNAVAILABLE').slice(0,60)]);
   throw error;
  }
 }
 // The Bio verification's documents: each new version copied once; one no longer there is no longer kept.
 async copyDocuments(user,capability){
  const wanted=user.record.bio?.id?user.record.bio.documents:[],kept=(await this.pool.query('SELECT kind,position,version FROM avis_core_v2.frontend_user_documents WHERE user_key=$1',[user.key])).rows;
  let copied=0;
  for(const row of kept)if(!wanted.some(d=>d.kind===row.kind&&d.index===row.position))
   await this.pool.query('DELETE FROM avis_core_v2.frontend_user_documents WHERE user_key=$1 AND kind=$2 AND position=$3',[user.key,row.kind,row.position]);
  for(const d of wanted){
   if(kept.some(row=>row.kind===d.kind&&row.position===d.index&&row.version===d.version))continue;
   const file=await this.avis(FRONTEND_DOCUMENT_URL,{capability,id:user.record.bio.id,kind:d.kind,index:d.index,version:d.version},DOCUMENT_BYTES);
   if(!file?.bytes.length)continue;
   const {bytes,type}=file;
   const contentType=DOCUMENT_TYPES.has(type)?type:DOCUMENT_TYPES.has(d.contentType)?d.contentType:'application/octet-stream';
   await this.pool.query(`INSERT INTO avis_core_v2.frontend_user_documents(user_key,kind,position,version,file_name,content_type,content,sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_key,kind,position) DO UPDATE SET version=EXCLUDED.version,file_name=EXCLUDED.file_name,
    content_type=EXCLUDED.content_type,content=EXCLUDED.content,sha256=EXCLUDED.sha256,copied_at=now()`,
    [user.key,d.kind,d.index,d.version,d.name||d.kind+'-'+(d.index+1),contentType,bytes,sha(bytes)]);
   copied++;
  }
  return copied;
 }
 async status(actor){
  adminOnly(actor);
  // Asked before the figures are read (the deploy's check of #190): a read ending meanwhile was told finished with its first figures.
  const running=Boolean(this.running);
  const last=(await this.pool.query(`SELECT started_at,finished_at,users,documents,error FROM avis_core_v2.frontend_user_refreshes ORDER BY started_at DESC LIMIT 1`)).rows[0]||null;
  const total=(await this.pool.query('SELECT count(*)::int AS n FROM avis_core_v2.frontend_users WHERE removed_at IS NULL')).rows[0].n;
  const refreshed=(await this.pool.query('SELECT max(finished_at) AS at FROM avis_core_v2.frontend_user_refreshes WHERE finished_at IS NOT NULL AND error IS NULL')).rows[0].at;
  return {running,total,refreshedAt:refreshed||null,last};
 }
 // The scroller: fifty users at a time, in the order of their names, found by any word of theirs.
 async list(actor,{q='',after=''}={}){
  adminOnly(actor);
  const term=String(q??'').trim().toLowerCase().slice(0,100),like='%'+term.replace(/[\\%_]/g,m=>'\\'+m)+'%';
  let from=null;
  if(after){try{from=JSON.parse(Buffer.from(String(after),'base64url').toString('utf8'));}catch{}if(!Array.isArray(from)||from.length!==2||from.some(v=>typeof v!=='string'))fault('INVALID_FIELD','after');}
  const rows=(await this.pool.query(`SELECT u.user_key,u.full_name,u.email,u.status,u.registered_at,u.record,c.restriction,c.accepted_without_documents,c.limit_currency,
    c.max_balance::text,c.max_transfer::text,c.max_month::text,(SELECT count(*)::int FROM avis_core_v2.frontend_user_documents d WHERE d.user_key=u.user_key) AS documents
   FROM avis_core_v2.frontend_users u LEFT JOIN avis_core_v2.frontend_user_controls c USING(user_key)
   WHERE u.removed_at IS NULL AND ($1='' OR u.search LIKE $2 ESCAPE '\\') AND ($3::text IS NULL OR (lower(u.full_name),u.user_key)>($3,$4::text))
   ORDER BY lower(u.full_name),u.user_key LIMIT ${LIST+1}`,[term,like,from?.[0]??null,from?.[1]??null])).rows;
  const total=(await this.pool.query(`SELECT count(*)::int AS n FROM avis_core_v2.frontend_users u WHERE u.removed_at IS NULL AND ($1='' OR u.search LIKE $2 ESCAPE '\\')`,[term,like])).rows[0].n;
  const page=rows.slice(0,LIST),last=page.at(-1);
  return {total,rows:page.map(view),next:rows.length>LIST?Buffer.from(JSON.stringify([last.full_name.toLowerCase(),last.user_key])).toString('base64url'):null};
 }
 async details(actor,key){
  adminOnly(actor);
  const row=(await this.pool.query(`SELECT u.user_key,u.full_name,u.email,u.status,u.registered_at,u.record,c.restriction,c.accepted_without_documents,c.limit_currency,
    c.max_balance::text,c.max_transfer::text,c.max_month::text,c.updated_by,c.updated_at,u.refreshed_at,u.removed_at
   FROM avis_core_v2.frontend_users u LEFT JOIN avis_core_v2.frontend_user_controls c USING(user_key) WHERE u.user_key=$1`,[userKey(key)])).rows[0];
  if(!row)fault('NOT_FOUND','key',404);
  const documents=(await this.pool.query(`SELECT kind,position,file_name,content_type,octet_length(content)::int AS size,copied_at
   FROM avis_core_v2.frontend_user_documents WHERE user_key=$1 ORDER BY kind DESC,position`,[row.user_key])).rows;
  return {...view(row),refreshedAt:row.refreshed_at,removedAt:row.removed_at,documents};
 }
 async document(actor,key,kind,position){
  adminOnly(actor);
  if(!['id','address'].includes(kind)||!/^\d{1,2}$/.test(String(position)))fault('NOT_FOUND',null,404);
  const row=(await this.pool.query('SELECT file_name,content_type,content FROM avis_core_v2.frontend_user_documents WHERE user_key=$1 AND kind=$2 AND position=$3',[userKey(key),kind,Number(position)])).rows[0];
  if(!row)fault('NOT_FOUND',null,404);
  return {name:row.file_name,contentType:row.content_type,bytes:Buffer.from(row.content)};
 }
 // The restriction, "Accepted without documents" and the limits: the bank's own settings for a user, kept apart from the copy.
 async setControls(actor,input,idempotencyKey){
  adminOnly(actor);
  const key=userKey(input?.key);
  if(!RESTRICTIONS.includes(input.restriction))fault('INVALID_FIELD','restriction');
  if(typeof input.acceptedWithoutDocuments!=='boolean')fault('INVALID_FIELD','acceptedWithoutDocuments');
  const currency=String(input.limitCurrency||'');
  for(const field of ['maxBalance','maxTransfer','maxMonth'])if(!amount.test(String(input[field]??'')))fault('INVALID_AMOUNT',field);
  return this.core.operation(actor,'SET_FRONTEND_USER_CONTROLS',input,idempotencyKey,async db=>{
   if(!(await db.query('SELECT 1 FROM avis_core_v2.frontend_users WHERE user_key=$1',[key])).rows.length)fault('NOT_FOUND','key',404);
   // A limit in another currency than the euro is kept where the bank publishes a rate for it.
   if(currency!=='EUR'&&!(await db.query('SELECT 1 FROM avis_core_v2.fx_reference_rates WHERE currency_code=$1',[currency])).rows.length)fault('INVALID_FIELD','limitCurrency');
   await db.query(`INSERT INTO avis_core_v2.frontend_user_controls(user_key,restriction,accepted_without_documents,limit_currency,max_balance,max_transfer,max_month,updated_by,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()) ON CONFLICT(user_key) DO UPDATE SET restriction=EXCLUDED.restriction,accepted_without_documents=EXCLUDED.accepted_without_documents,
    limit_currency=EXCLUDED.limit_currency,max_balance=EXCLUDED.max_balance,max_transfer=EXCLUDED.max_transfer,max_month=EXCLUDED.max_month,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    [key,input.restriction,input.acceptedWithoutDocuments,currency,input.maxBalance,input.maxTransfer,input.maxMonth,String(actor.id).slice(0,180)]);
   return {id:key,key,restriction:input.restriction};
  });
 }
}
// A row of the scroller: the copy, and the bank's settings or their defaults.
function view(row){
 const r=row.record||{};
 return {key:row.user_key,name:row.full_name,email:row.email,status:row.status,registeredAt:row.registered_at,member:r.member||null,contact:r.contact||null,
  bio:r.bio?{state:r.bio.state,missing:r.bio.missing,screening:r.bio.screening,decision:r.bio.decision,profile:r.bio.profile,documentTypes:r.bio.documentTypes,scan:r.bio.scan,documents:r.bio.documents?.length||0}:null,
  accounts:r.accounts||[],cards:r.cards||[],shops:r.shops||[],documents:row.documents??undefined,
  controls:{restriction:row.restriction||'OPEN',acceptedWithoutDocuments:row.accepted_without_documents===true,limitCurrency:row.limit_currency||'EUR',
   maxBalance:row.max_balance??DEFAULT_LIMIT,maxTransfer:row.max_transfer??DEFAULT_LIMIT,maxMonth:row.max_month??DEFAULT_LIMIT,
   ...(row.updated_by?{updatedBy:row.updated_by,updatedAt:row.updated_at}:{})}};
}
