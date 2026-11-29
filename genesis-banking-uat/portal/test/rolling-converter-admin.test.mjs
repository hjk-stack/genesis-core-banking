import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {treasuryRegisterTable} from '../public/portfolio.mjs';
import {createRollingConverterAdminClient,legacyConversionAction,haircutText,BANK_CONVERTER_PREFIX} from '../src/rolling-converter-admin-client.mjs';
import {verifyConverterRequest,CONVERTER_ADMIN_PREFIX} from '../src/rolling-converter-service-auth.mjs';
import {portfolioConverterAssets,portfolioKey,positionKey} from '../src/rolling-converter-portfolio-source.mjs';
import {allowedConverterMessage,conversionRequest} from '../public/rolling-converter-admin.mjs';
const env={AVIS_ROLLING_CONVERTER_SECRET:'fixture-only-rolling-converter-key-not-production'};
const actor={id:'fixture-admin',admin:true};
const bookingId='44444444-4444-4444-8444-444444444444',stockBooking='55555555-5555-4555-8555-555555555555';
const position={user_id:'1',treasury_booking_id:bookingId,position_id:'11111111-1111-4111-8111-111111111111',security_id:'22222222-2222-4222-8222-222222222222',account_role:'INSTITUTION',name:'Registered bond',short_name:'GENESIS',isin:'USU3712QAA05',kind:'bond',currency_code:'USD',quantity:'500000.000000000000000000',available_quantity:'100000.000000000000000000',converter_quantity:'400000.000000000000000000',market_price:'98.000000000000000000',denomination:'1000.000000000000000000',quote_basis:'PERCENT',version:7};
const metadata=[{isinOrWkn:position.isin,assetClass:'bond',currency:'USD',issuerName:'GENESIS Collateral House Company',issuerId:'529900OWORDQKD4NG590',dateOfIssue:'2026-06-03',canonical:true,amount:'5000000000.00'}];
const stock={...position,treasury_booking_id:stockBooking,position_id:'33333333-3333-4333-8333-333333333333',kind:'share',name:'AVISPay PLC shares',short_name:'AVIPSTN',isin:null,quantity:'100000000.000000000000000000',available_quantity:'0',converter_quantity:'100000000.000000000000000000',market_price:'0',currency_code:'CHF',quote_basis:'UNIT',denomination:'1'};
const treasury=[{booking_id:bookingId,position_id:position.position_id,security_id:position.security_id,owner_user_id:'1',asset_class:'SECURITY',asset_name:position.name,quantity:position.quantity,destination:'TREASURY_PORTFOLIO'},{booking_id:stockBooking,position_id:stock.position_id,security_id:stock.security_id,owner_user_id:'1',asset_class:'SECURITY',asset_name:stock.name,quantity:stock.quantity,destination:'TREASURY_PORTFOLIO'}];
test('Treasury-linked portfolio holdings alone supply quantity, market value, identity and source; no new balances',()=>{
 const rows=[position,stock,{...position,position_id:randomUUID(),kind:'token'},{...position,position_id:randomUUID(),kind:'crypto'},{...position,position_id:randomUUID(),account_role:'CUSTOMER'},{...position,position_id:randomUUID(),quantity:'0'}];
 const before=structuredClone(rows),assets=portfolioConverterAssets(rows,metadata,treasury);
 assert.equal(assets.length,2);
 assert.deepEqual([assets[0].key,assets[0].amount,assets[0].quantity,assets[0].availableQuantity,assets[0].issuerName,assets[0].dateOfIssue,assets[0].source],[portfolioKey(bookingId),'392000000.00','500000','400000','GENESIS Collateral House Company','2026-06-03','Treasury / Portfolio Management']);
 assert.deepEqual([assets[1].amount,assets[1].issuerName,assets[1].isinOrWkn],['','','']);
 assert.equal(assets[0].amountOpen,false);
 assert.equal(assets[0].totalValue,'490000000.00');
 assert.equal(assets[0].unitValue,'980.00');
 assert.equal(assets[1].totalValue,'');assert.equal(assets[1].unitValue,'');
 assert.equal(JSON.stringify(assets).includes(position.position_id),false);
 assert.deepEqual(rows,before);
 assert.notEqual(portfolioConverterAssets([{...position,version:8}],metadata,treasury)[0].revision,assets[0].revision);
 // The bank owner: "we only working in tranches even we have in treasury the full amount": only the dedicated converter
 // amount converts - never the units free in the holding, and nothing when no amount is dedicated.
 for(const [converter_quantity,units] of [['0','0'],[undefined,'']]){
  const [none]=portfolioConverterAssets([{...position,converter_quantity}],metadata,treasury);
  assert.deepEqual([none.amount,none.availableQuantity,none.totalValue],['',units,'490000000.00']);
 }
 assert.deepEqual(['amount','availableQuantity'].map(k=>portfolioConverterAssets([{...position,converter_quantity:'10000'}],metadata,treasury)[0][k]),['9800000.00','10000']);
 assert.equal(portfolioConverterAssets([{...position,register_terms:{haircut:'7.25'}}],metadata,treasury)[0].haircut,undefined);
});
test('only the authorized bank administration can prepare a freshly resolved portfolio snapshot',async()=>{
 let calls=0,positions=[position],posted=null;
 const nonce=randomUUID(),request=createRollingConverterAdminClient({env,readPositions:async()=>positions,readTreasury:async()=>[treasury[0]],fetcher:async(url,options)=>{
  calls++;assert.equal(options.redirect,'error');
  const path=new URL(url).pathname,body=options.body?JSON.parse(options.body):undefined;
  const signed=verifyConverterRequest({authorization:options.headers.authorization,method:options.method,path,body,env});
  assert.ok(signed);
  if(path===CONVERTER_ADMIN_PREFIX+'/assets')return Response.json({metadata});
  assert.equal(path,CONVERTER_ADMIN_PREFIX+'/records');
  assert.equal(signed.nonce,nonce);posted=body;
  assert.equal(body.portfolio.amount,'392000000.00');
  return Response.json({id:'AVRT-20261128-A1B2C3',status:'PREPARED'},{status:201});
 }});
 const context={actor,privateDesk:true},get=await request({...context,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'});
 assert.equal(get.status,200);const asset=get.data.assets[0];
 const input={...context,method:'POST',path:BANK_CONVERTER_PREFIX+'/records',body:{asset:asset.key,revision:asset.revision,haircut:'10'},idempotencyKey:nonce};
 for(const changes of [{privateDesk:false},{actor:{id:'customer',admin:false}},{actor:{...actor,customerUserId:'1'}},{path:BANK_CONVERTER_PREFIX+'/wallets'},{idempotencyKey:''},{body:{...input.body,amount:'5000000000.00'}},{body:{asset:'genesis',revision:asset.revision,haircut:'10'}},{body:{asset:asset.key,revision:asset.revision}}]){
  assert.ok((await request({...input,...changes})).status>=400);
 }
 assert.equal(calls,1);
 positions=[{...position,converter_quantity:'200000',version:8}];
 assert.equal((await request(input)).status,409);
 assert.equal(posted,null);
 positions=[position];
 assert.equal((await request(input)).data.status,'PREPARED');
 assert.equal(posted.portfolio.key,asset.key);
 assert.equal(posted.portfolio.totalValue,'490000000.00');assert.equal(posted.portfolio.unitValue,'980.00');
 assert.deepEqual(['cusip','issuingPrice','sourceReference'].map(k=>posted.portfolio[k]),['','','']);
});
test('bridge messages are confined to current portfolio selections and retired issuance is distinct from settlement',()=>{
 const asset=portfolioConverterAssets([position],metadata,treasury)[0];
 assert.equal(allowedConverterMessage('/assets',undefined),true);
 assert.equal(allowedConverterMessage('/records',{asset:asset.key,revision:asset.revision}),true);
 assert.equal(allowedConverterMessage('/records',{asset:asset.key,revision:asset.revision,amount:'1000'}),false);
 assert.equal(allowedConverterMessage('/records',{asset:asset.key,revision:asset.revision,haircut:'12.5'}),true);
 const convert={type:'avis-rolling-convert',asset:asset.key,revision:asset.revision};
 assert.deepEqual(conversionRequest({...convert,haircut:'12,5'},asset.key),{asset:asset.key,revision:asset.revision,haircut:'12,5'});
 assert.deepEqual(conversionRequest(convert,asset.key),{asset:asset.key,revision:asset.revision});
 for(const message of [{...convert,haircut:'abc'},{...convert,haircut:12.5},{...convert,haircut:'100'},{...convert,revision:'x'},{...convert,type:'other'}])assert.equal(conversionRequest(message,asset.key),null);
 assert.equal(conversionRequest(convert,positionKey(position.position_id)),null);
 assert.equal(allowedConverterMessage('/records/AVRT-20261128-A1B2C3/loop',{legs:4,channels:2,legValue:'25'}),true);
 for(const path of ['/records/../wallets','/records?x=1','https://evil.invalid','/portfolio/positions'])assert.equal(allowedConverterMessage(path,{}),false);
 for(const action of ['HUB','DEPLOY','CAP','MINT'])assert.equal(legacyConversionAction(action),true);
 for(const action of ['LOCK','APPROVE','ROLL','BATCH','CLOSE','RELEASE'])assert.equal(legacyConversionAction(action),false);
});

test('unlinked Treasury holdings remain selectable but carry no fabricated availability or value',()=>{
 const unlinked={...treasury[0],position_id:null,security_id:null};
 const assets=portfolioConverterAssets([position],metadata,[unlinked,{...treasury[1],asset_class:'CRYPTO'}]);
 assert.equal(assets.length,1);assert.equal(assets[0].linked,true);
 assert.equal(assets[0].issuanceEligible,false);assert.equal(assets[0].amount,'392000000.00');
 assert.equal(assets[0].quantity,'500000');assert.equal(assets[0].key,portfolioKey(bookingId));
 assert.equal(portfolioConverterAssets([position],metadata,[])[0].issuanceEligible,false);
});

test('Treasury and Portfolio Management are one private banking workspace; source receipts are collapsed and old workspace actions retained',()=>{
 const app=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.ok(app.includes("identity.admin&&location.origin==='https://bank.avispay.online'"));
 assert.ok(app.includes("title:'Portfolio Management / Treasury'"));
 assert.ok(app.includes("actions:[['treasurybook','Book holding'],...page.actions.filter(([id])=>id!=='recordsecurity')]"));
 assert.ok(app.includes("actions:[['recordsecurity','Record holding'],['buysecurity'"));
 assert.ok(server.includes("path==='/api/portfolio/treasury-book'&&!privateDesk"));
 const receipt=treasuryRegisterTable(treasury);
 assert.ok(receipt.startsWith('<details class="panel" data-treasury-register>'));
 assert.ok(receipt.includes('Treasury booking references'));
 assert.ok(receipt.includes(bookingId));
 assert.ok(receipt.endsWith('</details>'));
});

test('stock value per share and full holding value are separate from available collateral',()=>{
 const share={...stock,market_price:'2.75',issuing_price:'1.00',cusip:'',converter_quantity:'80000000'};
 const result=portfolioConverterAssets([share],metadata,[{...treasury[1],source_reference:'recorded custody receipt'}])[0];
 assert.equal(result.unitValue,'2.75');assert.equal(result.totalValue,'275000000.00');assert.equal(result.amount,'220000000.00');
 assert.equal(result.issuingPrice,'1');assert.equal(result.sourceReference,'recorded custody receipt');
 assert.equal(portfolioConverterAssets([{...share,converter_quantity:'0'}],metadata,[treasury[1]])[0].totalValue,'275000000.00');
});

test('bank settlement publishes signed receipts privately; browser routes cannot supply a receipt or signing instruction',async()=>{
 const record='/records/AVRT-20261128-A1B2C3/receipt',path='/solana/AVRT-20261128-A1B2C3';
 const request=createRollingConverterAdminClient({env,booking:async()=>({id:'example'}),fetcher:()=>assert.fail('unexpected upstream call')});
 for(const [suffix,body] of [[record,{mint:'made-up',signature:'made-up'}],[path,{action:'issue'}]]){
  assert.equal(allowedConverterMessage(suffix,body),false);
  assert.equal((await request({method:'POST',path:BANK_CONVERTER_PREFIX+suffix,body,actor,privateDesk:false,idempotencyKey:randomUUID()})).status,403);
 }
 assert.equal((await request({method:'POST',path:BANK_CONVERTER_PREFIX+record,body:{},actor,privateDesk:true,idempotencyKey:randomUUID()})).status,404);
});

test('the selector reads booked holdings and valuations even when Exchange identity metadata cannot be read',async()=>{
 const context={privateDesk:true,actor};
 for(const fetcher of [
  async()=>Response.json({error:'Catalogue unavailable'},{status:403}),
  async()=>Response.json({metadata:null}),
  async()=>{throw new Error('connection unavailable');},
 ]){
  const request=createRollingConverterAdminClient({env,readPositions:async()=>[position],readTreasury:async()=>[treasury[0]],fetcher});
  const {status,data}=await request({...context,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'});
  assert.equal(status,200);
  assert.equal(data.assets.length,1);
  const asset=data.assets[0];
  assert.deepEqual([asset.name,asset.isinOrWkn,asset.quantity,asset.availableQuantity,asset.unitValue,asset.totalValue,asset.amount],
   [position.name,position.isin,'500000','400000','980.00','490000000.00','392000000.00']);
  assert.equal(asset.issuerName,'');
  assert.equal(asset.dateOfIssue,'');
  const prepare=await request({...context,method:'POST',path:BANK_CONVERTER_PREFIX+'/records',body:{asset:asset.key,revision:asset.revision,haircut:'10'},idempotencyKey:randomUUID()});
  assert.equal(prepare.status,502);
 }
 const request=createRollingConverterAdminClient({env,readPositions:async()=>{throw Error('register unavailable');},readTreasury:async()=>treasury,fetcher:async()=>Response.json({metadata})});
 assert.equal((await request({...context,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'})).status,502);
});

test('catalogue recovery enriches an unchanged selection while stale valuations and changed displayed terms still require reselection',async()=>{
 let catalogue=null,rows=[position],writes=[];
 const request=createRollingConverterAdminClient({env,readPositions:async()=>rows,readTreasury:async()=>[treasury[0]],fetcher:async(url,options)=>{
  if(options.method==='GET')return catalogue?Response.json({metadata:catalogue}):Response.json({},{status:503});
  writes.push(JSON.parse(options.body).portfolio);return Response.json({status:'PREPARED'},{status:201});
 }});
 const context={privateDesk:true,actor};
 const select=async()=>(await request({...context,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'})).data.assets[0];
 const prepare=asset=>request({...context,method:'POST',path:BANK_CONVERTER_PREFIX+'/records',body:{asset:asset.key,revision:asset.revision,haircut:'10'},idempotencyKey:randomUUID()});
 const bankOnly=await select();
 catalogue=metadata;
 assert.equal((await prepare(bankOnly)).status,201);
 assert.equal(writes[0].issuerId,metadata[0].issuerId);
 assert.equal(writes[0].amount,bankOnly.amount);
 const enriched=await select();
 assert.equal(writes[0].revision,enriched.revision);
 catalogue=[{...metadata[0],dateOfIssue:'2026-06-04'}];
 assert.equal((await prepare(enriched)).status,409);
 rows=[{...position,converter_quantity:'200000'}];
 assert.equal((await prepare(bankOnly)).status,409);
 assert.equal(writes.length,1);
});

// The bank owner: "The standard hearcuts must be best from from a list be taken before converting starts".
test('the bank takes only the standard haircuts of the asset classes',()=>{
 assert.deepEqual(['1','5','10','15','20','25','30','40','55'].map(haircutText),['1.00','5.00','10.00','15.00','20.00','25.00','30.00','40.00','55.00']);
 assert.deepEqual(['10,00','10.0','15,0'].map(haircutText),['10.00','10.00','15.00']);
 for(const raw of ['0','2','12,5','12.5','7.25','50','60','95','100','-10','abc','',undefined,null])assert.equal(haircutText(raw),null,String(raw));
});

test('ratified position terms feed the signed converter without an Exchange catalogue read; the picked haircut comes with the conversion',async()=>{
 let snapshot;
 // A haircut left in older register terms is not a Treasury term any more ("for holdings Haircut must be off from treasury").
 const row={...position,register_terms:{issuerName:'Ratified issuer',issuerId:'ABCD',dateOfIssue:'2026-05-01',haircut:'4.25'}};
 const req=createRollingConverterAdminClient({env,readPositions:async()=>[row],readTreasury:async()=>[{...treasury[0],manually_ratified:true}],fetcher:async(url,options)=>{
  assert.equal(options.method,'POST');snapshot=JSON.parse(options.body).portfolio;return Response.json({status:'PREPARED'},{status:201});
 }});
 const base={actor,privateDesk:true},list=await req({...base,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'});
 const [asset]=list.data.assets;assert.equal(asset.haircut,undefined);
 const prepare=extra=>req({...base,method:'POST',path:BANK_CONVERTER_PREFIX+'/records',body:{asset:asset.key,revision:asset.revision,...extra},idempotencyKey:randomUUID()});
 // No record is prepared before a standard haircut is picked.
 assert.equal((await prepare({})).status,400);assert.equal(snapshot,undefined);
 for(const haircut of ['12,5','7','95.01','abc','1.234','-1',''])assert.equal((await prepare({haircut})).status,400);
 assert.equal(snapshot,undefined);
 assert.equal((await prepare({haircut:'15'})).status,201);
 assert.deepEqual([snapshot.issuerName,snapshot.dateOfIssue,snapshot.haircut,snapshot.amount,snapshot.revision],['Ratified issuer','2026-05-01','15.00','392000000.00',asset.revision]);
});

test('a directly registered Portfolio Management position feeds the selector, wallet and conversion without a legacy opening receipt',async()=>{
 const manual={...stock,treasury_booking_id:null,market_price:'100',register_terms:{issuerName:'AVISPay PLC',issuerId:'',sourceReference:'Manual register',haircut:'15'}};
 const key=positionKey(manual.position_id),snapshots=[];
 const request=createRollingConverterAdminClient({env,readPositions:async()=>[manual,{...manual,position_id:randomUUID(),account_role:'CUSTOMER'}],readTreasury:async()=>[],
  readWallet:p=>({positionId:p.position_id}),fetcher:async(_url,options)=>{snapshots.push(JSON.parse(options.body));return Response.json({id:'selected'},{status:201});}});
 const call=(suffix,options)=>request({method:'GET',path:BANK_CONVERTER_PREFIX+suffix,actor,privateDesk:true,...options});
 const {data:{assets}}=await call('/assets');assert.equal(assets.length,1);
 const [a]=assets;assert.deepEqual([a.key,a.amount,a.totalValue,a.unitValue,a.currency,a.haircut],[key,'10000000000.00','10000000000.00','100','CHF',undefined]);
 assert.deepEqual((await call('/wallet/'+key)).data,{positionId:manual.position_id,asset:key,name:manual.name});
 assert.equal((await call('/wallet/'+key,{privateDesk:false})).status,403);
 assert.equal((await call('/records',{method:'POST',idempotencyKey:randomUUID(),body:{asset:key,revision:a.revision,haircut:'15'}})).status,201);
 assert.equal(snapshots[0].portfolio.amount,a.amount);assert.equal(snapshots[0].portfolio.key,key);assert.equal(snapshots[0].portfolio.haircut,'15.00');
 assert.ok(allowedConverterMessage('/wallet/'+key));assert.equal(allowedConverterMessage('/wallet/'+key,{action:'create'}),false);
});

test('current positions carrying a verified receipt also load when the separate opening register is unavailable',async()=>{
 const request=createRollingConverterAdminClient({env,readPositions:async()=>[{...stock,current_treasury_receipt:true,treasury_source_reference:'PLC register',market_price:'100',register_terms:{issuerName:'AVISPay PLC'}}],
  readTreasury:async()=>{throw Error('offline');},fetcher:async()=>{throw Error('unexpected catalogue read');}});
 const result=await request({method:'GET',path:BANK_CONVERTER_PREFIX+'/assets',actor,privateDesk:true});
 assert.equal(result.status,200);assert.equal(result.data.assets[0].key,portfolioKey(stockBooking));assert.equal(result.data.assets[0].amount,'10000000000.00');
 assert.equal(result.data.assets[0].sourceReference,'PLC register');
});

test('one bank confirmation prepares the named security and issues only to its institutional receiver',async()=>{
 const row={...position,register_terms:{issuerName:'Fixture issuer'}},address='8'.repeat(42),id='AVRT-20261128-ABCDEF';
 const asset=portfolioConverterAssets([row],[],treasury)[0],actions=[];
 const handler=createRollingConverterAdminClient({env,readPositions:async()=>[row],readTreasury:async()=>treasury,
  readWallet:async()=>({wallets:[{id:'52',address}]}),
  fetcher:async(url,opts)=>{
   assert.equal(new URL(url).pathname,CONVERTER_ADMIN_PREFIX+'/records');
   const snap=JSON.parse(opts.body).portfolio;assert.equal(snap.name,asset.name);assert.equal(snap.artId,asset.artId);
   actions.push('prepare');return Response.json({id,assetKey:asset.key,haircutPct:'10.00'},{status:201});
  },
  booking:async({method,body})=>{
   if(method==='GET')return {status:'PREPARED',revision:asset.revision,wallets:[{id:'52',address}]};
   assert.deepEqual(body,{action:'issue',addressId:'52',revision:asset.revision});
   actions.push('issue');return {id,status:'SIGNED'};
  }});
 const input={actor,privateDesk:true,method:'POST',path:BANK_CONVERTER_PREFIX+'/convert',idempotencyKey:randomUUID(),body:{asset:asset.key,revision:asset.revision,address,haircut:'10'}};
 assert.equal(allowedConverterMessage('/convert',input.body),false);
 assert.equal((await handler({...input,body:{...input.body,address:'7'.repeat(42)}})).status,409);
 assert.deepEqual(actions,[]);
 assert.deepEqual((await handler(input)).data,{id,status:'SIGNED'});assert.deepEqual(actions,['prepare','issue']);
});

test('the haircut picked on the converter travels with one conversion and never books a record prepared under another',async()=>{
 const row={...position,register_terms:{issuerName:'Fixture issuer',haircut:'4.25'}},address='8'.repeat(42),id='AVRT-20261128-ABCDEF';
 const asset=portfolioConverterAssets([row],[],treasury)[0],actions=[];let prepared='15.00';
 const handler=createRollingConverterAdminClient({env,readPositions:async()=>[row],readTreasury:async()=>treasury,readWallet:async()=>({wallets:[{id:'52',address}]}),
  fetcher:async(_url,opts)=>{actions.push('prepare '+JSON.parse(opts.body).portfolio.haircut);return Response.json({id,assetKey:asset.key,haircutPct:prepared},{status:201});},
  booking:async({method})=>{if(method==='GET')return {status:'PREPARED',revision:asset.revision,wallets:[{id:'52',address}]};actions.push('issue');return {id,status:'SIGNED'};}});
 const convert=extra=>handler({actor,privateDesk:true,method:'POST',path:BANK_CONVERTER_PREFIX+'/convert',idempotencyKey:randomUUID(),body:{asset:asset.key,revision:asset.revision,address,...extra}});
 // Nothing converts before a standard haircut is picked.
 assert.equal((await convert({})).status,422);
 for(const haircut of ['7,5','12.5','0','95.01','x','','1.234',{}])assert.equal((await convert({haircut})).status,422);
 assert.deepEqual(actions,[]);
 assert.deepEqual((await convert({haircut:'15'})).data,{id,status:'SIGNED'});assert.deepEqual(actions,['prepare 15.00','issue']);
 // A record still prepared under another haircut is never issued under the one picked now.
 prepared='10.00';actions.length=0;
 const stale=await convert({haircut:'15'});
 assert.equal(stale.status,409);assert.match(stale.data.message,/10\.00 % haircut/);assert.deepEqual(actions,['prepare 15.00']);
});

 test('confirmation status remains independent of the hidden animation status',()=>{
 const source=readFileSync(new URL('../public/rolling-converter-admin.mjs',import.meta.url),'utf8');
 assert.equal([...source.matchAll(/dialog\.querySelector\('\[data-booking-status\]'\)/g)].length,2);
 assert.equal([...source.matchAll(/<p data-booking-status role="status">/g)].length,2);
 assert.ok(source.includes('data-optic-status role="status" hidden'));
 assert.ok(!source.includes("dialog.querySelector('[role=status]')"));
 });

test('selector includes current bond even when its historical receipt is unavailable, but does not prepare issuance',async()=>{
 const request=createRollingConverterAdminClient({env,readPositions:async()=>[{...stock,current_treasury_receipt:true},{...position,current_treasury_receipt:false}],readTreasury:async()=>[],fetcher:async()=>Response.json({metadata})});
 const context={actor,privateDesk:true};
 const result=await request({...context,method:'GET',path:BANK_CONVERTER_PREFIX+'/assets'});
 assert.equal(result.status,200);assert.equal(result.data.assets.length,2);
 const bond=result.data.assets.find(a=>a.key===portfolioKey(bookingId));
 assert.equal(bond.amount,'392000000.00');assert.equal(bond.issuanceEligible,false);
 const prepare=await request({...context,method:'POST',path:BANK_CONVERTER_PREFIX+'/records',body:{asset:bond.key,revision:bond.revision,haircut:'10'},idempotencyKey:randomUUID()});
 assert.equal(prepare.status,422);
});
