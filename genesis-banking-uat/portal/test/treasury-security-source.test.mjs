import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {CryptoWorkspace} from '../src/crypto-workspace.mjs';
import {CustomerAccess} from '../src/customer-access.mjs';
import {createBankServer} from '../server.mjs';

let db,pool,core,server,first;
const admin={id:'treasury-source-fixture',admin:true};
const env={AVIS_WALLET_ENCRYPTION_KEY:'isolated-treasury-source-wallet-key-2026'};
const key=()=>randomUUID();
before(async()=>{
 if(process.env.TEST_DATABASE_URL){
  assert.equal(new URL(process.env.TEST_DATABASE_URL).pathname,'/avispay_ci');
  pool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');
 }else{
  db=new PGlite();pool={query:(...args)=>db.query(...args),connect:async()=>({query:(...args)=>db.query(...args),exec:sql=>db.exec(sql),release(){}})};
 }
 const connection=await pool.connect();try{await migrate(connection);}finally{connection.release();}
 core=new CryptoWorkspace(pool,{secretEnv:env,chain:{inspectAsset:async()=>({decimals:18})}});
});
after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));if(db)await db.close();else await pool.end();});

async function source(extra={}){
 const row={owner:'1',assetClass:'SECURITY',assetCode:'SOURCE-'+key(),name:'Recorded institution security',isin:null,
  quantity:'100',destination:'TREASURY_PORTFOLIO',reference:'source-'+key(),...extra};
 return (await pool.query(`INSERT INTO avis_core_v2.treasury_opening_positions
  (source_system,source_reference,owner_user_id,asset_class,asset_code,asset_name,isin,quantity,destination,booking_reference,booked_by)
  VALUES('ISOLATED_SOURCE_FIXTURE',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
  [row.reference,row.owner,row.assetClass,row.assetCode,row.name,row.isin,row.quantity,row.destination,key(),admin.id])).rows[0];
}
async function security(extra={}){
 return core.addSecurity(admin,{name:'Registered source '+key(),shortName:'SOURCE',currency:'CHF',denomination:'1',quoteBasis:'UNIT',kind:'share',...extra},key());
}
const register=(booking,securityId,extra={},idempotencyKey=key())=>core.registerTreasurySecuritySource(admin,
 {bookingId:booking.booking_id,securityId,issuingPrice:'1.5',marketPrice:'2.5',...extra},idempotencyKey);
const position=async id=>(await pool.query('SELECT * FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[id])).rows[0];
async function financialState(){
 const tables={ledger_accounts:'account_id',ledger_journals:'journal_id',ledger_entries:'entry_id',user_deposit_addresses:'address_id',crypto_wallet_keys:'address_id'};
 return Object.fromEntries(await Promise.all(Object.entries(tables).map(async([table,order])=>[table,(await pool.query('SELECT * FROM avis_core_v2.'+table+' ORDER BY '+order)).rows])));
}

test('source-link migration creates no inventory or Treasury entries',async()=>{
 assert.equal((await pool.query('SELECT * FROM avis_core_v2.portfolio_positions')).rows.length,0);
 assert.equal((await pool.query('SELECT * FROM avis_core_v2.treasury_opening_positions')).rows.length,0);
});

test('registering recorded Treasury inventory once preserves the original source and all wallet and ledger data',async()=>{
 const booking=await source({reference:'original-source-'+key()}),registered=await security();
 const before=await financialState(),requestKey=key();
 const result=await register(booking,registered.id,{quantity:'999',userId:'2'},requestKey);
 assert.equal(result.created,true);assert.equal(result.id,result.positionId);
 assert.equal(result.bookingId,booking.booking_id);assert.equal(result.securityId,registered.id);
 assert.equal(result.quantity,'100.000000000000000000');
 assert.equal(result.sourceReference,booking.source_reference);
 const row=await position(result.id);
 assert.equal(String(row.user_id),'1');assert.equal(row.treasury_booking_id,booking.booking_id);
 assert.equal(row.issuing_price,'1.500000000000000000');assert.equal(row.market_price,'2.500000000000000000');
 assert.equal(row.reserved_quantity,'0.000000000000000000');
 assert.deepEqual(await register(booking,registered.id,{quantity:'999',userId:'2'},requestKey),result);
 const repeated=await register(booking,registered.id,{issuingPrice:'90',marketPrice:'99'});
 assert.equal(repeated.id,result.id);assert.equal(repeated.created,false);
 assert.deepEqual(await position(result.id),row,'a new request key cannot reset the linked position');
 const movements=(await pool.query('SELECT * FROM avis_core_v2.portfolio_movements WHERE position_id=$1',[result.id])).rows;
 assert.equal(movements.length,1);assert.equal(movements[0].reference,booking.source_reference);
 assert.equal(movements[0].quantity_delta,'100.000000000000000000');
 assert.deepEqual((await pool.query('SELECT * FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[booking.booking_id])).rows[0],booking);
 assert.deepEqual(await financialState(),before);
 const view=(await core.list(admin,'treasurypositions')).find(row=>row.booking_id===booking.booking_id);
 assert.equal(view.position_id,result.id);assert.equal(view.security_id,registered.id);
 first={booking,securityId:registered.id,positionId:result.id};
});

test('an existing matching Portfolio holding is linked without replacing its prices, reserves or quantity',async()=>{
 const booking=await source({quantity:'80'}),registered=await security();
 const existing=await core.recordPosition(admin,{userId:'1',securityId:registered.id,quantity:'80',issuingPrice:'3',marketPrice:'4',reference:'Existing registered position'},key());
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=12 WHERE position_id=$1',[existing.id]);
 const before=await position(existing.id),wallets=await financialState();
 const result=await register(booking,registered.id,{issuingPrice:'900',marketPrice:'999'});
 const after=await position(existing.id);
 assert.equal(result.id,existing.id);assert.equal(result.created,false);
 for(const field of ['user_id','security_id','quantity','reserved_quantity','issuing_price','market_price'])assert.equal(after[field],before[field],field);
 assert.equal(after.treasury_booking_id,booking.booking_id);
 const movements=(await pool.query('SELECT * FROM avis_core_v2.portfolio_movements WHERE position_id=$1 ORDER BY movement_id',[existing.id])).rows;
 assert.equal(movements.length,2);assert.equal(movements[1].quantity_delta,'0.000000000000000000');
 assert.equal(movements[1].reference,booking.source_reference);
 assert.deepEqual(await financialState(),wallets);
});

test('reopening an already-linked source preserves subsequent changes to the current holding',async()=>{
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET quantity=70,reserved_quantity=20,issuing_price=5,market_price=7 WHERE position_id=$1',[first.positionId]);
 const before=await position(first.positionId);
 const movements=(await pool.query('SELECT * FROM avis_core_v2.portfolio_movements ORDER BY movement_id')).rows;
 const result=await core.registerTreasurySecuritySource(admin,{bookingId:first.booking.booking_id,securityId:first.securityId},key());
 assert.equal(result.quantity,'70.000000000000000000');assert.equal(result.created,false);
 assert.deepEqual(await position(first.positionId),before);
 assert.deepEqual((await pool.query('SELECT * FROM avis_core_v2.portfolio_movements ORDER BY movement_id')).rows,movements);
});

test('quantity mismatch, another source link and a different selected security cannot replace existing inventory',async()=>{
 const registered=await security(),booking=await source({quantity:'80'});
 const existing=await core.recordPosition(admin,{userId:'1',securityId:registered.id,quantity:'79',issuingPrice:'1',marketPrice:'2',reference:'Separate recorded quantity'},key());
 const before=await position(existing.id);
 await assert.rejects(register(booking,registered.id),/TREASURY_SECURITY_QUANTITY/);
 assert.deepEqual(await position(existing.id),before);
 await assert.rejects(register(first.booking,registered.id),/TREASURY_SECURITY_IDENTITY/);
 const otherSource=await source({quantity:'70'});
 await assert.rejects(register(otherSource,first.securityId),/TREASURY_SECURITY_LINKED/);
 assert.equal((await core.list(admin,'treasurypositions')).find(row=>row.booking_id===otherSource.booking_id).position_id,null);
});

test('registered source ISIN is enforced and missing metadata cannot be inferred from the converter example',async()=>{
 const booking=await source({isin:'US0378331005'}),withoutIsin=await security(),wrong=await security({isin:'US5949181045'}),matching=await security({isin:'US0378331005'});
 await assert.rejects(register(booking,withoutIsin.id),/TREASURY_SECURITY_IDENTITY/);
 await assert.rejects(register(booking,wrong.id),/TREASURY_SECURITY_IDENTITY/);
 await assert.rejects(register(booking,matching.id,{issuingPrice:undefined}),error=>error.code==='INVALID_AMOUNT'&&error.field==='issuingPrice');
 await assert.rejects(register(booking,matching.id,{marketPrice:undefined}),error=>error.code==='INVALID_AMOUNT'&&error.field==='marketPrice');
 assert.equal((await core.list(admin,'treasurypositions')).find(row=>row.booking_id===booking.booking_id).position_id,null);
 const result=await register(booking,matching.id);
 assert.equal((await core.list(admin,'securitypositions')).find(row=>row.position_id===result.id).isin,booking.isin);
});

test('customer actions, crypto openings and sources with the wrong owner are rejected without changes',async()=>{
 const registered=await security(),crypto=await source({assetClass:'CRYPTO',destination:'TREASURY_WALLET'}),customer=await source({owner:'2'});
 const before=await financialState(),positions=(await core.list(admin,'securitypositions'));
 await assert.rejects(register(crypto,registered.id),/TREASURY_SECURITY_SOURCE/);
 await assert.rejects(register(customer,registered.id),/TREASURY_SECURITY_SOURCE/);
 const input={bookingId:first.booking.booking_id,securityId:first.securityId,issuingPrice:'1',marketPrice:'2'};
 await assert.rejects(core.registerTreasurySecuritySource({id:'customer',admin:false,customerUserId:'2'},input,key()),/FORBIDDEN/);
 await assert.rejects(core.registerTreasurySecuritySource({id:'customer',admin:true,customerUserId:'2'},input,key()),/FORBIDDEN/);
 await assert.rejects(new CustomerAccess(core).invoke({id:'customer',admin:false,customerUserId:'2'},'registerTreasurySecuritySource',input,key()),/FORBIDDEN/);
 assert.deepEqual(await financialState(),before);assert.deepEqual(await core.list(admin,'securitypositions'),positions);
 const misowned=await source(),foreign=await core.recordPosition(admin,{userId:'2',securityId:registered.id,quantity:'100',issuingPrice:'1',marketPrice:'2',reference:'Foreign owner fixture'},key());
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET treasury_booking_id=$2 WHERE position_id=$1',[foreign.id,misowned.booking_id]);
 const original=await position(foreign.id);
 await assert.rejects(register(misowned,registered.id),/TREASURY_SECURITY_IDENTITY/);
 assert.deepEqual(await position(foreign.id),original);
});


test('Treasury portfolio revision updates units, prices and security identity atomically with movement audit',async()=>{
 const booking=await source({name:'Registered corporate stock',quantity:'80'});
 const registered=await security({name:'Registered corporate stock',shortName:'CORP'});
 const opened=await register(booking,registered.id,{issuingPrice:'2',marketPrice:'3'});
 const originalBooking=(await pool.query('SELECT * FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[booking.booking_id])).rows[0];
 const before=await financialState(),version=(await position(opened.positionId)).version;
 const edit={bookingId:booking.booking_id,securityId:registered.id,version,
  quantity:'75',issuingPrice:'5',marketPrice:'14',name:'Corporate stock corrected',
  shortName:'CORP',isin:'',cusip:'',reference:'Board stock revision'};
 const updated=await core.editTreasurySecuritySource(admin,edit,key());
 assert.equal(updated.positionId,opened.positionId);assert.equal(updated.quantity,'75.000000000000000000');
 const p=await position(opened.positionId);assert.equal(p.issuing_price,'5.000000000000000000');
 assert.equal(p.market_price,'14.000000000000000000');assert.equal(p.version,version+1);
 const metadata=(await core.list(admin,'securities')).find(s=>s.security_id===registered.id);
 assert.equal(metadata.name,'Corporate stock corrected');
 const movement=(await pool.query('SELECT * FROM avis_core_v2.portfolio_movements WHERE position_id=$1 ORDER BY movement_id DESC LIMIT 1',[opened.positionId])).rows[0];
 assert.equal(movement.quantity_delta,'-5.000000000000000000');
 assert.equal(movement.reference,'Board stock revision');
 assert.deepEqual((await pool.query('SELECT * FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[booking.booking_id])).rows[0],originalBooking);
 assert.deepEqual(await financialState(),before,'securities registration never posts an unrelated cash or wallet ledger');
 await assert.rejects(core.editTreasurySecuritySource(admin,edit,key()),e=>e.code==='POSITION_CHANGED');
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=50 WHERE position_id=$1',[opened.positionId]);
 await assert.rejects(core.editTreasurySecuritySource(admin,{...edit,version:p.version,quantity:'49'},key()),e=>e.code==='SECURITY_QUANTITY_RESERVED');
 assert.equal((await position(opened.positionId)).quantity,'75.000000000000000000');
});

test('long original source references remain intact in the immutable source and operation receipt',async()=>{
 const reference='ORIGINAL-'.repeat(17),booking=await source({reference}),registered=await security(),result=await register(booking,registered.id);
 assert.equal(result.sourceReference,reference);
 const receipt=(await pool.query("SELECT response FROM avis_core_v2.operation_requests WHERE operation='REGISTER_TREASURY_SECURITY_SOURCE' AND response->>'id'=$1",[result.id])).rows[0].response;
 assert.equal(receipt.sourceReference,reference);
 assert.equal((await pool.query('SELECT reference FROM avis_core_v2.portfolio_movements WHERE position_id=$1',[result.id])).rows[0].reference,'TREASURY:'+booking.booking_id);
});

test('the exact registered Treasury source becomes selectable for normal conversion without another booking',async()=>{
 const booking=await source({assetCode:'AVISPAY-PLC-SHARES',name:'AVISPay PLC shares',quantity:'120'});
 const registered=await security({name:'Owner-selected registered share',isin:'US9311421039'});
 const wrongKind=await security({kind:'fund'});
 await assert.rejects(register(booking,wrongKind.id),error=>error.code==='TREASURY_SECURITY_IDENTITY'&&error.field==='securityId');
 const card=(await core.list(admin,'cryptosecurities')).find(row=>row.symbol==='aAVISP');
 const fallback=await core.cryptoSecurityDetails(admin,{cardId:card.card_id});
 assert.equal(fallback.sourceHolding.bookingId,booking.booking_id);assert.equal(fallback.sourceHolding.positionId,null);
 const competing=await security({name:'AVISPay PLC'});
 await core.recordPosition(admin,{userId:'1',securityId:competing.id,quantity:'999',issuingPrice:'1',marketPrice:'10',reference:'Separate same-name security'},key());
 const result=await register(booking,registered.id);
 const details=await core.cryptoSecurityDetails(admin,{cardId:card.card_id});
 assert.equal(details.sourceHolding.positionId,result.id);assert.equal(details.sourceHolding.securityId,registered.id);
 assert.equal(details.sourceHolding.bookingId,booking.booking_id);assert.equal(details.sourceHolding.reference,booking.source_reference);
 assert.equal(details.sourceHolding.name,'Owner-selected registered share');assert.equal(details.sourceHolding.quantity,'120.000000000000000000');
 for(const assetId of ['avis-green','avis-green-investment'])await core.approveCrypto(admin,{assetId,network:'ETHEREUM',approved:true},key());
 const wallet=await core.createSecurityWallet(admin,{cardId:card.card_id,userId:'1',network:'ETHEREUM'},key());
 const before=await financialState();
 const converted=await core.prepareRealSecurity(admin,{cardId:card.card_id,positionId:result.id,addressId:wallet.address_id,network:'ETHEREUM',
  quantity:'40',tokenQuantity:'80',custodyReference:booking.source_reference,marginHaircutBps:1500,tradingFeeBps:10,greenHighTechVerified:true},key());
 assert.equal(converted.dossier.assetValue,'100.000000000000000000');assert.equal(converted.dossier.faceValue,'1.250000000000000000');
 const current=await position(result.id);
 assert.equal(current.quantity,'120.000000000000000000');assert.equal(current.reserved_quantity,'40.000000000000000000');
 assert.equal(current.treasury_booking_id,booking.booking_id);
 assert.deepEqual(await financialState(),before);
 assert.deepEqual((await pool.query('SELECT * FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[booking.booking_id])).rows[0],booking);
 const again=await register(booking,registered.id);
 assert.equal(again.id,result.id);assert.deepEqual(await position(result.id),current);
});

test('HTTP source registration is administrator-only and returns field-specific source errors',async()=>{
 await core.bindCustomerLogin(admin,{fineractUserId:'384',userId:'2'},key());
 server=createBankServer({pool,secureCookies:false,transferOptions:{secretEnv:env},
  authenticate:async username=>username==='operator'?{id:'source-http-admin',username,admin:true}:{id:'fineract:384',username,admin:false}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const login=async username=>{
  const response=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username,password:'fixture'})});
  assert.equal(response.status,200);const session=await response.json();
  return {origin:base,cookie:response.headers.get('set-cookie').split(';')[0],'content-type':'application/json','x-csrf-token':session.csrf,'idempotency-key':key()};
 };
 const body={bookingId:first.booking.booking_id,securityId:first.securityId,issuingPrice:'1',marketPrice:'2'};
 const customerHeaders=await login('customer');
 assert.equal((await fetch(base+'/api/portfolio/treasury-source',{method:'POST',headers:customerHeaders,body:JSON.stringify(body)})).status,403);
 const headers=await login('operator'),response=await fetch(base+'/api/portfolio/treasury-source',{method:'POST',headers,body:JSON.stringify(body)});
 assert.equal(response.status,200);assert.equal((await response.json()).positionId,first.positionId);
 const invalid=await fetch(base+'/api/portfolio/treasury-source',{method:'POST',headers:{...headers,'idempotency-key':key()},body:JSON.stringify({...body,bookingId:key()})});
 assert.equal(invalid.status,422);const issue=await invalid.json();assert.equal(issue.code,'TREASURY_SECURITY_SOURCE');assert.equal(issue.field,'bookingId');
});

test('PostgreSQL concurrent source requests create one linked holding and one source movement',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const booking=await source(),registered=await security();
 const results=await Promise.all([register(booking,registered.id),register(booking,registered.id)]);
 assert.equal(results[0].id,results[1].id);
 assert.equal(results.filter(result=>result.created).length,1);
 const rows=(await pool.query('SELECT * FROM avis_core_v2.portfolio_positions WHERE treasury_booking_id=$1',[booking.booking_id])).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].quantity,'100.000000000000000000');
 assert.equal((await pool.query('SELECT * FROM avis_core_v2.portfolio_movements WHERE position_id=$1',[rows[0].position_id])).rows.length,1);
});

test('Treasury booking registers a documented manual holding once, atomically, without cash or chain postings',async()=>{
 const registered=await security(),before=await financialState(),reference='Manual-custody-'+key();
 const input={sourceMode:'MANUAL',securityId:registered.id,userId:'1',quantity:'80',issuingPrice:'1.5',marketPrice:'2.5',reference};
 const requestKey=key(),result=await core.bookTreasurySecurity(admin,input,requestKey);
 const row=await position(result.positionId);
 assert.equal(row.treasury_booking_id,result.bookingId);assert.equal(row.quantity,'80.000000000000000000');
 assert.equal((await core.list(admin,'treasurypositions')).find(t=>t.booking_id===result.bookingId).source_system,'MANUAL_TREASURY');
 assert.deepEqual(await core.bookTreasurySecurity(admin,input,requestKey),result);
 await assert.rejects(core.bookTreasurySecurity(admin,input,key()),/TREASURY_SOURCE_ALREADY_BOOKED/);
 await assert.rejects(core.bookTreasurySecurity(admin,{...input,reference:'another-'+key()},key()),/TREASURY_SOURCE_ALREADY_BOOKED/);
 assert.deepEqual(await financialState(),before);
});
test('catalogue booking selects the registered instrument, not its issue volume, and existing source links remain immutable',async()=>{
 // A checksum-valid synthetic ISIN unique to this isolated catalogue test.
 const registered=await security({kind:'bond',isin:'ZZAVISTEST03',quoteBasis:'PERCENT',denomination:'1000'});
 await pool.query("UPDATE avis_core_v2.portfolio_securities SET source='GREEN_BOND' WHERE security_id=$1",[registered.id]);
 const before=await financialState(),input={sourceMode:'CATALOGUE',securityId:registered.id,userId:'1',quantity:'3',issuingPrice:'100',marketPrice:'99',reference:'Databank custody '+key()};
 const result=await core.bookTreasurySecurity(admin,input,key());
 assert.equal((await position(result.positionId)).quantity,'3.000000000000000000');
 assert.equal((await core.list(admin,'treasurypositions')).find(t=>t.booking_id===result.bookingId).source_system,'GREEN_BOND_CATALOGUE');
 const manual=await security();
 await assert.rejects(core.bookTreasurySecurity(admin,{...input,securityId:manual.id,reference:key()},key()),/TREASURY_SECURITY_IDENTITY/);
 await assert.rejects(core.bookTreasurySecurity({...admin,customerUserId:'1'},input,key()),/FORBIDDEN/);
 assert.deepEqual(await financialState(),before);
});

test('ratifying an unlinked opening with an existing portfolio row carries the corrections to the converter and supports audited removal',async()=>{
 const {portfolioConverterAssets}=await import('../src/rolling-converter-portfolio-source.mjs');
 const receipt=await source({quantity:'100'}),instrument=await security();
 const original=await core.recordPosition(admin,{userId:'1',securityId:instrument.id,quantity:'100',issuingPrice:'1',marketPrice:'2',reference:key()},key());
 const input={action:'save',bookingId:receipt.booking_id,securityId:instrument.id,positionId:original.id,version:1,userId:'1',name:'Ratified stock',shortName:'RAT',kind:'share',assetClass:'corporate-stock',currency:'CHF',isin:'',cusip:'',wkn:'A12345',denomination:'1',quoteBasis:'UNIT',quantity:'100',issuingPrice:'2',marketPrice:'3.50',portfolioValue:'350',dedicated:'40',haircut:'7.25',issuerName:'Registered issuer',issuerId:'123456789',deliveryTerms:'Registered wallet only',sellingTerms:'Limit orders',sourceReference:'Corrected reference',dateOfIssue:'2026-06-03',reference:'Board revision'};
 const before=await financialState(),op=key();
 const save=await core.ratifyPortfolioRegister(admin,input,op);
 assert.equal((await position(original.id)).register_terms.deliveryTerms,'Registered wallet only');
 assert.equal((await position(original.id)).register_terms.sellingTerms,'Limit orders');
 assert.equal(save.positionId,original.id);assert.equal(save.bookingId,receipt.booking_id);
 assert.deepEqual(await core.ratifyPortfolioRegister(admin,input,op),save);
 const assets=async()=>portfolioConverterAssets(await core.list(admin,'securitypositions'),[],await core.list(admin,'treasurypositions'));
 const value=(await assets()).find(a=>a.sourceReference==='Corrected reference');
 // The converter takes the dedicated converter amount (40 of the 100 units); a haircut is never a Treasury term.
 assert.ok(value.linked);assert.deepEqual([value.symbol,value.issuerName,value.isinOrWkn,value.issuerId,value.dateOfIssue,value.haircut,value.totalValue,value.amount,value.availableQuantity],['RAT','Registered issuer','A12345','123456789','2026-06-03',undefined,'350.00','140.00','40']);
 assert.equal('haircut' in (await position(original.id)).register_terms,false);
 await assert.rejects(core.ratifyPortfolioRegister(admin,input,key()),e=>e.code==='POSITION_CHANGED');
 // A dedicated amount is reserved: the holding cannot be deleted until it is released.
 await assert.rejects(core.ratifyPortfolioRegister(admin,{...input,version:2,action:'remove'},key()),e=>e.code==='REGISTER_IN_USE');
 await core.ratifyPortfolioRegister(admin,{...input,version:2,wkn:'',issuerId:'',dedicated:'0',sellingTerms:''},key());
 assert.equal((await position(original.id)).register_terms.sellingTerms,undefined);
 const cleared=(await assets()).find(a=>a.key===value.key);assert.equal(cleared.issuerId,'');assert.equal(cleared.isinOrWkn,'');assert.equal(cleared.amount,'');
 await core.ratifyPortfolioRegister(admin,{...input,version:3,action:'remove'},key());
 assert.ok(!(await assets()).some(a=>a.key===value.key));assert.ok(!(await core.list(admin,'securitypositions')).some(p=>p.position_id===original.id));
 assert.equal((await position(original.id)).register_removed,true);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM avis_core_v2.portfolio_movements WHERE position_id=$1',[original.id])).rows[0].n,4);
 assert.deepEqual(await financialState(),before);
});

// The bank owner: "should be called dedicated converter amount and in the treasury should be going to register the dedicated
// amount (there is a blocking register section)", "Calls 'reserved units'", and "In account selector must be 'Portfolio Account'
// as the account number is wrong (Yellow marked is the security account)".
test('the dedicated converter amount joins the reserved units and the Portfolio Account names a Correspondent Bank Register account',async()=>{
 const {portfolioConverterAssets}=await import('../src/rolling-converter-portfolio-source.mjs');
 const instrument=await security({name:'Example holding',shortName:'EXH'});
 const opened=await core.recordPosition(admin,{userId:'1',securityId:instrument.id,quantity:'100',issuingPrice:'1',marketPrice:'2',reference:key()},key());
 const units=async()=>{const p=await position(opened.id);return [p.quantity,p.reserved_quantity,p.converter_quantity].map(Number);};
 const register=institutionName=>core.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName,bic:'EXMPCHZZ',accountNumber:'EXAMPLE-'+key(),currency:'CHF',reference:'Securities Custodial'},key());
 const custody=await register('Example Custody Bank'),closed=await register('Example Closed Bank');
 await pool.query('UPDATE avis_core_v2.external_cash_accounts SET is_active=false WHERE cash_account_id=$1',[closed.id]);
 // 20 units are held by an open order and stay locked whatever the dedicated amount.
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=20 WHERE position_id=$1',[opened.id]);
 const save=async extra=>{const p=await position(opened.id);return core.ratifyPortfolioRegister(admin,holding({positionId:opened.id,bookingId:p.treasury_booking_id||'',securityId:instrument.id,userId:'1',version:p.version,sourceReference:'EXAMPLE-DEDICATED',...extra}),key());};
 const refused=(extra,code,field)=>assert.rejects(save(extra),e=>e.code===code&&e.field===field);
 await save({dedicated:'30',custodyAccountId:custody.id});
 assert.deepEqual(await units(),[100,50,30]);assert.equal((await position(opened.id)).custody_cash_account_id,custody.id);
 const listed=(await core.list(admin,'securitypositions')).find(p=>p.position_id===opened.id);
 assert.deepEqual([Number(listed.converter_quantity),listed.custody_cash_account_id],[30,custody.id]);
 const [asset]=portfolioConverterAssets([listed],[],await core.list(admin,'treasurypositions'));
 assert.deepEqual([asset.amount,asset.availableQuantity,asset.totalValue],['60.00','30','200.00']);
 // The dedicated amount comes only out of the free units; the registered units never fall under the locked ones.
 await refused({dedicated:'81'},'CONVERTER_AMOUNT_TOO_HIGH','dedicated');
 await refused({quantity:'40',portfolioValue:'80',dedicated:'30'},'CONVERTER_AMOUNT_TOO_HIGH','dedicated');
 await refused({quantity:'19',portfolioValue:'38',dedicated:'0'},'SECURITY_QUANTITY_RESERVED','quantity');
 await refused({dedicated:'1.5'},'SECURITY_QUANTITY_PRECISION','dedicated');
 // A save that does not name them keeps the dedicated amount and the Portfolio Account.
 await save({});assert.deepEqual(await units(),[100,50,30]);assert.equal((await position(opened.id)).custody_cash_account_id,custody.id);
 await save({dedicated:'80'});assert.deepEqual(await units(),[100,100,80]);
 for(const custodyAccountId of ['not-an-account',randomUUID(),closed.id])await refused({custodyAccountId},'INVALID_FIELD','custodyAccountId');
 // An account closed after it was picked stays with the holding.
 await pool.query('UPDATE avis_core_v2.external_cash_accounts SET is_active=false WHERE cash_account_id=$1',[custody.id]);
 await save({custodyAccountId:custody.id,dedicated:'10'});assert.deepEqual(await units(),[100,30,10]);
 await save({custodyAccountId:''});assert.equal((await position(opened.id)).custody_cash_account_id,null);
 // Coins have no converter amount and no custody account.
 const coin=await security({name:'Example coin',shortName:'EXC',kind:'token'});
 const token=extra=>core.ratifyPortfolioRegister(admin,holding({securityId:coin.id,userId:'1',name:'Example coin',shortName:'EXC',kind:'token',...extra}),key());
 await assert.rejects(token({dedicated:'1'}),e=>e.code==='INVALID_FIELD'&&e.field==='dedicated');
 await pool.query('UPDATE avis_core_v2.external_cash_accounts SET is_active=true WHERE cash_account_id=$1',[custody.id]);
 await assert.rejects(token({dedicated:'0',custodyAccountId:custody.id}),e=>e.code==='INVALID_FIELD'&&e.field==='custodyAccountId');
});

// The bank owner: "the issuing price is 100% the market price is 100% not 100. This means we must change the 2 fields into %".
test('a bond, note or certificate of deposit is priced in % of its denomination, also when it was registered with a price per unit',async()=>{
 const {portfolioConverterAssets}=await import('../src/rolling-converter-portfolio-source.mjs');
 const bond=await security({name:'Example bond',shortName:'EXB',kind:'bond',currency:'USD',denomination:'1000'});
 const opened=await core.recordPosition(admin,{userId:'1',securityId:bond.id,quantity:'50000',issuingPrice:'100',marketPrice:'100',reference:key()},key());
 const listed=async()=>(await core.list(admin,'securitypositions')).find(p=>p.position_id===opened.id);
 assert.equal((await listed()).quote_basis,'UNIT');
 const p=await position(opened.id),edit={positionId:opened.id,bookingId:p.treasury_booking_id||'',securityId:bond.id,userId:'1',version:p.version,name:'Example bond',shortName:'EXB',
  kind:'bond',currency:'USD',denomination:'1000',quoteBasis:'UNIT',quantity:'50000',issuingPrice:'100',marketPrice:'100',dedicated:'100',sourceReference:'EXAMPLE-BOND'};
 // 100 % of 1.000 USD for 50.000 units is 50.000.000 USD, not the 5.000.000 USD of a price of 100 USD a unit.
 await assert.rejects(core.ratifyPortfolioRegister(admin,holding({...edit,portfolioValue:'5000000.00'}),key()),e=>e.code==='INVALID_FIELD'&&e.field==='portfolioValue');
 assert.equal(Number((await core.ratifyPortfolioRegister(admin,holding({...edit,portfolioValue:'50000000.00'}),key())).portfolioValue),50000000);
 const row=await listed(),[asset]=portfolioConverterAssets([row],[],await core.list(admin,'treasurypositions'));
 assert.equal(row.quote_basis,'PERCENT');
 assert.deepEqual([asset.unitValue,asset.totalValue,asset.amount],['1000.00','50000000.00','100000.00']);
 for(const kind of ['note','cd']){
  const made=await core.ratifyPortfolioRegister(admin,holding({userId:'1',name:'Example '+kind,shortName:'EX'+kind.toUpperCase(),kind,currency:'USD',denomination:'1000',quoteBasis:'UNIT',
   quantity:'10',issuingPrice:'100',marketPrice:'100',portfolioValue:'10000.00',sourceReference:'EXAMPLE-'+kind.toUpperCase()}),key());
  assert.equal((await pool.query('SELECT quote_basis FROM avis_core_v2.portfolio_securities WHERE security_id=$1',[made.securityId])).rows[0].quote_basis,'PERCENT',kind);
 }
 // A share keeps its price per unit.
 const share=await core.ratifyPortfolioRegister(admin,holding({userId:'1',name:'Example share',shortName:'EXS',sourceReference:'EXAMPLE-SHARE'}),key());
 assert.equal((await pool.query('SELECT quote_basis FROM avis_core_v2.portfolio_securities WHERE security_id=$1',[share.securityId])).rows[0].quote_basis,'UNIT');
});

test('manual booking, custody assignment, deletion and re-registration use the same audited register',async()=>{
 const inst=await security(), input={action:'save',securityId:inst.id,userId:'1',name:'Manual register holding',shortName:'MRH',currency:'CHF',kind:'share',quoteBasis:'UNIT',denomination:'1',quantity:'12',issuingPrice:'2',marketPrice:'3',portfolioValue:'36',sourceReference:key(),reference:key()};
 const submit=data=>core.ratifyPortfolioRegister(admin,data,key());
 await assert.rejects(core.ratifyPortfolioRegister({...admin,customerUserId:'1'},input,key()),e=>e.code==='FORBIDDEN');
 const first=await submit(input);
 const ownerAccount=(await pool.query('SELECT identifier FROM avis_core_v2.portfolio_abiq_accounts WHERE user_id=1')).rows[0].identifier;
 const row={...input,positionId:first.positionId,bookingId:first.bookingId,version:1};
 await assert.rejects(submit({...row,portfolioIban:'wrong account'}),e=>e.field==='abiq');
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=1 WHERE position_id=$1',[row.positionId]);
 await assert.rejects(submit({...row,action:'remove'}),e=>e.code==='REGISTER_IN_USE');
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=0 WHERE position_id=$1',[row.positionId]);
 await submit({...row,action:'remove',portfolioIban:ownerAccount});
 const again=await submit(input);assert.equal(again.positionId,first.positionId);assert.equal(again.bookingId,first.bookingId);
 const nextOwner=(await pool.query("INSERT INTO avis_core_v2.sovereign_users(user_id,avis_account_no,full_name,account_type,account_role) VALUES(845133,'RATIFY-TEST-ORG','Second register owner','BUSINESS','INSTITUTION') RETURNING user_id")).rows[0].user_id;
 const moved=await submit({...row,version:3,assignedUserId:String(nextOwner)});
 assert.notEqual(moved.positionId,first.positionId);assert.notEqual(moved.bookingId,first.bookingId);
 assert.equal((await position(first.positionId)).register_removed,true);
 assert.equal(String((await position(moved.positionId)).user_id),String(nextOwner));
});

// The bank owner: "Remove the non existing checks that blocks the system in the security editor". Saving no longer stops at
// "Select an existing institution Treasury security source." or "Select the existing Treasury booking rather than recording it twice.".
const holding=extra=>({action:'save',name:'Example holding',shortName:'EXH',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT',
 quantity:'100',issuingPrice:'1',marketPrice:'2',portfolioValue:'200',reference:key(),...extra});
const bookingCount=async reference=>(await pool.query('SELECT count(*)::int AS n FROM avis_core_v2.treasury_opening_positions WHERE source_reference=$1',[reference])).rows[0].n;
test('the security editor saves the holder it shows: another holder\'s booking moves to that holder, and any holder may hold',async()=>{
 const holderId=String((await pool.query("INSERT INTO avis_core_v2.sovereign_users(user_id,avis_account_no,full_name,account_type,account_role) VALUES(845141,'RATIFY-TEST-HOLDER','Example register holder','BUSINESS','INSTITUTION') RETURNING user_id")).rows[0].user_id);
 const receipt=await source(),instrument=await security({name:'Example holding',shortName:'EXH'});
 const held=await core.recordPosition(admin,{userId:holderId,securityId:instrument.id,quantity:'100',issuingPrice:'1',marketPrice:'2',reference:key()},key());
 const before=await financialState(),edit=holding({bookingId:receipt.booking_id,positionId:held.id,securityId:instrument.id,version:1,userId:holderId,
  sourceReference:receipt.source_reference});
 // As with every holder change, a holding with reserved units keeps its booking.
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=1 WHERE position_id=$1',[held.id]);
 await assert.rejects(core.ratifyPortfolioRegister(admin,edit,key()),e=>e.code==='REGISTER_IN_USE'&&e.field==='userId');
 await pool.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=0 WHERE position_id=$1',[held.id]);
 const saved=await core.ratifyPortfolioRegister(admin,edit,key());
 const row=await position(held.id);
 assert.equal(saved.positionId,held.id);assert.equal(String(row.user_id),holderId);assert.equal(row.quantity,'100.000000000000000000');
 // The other holder's booking is retired for the records, and the holding is booked for the holder shown, once.
 assert.notEqual(saved.bookingId,receipt.booking_id);assert.equal(row.treasury_booking_id,saved.bookingId);
 const booked=(await pool.query('SELECT owner_user_id FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1',[saved.bookingId])).rows[0];
 assert.equal(String(booked.owner_user_id),holderId);assert.equal(await bookingCount(receipt.source_reference),2);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM avis_core_v2.treasury_register_retirements WHERE booking_id=$1',[receipt.booking_id])).rows[0].n,1);
 assert.deepEqual(await financialState(),before);
 // A holder who is not an institution: the holding is saved for that holder, without a Treasury booking.
 const customer=await core.ratifyPortfolioRegister(admin,holding({securityId:(await security()).id,userId:'2'}),key());
 const customerRow=await position(customer.positionId);
 assert.equal(String(customerRow.user_id),'2');assert.equal(customerRow.treasury_booking_id,null);
});

test('the holder\'s existing booking is linked rather than stopping the save, and a booking is never recorded twice',async()=>{
 const receipt=await source();
 const saved=await core.ratifyPortfolioRegister(admin,holding({securityId:(await security()).id,userId:'1',sourceReference:receipt.source_reference}),key());
 assert.equal(saved.bookingId,receipt.booking_id);assert.equal((await position(saved.positionId)).treasury_booking_id,receipt.booking_id);
 // That booking already belongs to a holding: the next one is saved without a booking of its own.
 const other=await core.ratifyPortfolioRegister(admin,holding({securityId:(await security()).id,userId:'1',sourceReference:receipt.source_reference}),key());
 assert.equal(other.bookingId,null);assert.equal((await position(other.positionId)).treasury_booking_id,null);
 assert.equal(await bookingCount(receipt.source_reference),1);
});

// The bank owner, after deleting a holding by accident: "We need having an undo possibility for such mistakes".
test('a deleted holding is listed with its units and restored exactly, Treasury booking included; a holder change is no deletion',async()=>{
 const receipt=await source(),instrument=await security({name:'Example holding',shortName:'EXH'});
 const original=await core.recordPosition(admin,{userId:'1',securityId:instrument.id,quantity:'100',issuingPrice:'1',marketPrice:'2',reference:key()},key());
 const input=holding({bookingId:receipt.booking_id,positionId:original.id,securityId:instrument.id,version:1,userId:'1',sourceReference:receipt.source_reference,deliveryTerms:'DVP'});
 await core.ratifyPortfolioRegister(admin,input,key());
 const listed=async()=>(await core.list(admin,'deletedpositions')).filter(r=>r.position_id===original.id);
 const current=async()=>(await core.list(admin,'securitypositions')).some(p=>p.position_id===original.id);
 assert.deepEqual(await listed(),[]);
 const before=await financialState();
 await core.ratifyPortfolioRegister(admin,{...input,version:2,action:'remove'},key());
 const [deleted]=await listed();
 assert.deepEqual([deleted.name,deleted.short_name,deleted.quantity,deleted.portfolio_value,deleted.currency_code],['Example holding','EXH','100.000000000000000000','200.000000000000000000','CHF']);
 assert.equal(await current(),false);
 await assert.rejects(core.restorePortfolioRegister({...admin,customerUserId:'1'},{positionId:original.id},key()),e=>e.code==='FORBIDDEN');
 const restored=await core.restorePortfolioRegister(admin,{positionId:original.id},key());
 const row=await position(original.id);
 assert.equal(restored.bookingId,receipt.booking_id);assert.equal(row.register_removed,false);assert.equal(row.quantity,'100.000000000000000000');
 assert.equal(row.treasury_booking_id,receipt.booking_id);assert.equal(row.market_price,'2.000000000000000000');assert.equal(row.register_terms.deliveryTerms,'DVP');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM avis_core_v2.treasury_register_retirements WHERE booking_id=$1',[receipt.booking_id])).rows[0].n,0);
 assert.deepEqual((await pool.query('SELECT quantity_delta::text,resulting_quantity::text FROM avis_core_v2.portfolio_movements WHERE position_id=$1 ORDER BY movement_id DESC LIMIT 1',[original.id])).rows[0],
  {quantity_delta:'100.000000000000000000',resulting_quantity:'100.000000000000000000'});
 assert.deepEqual(await listed(),[]);assert.equal(await current(),true);
 await assert.rejects(core.restorePortfolioRegister(admin,{positionId:original.id},key()),e=>e.code==='REGISTER_NOT_RESTORABLE');
 assert.deepEqual(await financialState(),before);
 // A holding retired by a holder change is not a deletion: it is never offered for restore.
 const nextOwner=String((await pool.query("INSERT INTO avis_core_v2.sovereign_users(user_id,avis_account_no,full_name,account_type,account_role) VALUES(845151,'RESTORE-TEST-HOLDER','Example next holder','BUSINESS','INSTITUTION') RETURNING user_id")).rows[0].user_id);
 await core.ratifyPortfolioRegister(admin,{...input,version:row.version,assignedUserId:nextOwner},key());
 assert.equal((await position(original.id)).register_removed,true);
 assert.deepEqual(await listed(),[]);
 await assert.rejects(core.restorePortfolioRegister(admin,{positionId:original.id},key()),e=>e.code==='REGISTER_NOT_RESTORABLE');
});

test('legacy crypto portfolio corrections keep the stored crypto category and have no Treasury security source',async()=>{
 const s=await security({kind:'crypto'});
 const row=await core.recordPosition(admin,{userId:'2',securityId:s.id,quantity:'2',issuingPrice:'1',marketPrice:'1',reference:key()},key());
 await core.ratifyPortfolioRegister(admin,{action:'save',positionId:row.id,securityId:s.id,userId:'2',version:1,name:'Crypto position',shortName:'CRY',kind:'crypto',denomination:'1',quoteBasis:'UNIT',currency:'CHF',quantity:'2',marketPrice:'3',issuingPrice:'1'},key());
 const saved=(await core.list(admin,'securitypositions')).find(p=>p.position_id===row.id);
 assert.equal(saved.kind,'crypto');assert.equal(saved.treasury_booking_id,null);assert.equal(saved.portfolio_abiq_iban,null);
});
