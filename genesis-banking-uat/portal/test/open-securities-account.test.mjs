import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {SecuritiesPortfolio} from '../src/securities-portfolio.mjs';
import {createBankServer} from '../server.mjs';

// The bank owner: Open account → Currency "Securities" with "Quality selector (Stock,Bonds, Futures, CDs, Commodity others) short
// description, ID, ISIN/Cusip, counted units, issuing pice, denomination, market price total, price". The holding goes into the
// holder's Securities portfolio, with the total worked out by the bank.
let pool,db,core,server;
const admin={id:'fineract:999',admin:true},key=()=>randomUUID();
before(async()=>{
 if(process.env.TEST_DATABASE_URL){const u=new URL(process.env.TEST_DATABASE_URL);assert.equal(u.pathname,'/avispay_ci');pool=new pg.Pool({connectionString:u.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};}
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}core=new SecuritiesPortfolio(pool);
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(db)await db.close();else await pool.end();});
const bond={quality:'BONDS',description:'Fixture green bond 2031',identifier:'FGB-2031',isinCusip:'US0378331005',quantity:'10',denomination:'1000',currency:'EUR',issuingPrice:'100',marketPrice:'98.5'};
const holding=async(user,name)=>(await core.list(admin,'securitypositions')).find(p=>String(p.user_id)===String(user)&&p.name===name);
const count=async()=>(await pool.query('SELECT (SELECT count(*) FROM avis_core_v2.portfolio_positions)::int AS positions,(SELECT count(*) FROM avis_core_v2.portfolio_securities)::int AS securities')).rows[0];

test('a Personal holder\'s securities account holds the bond priced in % of its denomination, its total worked out by the bank',async()=>{
 const input={accountType:'PERSONAL',userId:'2',securities:bond},replay=key();
 const opened=await core.openAccount(admin,input,replay);
 assert.deepEqual(await core.openAccount(admin,input,replay),opened,'the same request opens once');
 assert.equal(opened.userId,'2');assert.equal(opened.total,'9850.000000000000000000');
 assert.equal(opened.accounts[0].currency,'Securities');assert.match(opened.accounts[0].abiqIban,/^TN\d{2}AVIP000579/,'the holder\'s Portfolio Account');
 const p=await holding(2,bond.description);
 assert.equal(p.short_name,'FGB-2031');assert.equal(p.kind,'bond');assert.equal(p.quote_basis,'PERCENT');assert.equal(p.isin,'US0378331005');
 assert.equal(Number(p.quantity),10);assert.equal(Number(p.issuing_price),100);assert.equal(Number(p.market_price),98.5);assert.equal(Number(p.denomination),1000);
 assert.equal(p.register_terms.assetClass,'bond');assert.equal(p.portfolio_abiq_iban,opened.accounts[0].abiqIban);
 const movement=(await pool.query('SELECT reference,actor_id FROM avis_core_v2.portfolio_movements WHERE position_id=$1',[p.position_id])).rows;
 assert.deepEqual(movement,[{reference:'Open account · Securities · FGB-2031',actor_id:admin.id}]);
});

test('the same ISIN is the security already registered; each Quality keeps its type and converter asset class',async()=>{
 const before=await count();
 const linked=await core.openAccount(admin,{accountType:'BUSINESS',userId:'1',securities:{...bond,quantity:'3'}},key());
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM avis_core_v2.portfolio_securities WHERE isin=$1',[bond.isinCusip])).rows[0].n,1);
 assert.equal(linked.total,'2955.000000000000000000');assert.ok(linked.bookingId,'an institution\'s holding is booked in the Treasury register');
 assert.equal((await pool.query('SELECT source_reference FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[linked.bookingId])).rows[0].source_reference,'FGB-2031');
 for(const [quality,kind,assetClass,basis,total] of [['STOCK','share','corporate-stock','UNIT','250.000000000000000000'],['FUTURES','other','future','UNIT','250.000000000000000000'],
  ['CDS','cd','cds','PERCENT','2500.000000000000000000'],['COMMODITY','other','commodity','UNIT','250.000000000000000000'],['OTHERS','other','','UNIT','250.000000000000000000']]){
  const description='Fixture '+quality.toLowerCase();
  const opened=await core.openAccount(admin,{accountType:'PERSONAL',userId:'2',securities:{quality,description,identifier:'ID-'+quality,quantity:'10',denomination:'1000',currency:'USD',issuingPrice:'25',marketPrice:'25'}},key());
  const p=await holding(2,description);
  assert.deepEqual([p.kind,p.register_terms.assetClass,p.quote_basis,p.currency_code,opened.total],[kind,assetClass,basis,'USD',total],quality);
 }
 assert.equal((await count()).positions,before.positions+6);
});

test('a securities account needs a registered Personal or Business holder and every field right, and writes nothing otherwise',async()=>{
 const before=await count();
 const refused=async(input,code,field)=>{
  const error=await core.openAccount(admin,input,key()).then(()=>null,e=>e);
  assert.ok(error,code+' '+field);assert.equal(error.code,code);assert.equal(error.field,field);
 };
 const personal=securities=>({accountType:'PERSONAL',userId:'2',securities:{...bond,description:'Refused fixture',identifier:'REFUSED',isinCusip:'',...securities}});
 await refused(personal({quality:''}),'INVALID_FIELD','quality');
 await refused({...personal({}),accountType:'COMMON'},'INVALID_FIELD','holderUserId');
 await refused({...personal({}),userId:'1'},'ACCOUNT_HOLDER_NOT_FOUND','holderUserId');
 await refused(personal({isinCusip:'US0378331004'}),'INVALID_FIELD','isinCusip');
 await refused(personal({isinCusip:'12345'}),'INVALID_FIELD','isinCusip');
 await refused(personal({currency:'XYZ'}),'INVALID_FIELD','priceCurrency');
 await refused(personal({description:''}),'INVALID_FIELD','description');
 await refused(personal({identifier:''}),'INVALID_FIELD','identifier');
 await refused(personal({quantity:'1,5'}),'INVALID_AMOUNT','quantity');
 await assert.rejects(core.openAccount({...admin,customerUserId:'2'},personal({}),key()),/FORBIDDEN/);
 assert.deepEqual(await count(),before);
});

test('a securities account is opened from the bank\'s own desk only, as the Treasury register is saved',async()=>{
 server=createBankServer({pool,secureCookies:false,authenticate:async u=>({...admin,username:u})});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'fixture'})});
 const session={cookie:login.headers.get('set-cookie')?.split(';')[0],...await login.json()};
 const open=body=>fetch(base+'/api/accounts/open',{method:'POST',headers:{cookie:session.cookie,origin:base,'content-type':'application/json','x-csrf-token':session.csrf,'idempotency-key':key()},body:JSON.stringify(body)});
 const before=await count(),refused=await open({accountType:'PERSONAL',userId:'2',securities:{...bond,description:'Desk fixture',identifier:'DESK',isinCusip:''}});
 assert.equal(refused.status,403);assert.equal((await refused.json()).code,'FORBIDDEN');assert.deepEqual(await count(),before);
 const currency=await open({accountType:'PERSONAL',userId:'2',currencies:['CHF']});
 assert.equal(currency.status,200,'a currency account opens as before');
});
