import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {SovereignCore} from '../src/core.mjs';
import {FrontendUsers,mappedUser,FRONTEND_USERS_URL,FRONTEND_DOCUMENT_URL} from '../src/frontend-users.mjs';
import {createBankServer} from '../server.mjs';

// The approved checklist: "The bank keeps a mapped copy of every user registered in the old Quantum Banking ... avis.land hands this
// over through a signed, read-only link. Nothing in the old system changes. The "Frontend users" tile shows this copy and refreshes it
// from avis.land. The ID documents are kept in the bank's protected storage, visible only to bank administrators."
let pool,db,core,server;
const admin={id:'fineract:999',admin:true},key=()=>randomUUID();
before(async()=>{
 if(process.env.TEST_DATABASE_URL){const u=new URL(process.env.TEST_DATABASE_URL);assert.equal(u.pathname,'/avispay_ci');pool=new pg.Pool({connectionString:u.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};}
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}core=new SovereignCore(pool);
 await pool.query("INSERT INTO avis_core_v2.fx_reference_rates(currency_code,units_per_eur,source,source_date) VALUES('USD',1.1,'ECB','2026-11-27') ON CONFLICT DO NOTHING");
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(db)await db.close();else await pool.end();});

const bioId='a'.repeat(32);
const user=(n,extra={})=>({key:'p:member-'+String(n).padStart(3,'0'),name:'Fixture Member '+String(n).padStart(3,'0'),email:'member'+n+'@example.test',status:'PRIVATE',
 registeredAt:'2026-02-01T09:00:00.000Z',member:{status:'active'},contact:null,bio:null,accounts:[{number:'QB-'+n,type:'private',typeLabel:'Private account',currency:'EUR',balance:'10.00',status:'active',openedAt:'2026-02-02T09:00:00.000Z'}],cards:[],shops:[],...extra});
const rich=user(1,{status:'GOLD',name:'Anna Fixture',contact:{name:'Anna Fixture',organization:'Fixture Holdings',emails:['anna@example.test'],phones:['+10000000001'],street:'',postalCode:'',city:'Fixture City',region:'',country:'Tunisia'},
 bio:{id:bioId,state:'operative',missing:[],screening:'clear',decision:null,profile:{legalName:'Anna Fixture Person',dateOfBirth:'1980-01-01',nationality:'Austria',residenceCountry:'Tunisia'},
  documents:[{kind:'id',index:0,name:'passport.pdf',contentType:'application/pdf',size:12,uploadedAt:'2026-03-06T10:00:00.000Z',version:'1'.repeat(32)},{kind:'address',index:0,name:'bill.png',contentType:'image/png',size:8,uploadedAt:'2026-03-06T10:00:00.000Z',version:'2'.repeat(32)}],
  documentTypes:{id:'passport',address:'utility-bill'},scan:{at:'2026-03-07T10:00:00.000Z',verification:'matched',deviceVerified:true},updatedAt:'2026-03-07T10:00:00.000Z'},
 cards:[{last4:'1234',kind:'gold',kindLabel:'Gold card',state:'active',blocked:'',accountNumber:'QB-1',currency:'EUR',orderedAt:null,deliveredAt:null,number:'5100123412341234'}],
 shops:[{number:'07-01',name:'Fixture Shop',buildingName:'07 Fixture Hall',status:'active',ownShop:false,plan:{name:'Basic',period:'month',paidUntil:'2026-12-31',active:true}}],secret:'never kept'});
// avis.land's two read-only routes, answered from the list given and counted.
function avis(users,{documents={},status=200}={}){
 const calls=[];
 const fetcher=async(url,options)=>{
  const body=JSON.parse(options.body);calls.push({url,body});
  assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.equal(body.capability,'bank.signed');
  if(status!==200)return new Response(JSON.stringify({error:'Admission verification required.'}),{status});
  if(url===FRONTEND_USERS_URL){const sorted=[...users].sort((a,b)=>a.key<b.key?-1:1),start=body.after?sorted.findIndex(u=>u.key>body.after):0,page=start<0?[]:sorted.slice(start,start+2);
   return new Response(JSON.stringify({users:page,next:start>=0&&start+2<sorted.length?page.at(-1).key:null,total:sorted.length}),{headers:{'content-type':'application/json'}});}
  if(url===FRONTEND_DOCUMENT_URL){const file=documents[body.kind+':'+body.index+':'+body.version];return file?new Response(file.bytes,{headers:{'content-type':file.type}}):new Response('{"error":"Not found"}',{status:404});}
  throw Error('unexpected '+url);
 };
 return {fetcher,calls};
}
const readAll=async(fu,actor=admin)=>{await fu.refresh(actor,'bank.signed');await fu.running?.done;};

test('a user is kept field by field, as avis.land hands it over, with a card by its last four digits only',()=>{
 const kept=mappedUser(rich);
 assert.equal(kept.key,'p:member-001');assert.equal(kept.status,'GOLD');assert.equal(kept.registeredAt,'2026-02-01T09:00:00.000Z');
 assert.equal(JSON.stringify(kept).includes('5100123412341234'),false);assert.equal(JSON.stringify(kept).includes('never kept'),false);
 assert.deepEqual(kept.record.cards[0],{last4:'1234',kind:'gold',kindLabel:'Gold card',state:'active',blocked:'',accountNumber:'QB-1',currency:'EUR',orderedAt:null,deliveredAt:null});
 assert.match(kept.search,/anna fixture/);assert.match(kept.search,/fixture shop/);assert.match(kept.search,/qb-1/);
 for(const bad of [null,[],{key:'x:1'},{key:'p:'},{key:'p:has space'}])assert.equal(mappedUser(bad),null);
 assert.equal(mappedUser({...user(9),status:'EMPEROR'}).status,null);
});

test('a refresh reads every page with the administrator\'s sign-in, keeps each document once and marks a user no longer there',async()=>{
 const documents={['id:0:'+'1'.repeat(32)]:{bytes:Buffer.from('%PDF-1.7 fixture'),type:'application/pdf'},['address:0:'+'2'.repeat(32)]:{bytes:Buffer.from('PNGBYTES'),type:'image/png'}};
 const first=avis([rich,user(2),user(3),user(4),user(5)],{documents}),fu=new FrontendUsers(pool,{core,fetcher:first.fetcher});
 await readAll(fu);
 assert.deepEqual(first.calls.filter(c=>c.url===FRONTEND_USERS_URL).map(c=>c.body.after??null),[null,'p:member-002','p:member-004']);
 assert.equal(first.calls.filter(c=>c.url===FRONTEND_DOCUMENT_URL).length,2);
 const status=await fu.status(admin);
 assert.deepEqual([status.running,status.total,status.last.users,status.last.documents,status.last.error],[false,5,5,2,null]);assert.ok(status.refreshedAt);
 const document=await fu.document(admin,'p:member-001','id','0');
 assert.deepEqual([document.name,document.contentType,document.bytes.toString()],['passport.pdf','application/pdf','%PDF-1.7 fixture']);
 // Unchanged documents are not read again; a user gone from avis.land keeps its copy, marked.
 const second=avis([rich,user(2),user(3),user(4)],{documents});
 await readAll(new FrontendUsers(pool,{core,fetcher:second.fetcher}));
 assert.equal(second.calls.filter(c=>c.url===FRONTEND_DOCUMENT_URL).length,0);
 assert.equal((await pool.query("SELECT removed_at IS NOT NULL AS removed FROM avis_core_v2.frontend_users WHERE user_key='p:member-005'")).rows[0].removed,true);
 assert.equal((await fu.list(admin,{})).total,4);
 // A document replaced at avis.land is copied anew; one no longer there is no longer kept.
 const replaced={...rich,bio:{...rich.bio,documents:[{...rich.bio.documents[0],version:'3'.repeat(32)}]}};
 const third=avis([replaced,user(2),user(3),user(4)],{documents:{['id:0:'+'3'.repeat(32)]:{bytes:Buffer.from('%PDF-1.7 renewed'),type:'application/pdf'}}});
 await readAll(new FrontendUsers(pool,{core,fetcher:third.fetcher}));
 assert.equal((await fu.document(admin,'p:member-001','id','0')).bytes.toString(),'%PDF-1.7 renewed');
 await assert.rejects(fu.document(admin,'p:member-001','address','0'),/NOT_FOUND/);
 // A sign-in avis.land no longer accepts stops the read and says so.
 const refused=new FrontendUsers(pool,{core,fetcher:avis([],{status:401}).fetcher});
 await readAll(refused);
 assert.equal((await refused.status(admin)).last.error,'FRONTEND_USERS_SIGN_IN');
 await assert.rejects(fu.refresh(admin,undefined),/FRONTEND_USERS_SIGN_IN/);
 await assert.rejects(fu.refresh({...admin,customerUserId:'2'},'bank.signed'),/FORBIDDEN/);
});

test('the scroller gives fifty users at a time in the order of their names, found by any word of theirs',async()=>{
 const many=Array.from({length:120},(_,i)=>user(100+i));
 await readAll(new FrontendUsers(pool,{core,fetcher:avis([rich,...many]).fetcher}));
 const fu=new FrontendUsers(pool,{core});
 // Documents avis.land no longer has (replaced in between) stop nothing: the last copy stays until the next refresh reads the new one.
 assert.equal((await fu.status(admin)).last.error,null);
 assert.equal((await fu.document(admin,'p:member-001','id','0')).bytes.toString(),'%PDF-1.7 renewed');
 const first=await fu.list(admin,{}),second=await fu.list(admin,{after:first.next}),third=await fu.list(admin,{after:second.next});
 assert.deepEqual([first.total,first.rows.length,second.rows.length,third.rows.length,third.next],[121,50,50,21,null]);
 const names=[...first.rows,...second.rows,...third.rows].map(r=>r.name);assert.deepEqual(names,[...names].sort((a,b)=>a.toLowerCase()<b.toLowerCase()?-1:1));
 assert.equal(new Set(names).size,121);
 for(const q of ['anna','FIXTURE HOLDINGS',' Fixture City ','fixture shop','07-01','+10000000001']){const found=await fu.list(admin,{q});assert.deepEqual(found.rows.map(r=>r.key),['p:member-001'],q);}
 assert.equal((await fu.list(admin,{q:'%'})).total,0,'a wildcard is a letter like any other');
 const anna=(await fu.list(admin,{q:'anna'})).rows[0];
 assert.deepEqual(anna.controls,{restriction:'OPEN',acceptedWithoutDocuments:false,limitCurrency:'EUR',maxBalance:'2000',maxTransfer:'2000',maxMonth:'2000'});
 assert.deepEqual([anna.status,anna.bio.state,anna.bio.documents,anna.cards[0].last4,anna.shops[0].name,anna.contact.organization],['GOLD','operative',2,'1234','Fixture Shop','Fixture Holdings']);
 await assert.rejects(fu.list(admin,{after:'not-a-cursor'}),/INVALID_FIELD/);
 await assert.rejects(fu.list({...admin,customerUserId:'2'},{}),/FORBIDDEN/);
});

test('the restriction, "Accepted without documents" and the limits are the bank\'s own: a refresh never changes them',async()=>{
 const fu=new FrontendUsers(pool,{core,fetcher:avis([rich]).fetcher}),settings={key:'p:member-001',restriction:'BLOCKED_MONEY',acceptedWithoutDocuments:true,limitCurrency:'USD',maxBalance:'2200',maxTransfer:'1100',maxMonth:'2200'};
 await fu.setControls(admin,settings,key());
 await readAll(fu);
 assert.deepEqual((await fu.details(admin,'p:member-001')).controls,{restriction:'BLOCKED_MONEY',acceptedWithoutDocuments:true,limitCurrency:'USD',maxBalance:'2200.000000000000000000',
  maxTransfer:'1100.000000000000000000',maxMonth:'2200.000000000000000000',updatedBy:admin.id,updatedAt:(await fu.details(admin,'p:member-001')).controls.updatedAt});
 for(const [change,code] of [[{restriction:'SOMETIMES'},/INVALID_FIELD/],[{acceptedWithoutDocuments:'yes'},/INVALID_FIELD/],[{maxBalance:'1.000,00'},/INVALID_AMOUNT/],[{maxMonth:'-1'},/INVALID_AMOUNT/],
  [{limitCurrency:'JPY'},/INVALID_FIELD/],[{key:'p:nobody'},/NOT_FOUND/],[{key:'bad key'},/INVALID_FIELD/]])
  await assert.rejects(fu.setControls(admin,{...settings,...change},key()),code,JSON.stringify(change));
 await assert.rejects(fu.setControls({...admin,customerUserId:'2'},settings,key()),/FORBIDDEN/);
 await assert.rejects(fu.details(admin,'p:nobody'),/NOT_FOUND/);
});

test('the Frontend users are read from the bank\'s own desk only',async()=>{
 server=createBankServer({pool,secureCookies:false,authenticate:async u=>({...admin,username:u})});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'fixture'})});
 const session={cookie:login.headers.get('set-cookie')?.split(';')[0],...await login.json()};
 for(const path of ['frontend-users','frontend-users/status','frontend-users/user?key=p:member-001','frontend-users/document?key=p:member-001&kind=id&position=0']){
  const r=await fetch(base+'/api/'+path,{headers:{cookie:session.cookie}});assert.equal(r.status,403,path);
 }
 for(const path of ['frontend-users/refresh','frontend-users/controls']){
  const r=await fetch(base+'/api/'+path,{method:'POST',headers:{cookie:session.cookie,origin:base,'content-type':'application/json','x-csrf-token':session.csrf,'idempotency-key':key()},body:'{}'});
  assert.equal(r.status,403,path);
 }
});

// The deploy's check of #190: a status asked while a read ended said "finished" with the figures the read started with.
test('a status asked while a read runs says so, even when the read ends while the status is being answered',async()=>{
 let open,done;const gate=new Promise(r=>open=r),answers=avis([user(7)]);
 // avis.land answers only once the status has read the refresh's figures, and the read ends before the status has answered.
 const held={query:async(...a)=>{const result=await pool.query(...a);if(/ORDER BY started_at DESC LIMIT 1/.test(a[0])){open();await done;}return result;}};
 const fu=new FrontendUsers(held,{core,fetcher:async(url,options)=>{await gate;return answers.fetcher(url,options);}});
 await fu.refresh(admin,'bank.signed');done=fu.running.done;
 const asked=await fu.status(admin);
 assert.ok(asked.running||asked.last.users===1,'a status that says finished carries the figures of the read');
 const after=await fu.status(admin);
 assert.deepEqual([asked.running,after.running,after.last.users,after.last.documents,after.last.error],[true,false,1,0,null]);
});
