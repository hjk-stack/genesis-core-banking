import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../src/migrate.mjs';
import {TransferMethods} from '../src/transfer-methods.mjs';
import {CryptoBasket,priceBasket} from '../src/crypto-basket.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';
import {suspenseAccount} from '../src/crypto-suspense.mjs';

let engine,db,core,buyer,other,stock,proceeds,offer,address,deposit;
const admin={id:'basket-test-admin',admin:true},key=()=>randomUUID(),entry=(accountId,direction,amount)=>({accountId,direction,amount});
let form,session,issuer;
const stripe={env:{STRIPE_WEBHOOK_SECRET:'whsec_ExampleOnly'},secretKey:()=>'rk_test_ExampleOnly',async fetcher(url,options){
 assert.match(url,/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions/);form=new URLSearchParams(options.body);
 session={id:'cs_test_Basket123',livemode:false,client_reference_id:form.get('client_reference_id'),metadata:{source:'AVISPAY_CRYPTO_BASKET',order_id:form.get('metadata[order_id]')},mode:'payment',currency:'eur',amount_total:Number(form.get('line_items[0][price_data][unit_amount]')),status:'open',url:'https://checkout.stripe.com/c/pay/cs_test_Basket123'};
 return {ok:true,json:async()=>session};}};
const order=(token,method='ACCOUNT',quantity='0.2')=>engine.quote(token,{requestKey:key(),asset:'ETH',network:'ETHEREUM',quantity,fiat:'EUR',method});
before(async()=>{
 db=new PGlite();const pool={query:(...args)=>db.query(...args),connect:async()=>({query:(...args)=>db.query(...args),exec:s=>db.exec(s),release(){}})};
 await migrate(await pool.connect());core=new TransferMethods(pool);engine=new CryptoBasket(core,stripe,{pricing:{spot:async()=>({rate:'100',observedAt:Date.now()})}});
 issuer={userId:'1',accounts:[{accountId:await core.userFunding(db,'1','EUR')}]};
 const customer=await core.openCustomer(admin,{fullName:'Basket buyer',accountType:'PERSONAL',currencies:['EUR']},key());
 buyer={id:'customer-basket',customerUserId:customer.userId};other={id:'other',customerUserId:issuer.userId};
 stock=await core.networkAccount(db,'USER','ETH','ETHEREUM','CRYPTO',issuer.userId);proceeds=issuer.accounts[0].accountId;
 await db.query("INSERT INTO avis_core_v2.crypto_assets(asset_id,currency_code,name,source) VALUES('basket-eth','ETH','Ethereum','TEST') ON CONFLICT(currency_code) DO NOTHING");
 const asset=(await db.query("SELECT asset_id FROM avis_core_v2.crypto_assets WHERE currency_code='ETH'")).rows[0].asset_id;
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,decimals,approved,verified_at) VALUES($1,'ETHEREUM',18,true,now()) ON CONFLICT(asset_id,network) DO UPDATE SET approved=true,verified_at=now(),decimals=18",[asset]);
 await core.post(db,admin,key(),'FIXTURE_CASH','test',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','EUR','TEST','ASSET'),'DEBIT','500'),entry(customer.accounts[0].accountId,'CREDIT','500')]);
 // Fictional ECB reference rates (units per euro): AG and AGi are priced in EUR, USD and GBP from 1 Swiss franc.
 await db.query("INSERT INTO avis_core_v2.fx_reference_rates(currency_code,units_per_eur,source,source_date) VALUES('CHF',0.94,'TEST',current_date),('USD',1.05,'TEST',current_date) ON CONFLICT(currency_code) DO UPDATE SET units_per_eur=EXCLUDED.units_per_eur,source=EXCLUDED.source,source_date=EXCLUDED.source_date");
 const backing=await core.networkAccount(db,'HOT_WALLET','ETH','ETHEREUM','TEST');
 deposit=await core.post(db,admin,key(),'WALLET_DEPOSIT','confirmed test receipt',[entry(backing,'DEBIT','1'),entry(stock,'CREDIT','1')]);
 await db.query("INSERT INTO avis_core_v2.crypto_sale_offers(offer_id,stock_account_id,proceeds_account_id,unit_price) VALUES($1,$2,$3,100)",[key(),stock,proceeds]);
 const result=await db.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES($1,'ETHEREUM',$2,false) RETURNING address_id",[issuer.userId,'0x'+'a'.repeat(40)]);
 address=result.rows[0].address_id;
 const tx='0x'+'a'.repeat(64),hash='0x'+'b'.repeat(64);
 await db.query("INSERT INTO avis_core_v2.onchain_transactions(user_id,journal_id,tx_type,network,tx_hash,event_index,from_address,to_address,currency_code,amount,status,block_timestamp) VALUES($1,$2,'WALLET_DEPOSIT','ETHEREUM',$3,0,'sender','receiver','ETH',1,'CONFIRMED',now())",[issuer.userId,deposit,tx]);
 await db.query(`INSERT INTO avis_core_v2.crypto_wallet_deposits(user_id,account_id,address_id,asset_id,network,tx_hash,asset_key,currency_code,wallet_scope,decimals,amount,block_number,block_hash,finalized_block_number,finalized_block_hash,confirmations,receipt_digest,event_proofs,journal_id)
 VALUES($1,$2,$3,$4,'ETHEREUM',$5,'NATIVE','ETH','FUNDING',18,1,1,$6,20,$6,20,$7,'[{}]'::jsonb,$8)`,[issuer.userId,stock,address,asset,tx,hash,'a'.repeat(64),deposit]);
});
after(async()=>{await db?.close();});
test('exact acquisition cost and markup round up to the settlement cent',()=>{
 assert.deepEqual(priceBasket({quantity:'0.35',lotQuantity:'1',lotCost:'10000',markup:500,cardBps:200,fixedMinor:30}),{costMinor:'3500',markupMinor:'175',collectionCostMinor:'106',totalMinor:'3781',total:'37.81'});
});
test('unpriced external inventory and incomplete receipts produce no payable quote; only admins may configure cost',async()=>{
 const {token}=await engine.start(buyer);const inquiry=await order(token);assert.equal(inquiry.status,'SOURCING');
 await assert.rejects(order(token,'WIRE'),/BASKET_METHOD/);
 await assert.rejects(engine.registerLot(buyer,{},key()),/FORBIDDEN/);
 await assert.rejects(engine.setPolicy(buyer,{markupBps:9000,participationBps:9000},key()),/FORBIDDEN/);
 await assert.rejects(engine.registerLot(admin,{journalId:key(),fiat:'EUR',cost:'100.00',gasCost:'0.00',providerReference:'test'},key()),/BASKET_COST/);
 await assert.rejects(order(token,'CARD'),/BASKET_CARD/);
 const result=await engine.registerLot(admin,{journalId:deposit,fiat:'EUR',cost:'100.00',gasCost:'0.00',providerReference:'provider-order-1'},key());offer=result.id;
 await engine.setPolicy(admin,{markupBps:500,participationBps:2500},key());
 const quote=await engine.quote(token,{requestKey:inquiry.requestKey,asset:'ETH',network:'ETHEREUM',quantity:'0.2',fiat:'EUR',method:'ACCOUNT'});assert.equal(quote.id,inquiry.id);assert.equal(quote.total,'21.00');assert.equal(quote.markupBps,undefined);
 await assert.rejects(engine.confirmAccount(other,{id:quote.id,total:'21.00'}),/BASKET_ORDER/);
 const paid=await engine.confirmAccount(buyer,{id:quote.id,total:'21.00'});assert.equal(paid.status,'PAID');
 assert.equal((await engine.confirmAccount(buyer,{id:quote.id,total:'21.00'})).journalId,paid.journalId);
 assert.equal(Number((await db.query('SELECT remaining FROM avis_core_v2.crypto_basket_lots WHERE offer_id=$1',[offer])).rows[0].remaining),0.8);
 assert.equal((await order(token,'ACCOUNT','0.9')).status,'SOURCING');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM avis_core_v2.wallet_trading_delegations')).rows[0].n,0);
});
test('card funds a reserved wallet delivery exactly once, independent of a browser return',async()=>{
 await engine.setCard(admin,{fiat:'EUR',approvalReference:'test-only approved merchant',feeBps:100,fixedMinor:0},key());
 const {token}=await engine.start(buyer),r=await order(token,'CARD');
 await assert.rejects(engine.card((await engine.start(other)).token,r.id),/BASKET_ORDER/);
 assert.match((await engine.card(token,r.id)).checkoutUrl,/checkout\.stripe\.com/);
 const read=async()=>(await db.query('SELECT * FROM avis_core_v2.crypto_basket_orders WHERE order_id=$1',[r.id])).rows[0];
 assert.equal((await read()).settlement_journal,null);
 const event={id:'evt_cardbasket1',type:'checkout.session.completed',livemode:false,data:{object:{...session,payment_status:'paid',payment_intent:'pi_basket1'}}};
 await assert.rejects(engine.event({...event,data:{object:{...event.data.object,amount_total:1}}}),/STRIPE_EVENT_MISMATCH/);
 await engine.event(event);assert.equal((await read()).status,'PAID');const journal=(await read()).settlement_journal;
 assert.equal((await engine.event(event)).duplicate,true);assert.equal((await read()).settlement_journal,journal);
 await engine.event({id:'evt_dispute1',type:'charge.dispute.created',livemode:false,data:{object:{payment_intent:'pi_basket1'}}});assert.equal((await read()).status,'REVIEW');
});

test('an expired Stripe session releases only its reserved quantity and permits another sale',async()=>{
 const {token}=await engine.start(buyer),r=await order(token,'CARD','0.1');
 const original=stripe.fetcher;stripe.fetcher=async(url,options)=>{const response=await original(url,options);session.id='cs_test_Expired456';return response;};
 try{await engine.card(token,r.id);const before=(await db.query('SELECT remaining FROM avis_core_v2.crypto_basket_lots WHERE offer_id=$1',[offer])).rows[0].remaining;
  const expired={id:'evt_closed456',type:'checkout.session.expired',livemode:false,data:{object:{...session,payment_status:'unpaid'}}};
  await engine.event(expired);await engine.event(expired);
  const after=(await db.query('SELECT remaining FROM avis_core_v2.crypto_basket_lots WHERE offer_id=$1',[offer])).rows[0].remaining;
  assert.equal((Number(after)-Number(before)).toFixed(1),'0.1');assert.equal((await engine.orderForBuyer(buyer,r.id)).status,'EXPIRED');
 }finally{stripe.fetcher=original;}
});
test('a wire delivers crypto only after the matched ISO 20022 transfer is credited to the designated proceeds account',async()=>{
 const {buildPacs008,buildPacs002}=await import('../src/iso20022.mjs');
 const acct=(await db.query('SELECT abiq_iban FROM avis_core_v2.abiq_routing_bridge WHERE ledger_account_id=$1',[proceeds])).rows[0];
 const cash=await core.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName:'Wire test',bic:'TESTGB2LXXX',accountNumber:'TEST-123',currency:'EUR'},key());
 const profile=await core.registerBankConnector(admin,{profileId:'CRYPTO_WIRE_TEST',name:'Wire test',cashAccountId:cash.id,protocol:'SWIFT_ISO20022',localBic:'TESTDEFFXXX',peerBic:'TESTGB2LXXX',endpoint:'https://bank.invalid/iso20022',credentialReference:'AVIS_CONNECTOR_FIXTURE'},key());
 const account='DE89370400440532013000';
 await core.linkBankAccount(admin,{abiqIban:acct.abiq_iban,currency:'EUR',bankRoute:{accountType:'IBAN',accountNumber:account,country:'DE',bic:'TESTDEFFXXX',connectorCode:profile.id,providerAccountId:'wire-test',providerReference:'test-reference'}},key());
 const {token}=await engine.start(buyer),quoted=await order(token,'WIRE','0.05'),reserved=await engine.transfer(token,quoted.id);
 assert.equal(reserved.status,'AWAITING_TRANSFER');assert.equal(reserved.transfer.account,account);
 const reference=quoted.id.replaceAll('-','').toUpperCase(),uetr=key();
 const message={messageId:'basket-wire-1',uetr,endToEndId:reference,amount:quoted.total,currency:'EUR',senderBic:'TESTGB2LXXX',receiverBic:'TESTDEFFXXX',debtorName:'Buyer',debtorIban:'GB82WEST12345698765432',creditorName:'AVISPay PLC',creditorIban:account,reference};
 await core.receive(profile.id,await buildPacs008(message));await engine.recoverTransfers();
 assert.equal((await engine.orderForBuyer(buyer,quoted.id)).status,'AWAITING_TRANSFER');
 await core.receive(profile.id,await buildPacs002({...message,messageId:'basket-wire-2',status:'ACCC',bankReference:'WIRE-SETTLED'}));
 await engine.recoverTransfers();await engine.recoverTransfers();
 const r=(await db.query('SELECT * FROM avis_core_v2.crypto_basket_orders WHERE order_id=$1',[quoted.id])).rows[0];
 assert.equal(r.status,'PAID');assert.ok(r.funding_journal);
 assert.equal((await db.query('SELECT count(*)::int n FROM avis_core_v2.ledger_entries WHERE journal_id=$1',[r.settlement_journal])).rows[0].n,2);
});
test('POS acceptance applies to a particular network and only the owner can authorize a purchase with that wallet',async()=>{
 const asset=(await db.query("SELECT asset_id FROM avis_core_v2.crypto_assets WHERE currency_code='AG'")).rows[0];
 await db.query("UPDATE avis_core_v2.crypto_asset_networks SET approved=true,verified_at=now(),decimals=18 WHERE asset_id=$1 AND network='ETHEREUM'",[asset.asset_id]);
 await assert.rejects(engine.tender.configure(buyer,{assetId:asset.asset_id,network:'ETHEREUM',accepted:true},key()),/FORBIDDEN/);
 await engine.tender.configure(admin,{assetId:asset.asset_id,network:'ETHEREUM',accepted:true},key());
 const source=await core.networkAccount(db,'USER','AG','ETHEREUM','CRYPTO',buyer.customerUserId);
 const supply=await core.networkAccount(db,'HOT_WALLET','AG','ETHEREUM','TEST_AG');
 await core.post(db,admin,key(),'FIXTURE_AG','test',[entry(supply,'DEBIT','100'),entry(source,'CREDIT','100')]);
 const company=await core.networkAccount(db,'USER','AG','ETHEREUM','CRYPTO','1');
 await db.query('INSERT INTO avis_core_v2.crypto_sale_offers(offer_id,stock_account_id,proceeds_account_id,unit_price) VALUES($1,$2,$3,1)',[key(),company,proceeds]);
 const {token}=await engine.start(buyer);assert.equal((await engine.state(token)).wallets.some(w=>w.id===source),true);
 const input={requestKey:key(),asset:'ETH',network:'ETHEREUM',quantity:'0.01',fiat:'EUR',method:'CRYPTO',walletId:source};
 const quote=await engine.quote(token,input);assert.equal(quote.pay.asset,'AG');assert.ok(quote.fee);assert.ok(quote.principal);
 await engine.tender.configure(admin,{assetId:asset.asset_id,network:'ETHEREUM',accepted:false},key());
 await assert.rejects(engine.confirmAccount(buyer,{id:quote.id,total:quote.total,quantity:quote.pay.quantity,walletId:source}),/BASKET_WALLET/);
 await engine.tender.configure(admin,{assetId:asset.asset_id,network:'ETHEREUM',accepted:true},key());
 const paid=await engine.confirmAccount(buyer,{id:quote.id,total:quote.total,quantity:quote.pay.quantity,walletId:source});assert.equal(paid.status,'PAID');
});
test('MetaMask quotes identify the token by network and contract, cache briefly, and show gas once in one fee',async()=>{
 const {MetaMaskPricing,metaAsset}=await import('../src/metamask-pricing.mjs'),{breakdown}=await import('../src/checkout-crypto-tender.mjs');
 for(const [network,id] of Object.entries({BSC:'eip155:56/slip44:714',POLYGON:'eip155:137/slip44:966',AVALANCHE:'eip155:43114/slip44:9005',GNOSIS:'eip155:100/slip44:700',TRON:'tron:728126428/slip44:195'}))assert.equal(metaAsset(network),id);
 assert.equal(metaAsset('ETHEREUM','invalid'),null);
 let calls=0,t=1000;const pricing=new MetaMaskPricing({now:()=>t,fetcher:async url=>{calls++;assert.equal(url.origin,'https://price.api.cx.metamask.io');const id=url.searchParams.get('assetIds');return Response.json({[id]:{eur:100}});}});
 const first=await pricing.spot({network:'ETHEREUM'},'EUR');assert.equal(first.assetId,'eip155:1/slip44:60');await pricing.spot({network:'ETHEREUM'},'EUR');assert.equal(calls,1);t+=11000;await pricing.spot({network:'ETHEREUM'},'EUR');assert.equal(calls,2);
 const b=breakdown('1','1','10300','300','100',1000,0,0);assert.equal(b.principal,'100.00');assert.equal(b.fee,'13.30');assert.equal(b.total,'113.30');
});
test('the displayed fee uses the selected method and agrees with the binding treasury quote',async()=>{
 const {token}=await engine.start(buyer),input={asset:'ETH',network:'ETHEREUM',quantity:'0.01',fiat:'EUR'};
 for(const method of ['ACCOUNT','CARD']){
  const {preview}=await engine.market(token,{...input,method});
  const quote=await engine.quote(token,{...input,method,requestKey:key()});
  assert.equal(preview.fee,quote.fee);assert.equal(preview.total,quote.total);
 }
});
test('a storefront invoice is priced by the issuing store and cannot be marked paid before wallet authorization',async()=>{
 const {StoreWallet}=await import('../src/checkout-store-wallet.mjs'),{createHash}=await import('node:crypto');
 const invoice={id:key(),ref:'store-order-test',kind:'RETAIL',title:'Basket',fiat:'EUR',amountMinor:'125',expiresAt:new Date(Date.now()+3600000).toISOString()};
 const secret='9'.repeat(64),lookup=createHash('sha256').update(secret).digest('hex'),store=new StoreWallet(engine,{fetcher:async url=>Response.json(url.endsWith('terms')?invoice:{paid:true})});
 const {token}=await engine.start(buyer),claim={id:invoice.id,secret},session=await store.claim(token,claim),wallet=session.wallets.find(w=>w.asset==='AG');
 assert.ok(wallet);const quote=await store.quote(token,{...claim,amountMinor:'1',walletId:wallet.id});assert.equal(quote.principal,'1.25');assert.equal(quote.fee,'0.07');assert.equal(quote.total,'1.32');
 assert.equal((await store.receipt({id:invoice.id,lookup})).paid,false);
 const request={id:invoice.id,total:quote.total,quantity:quote.pay.quantity,walletId:wallet.id};
 await assert.rejects(store.confirm(other,request),/BASKET_ORDER/);await assert.rejects(store.confirm(buyer,{...request,quantity:'0.01'}),/BASKET_REVIEW/);
 await store.confirm(buyer,request);const paid=await store.receipt({id:invoice.id,lookup});assert.equal(paid.paid,true);assert.equal(paid.amountMinor,'125');
 await store.confirm(buyer,request);assert.equal((await store.receipt({id:invoice.id,lookup})).journal,paid.journal);
});

// The bank's own Purchase window (public/crypto-workspace.mjs): its card payment pays on Stripe's own page - the bank page runs no
// outside script - and comes back to that bank page, by Stripe's cancel link marked unpaid, where its buyer may open the same
// Stripe page again; a session opened for the AVIS.Land checkout keeps its return there.
test('a card payment from the bank Purchase window pays on Stripe\'s page and returns to that bank page',async()=>{
 const previous=stripe.env.STRIPE_PUBLISHABLE_KEY,sessionOf=async token=>(await db.query('SELECT return_origin FROM avis_core_v2.crypto_basket_sessions WHERE token_hash=$1',[createHash('sha256').update(token).digest('hex')])).rows[0];
 const original=stripe.fetcher,made={};let sessions=0;
 stripe.fetcher=async(url,options)=>{
  if(options.method==='GET')return {ok:true,json:async()=>made[decodeURIComponent(url.split('/').at(-1))]};
  const response=await original(url,options);session.id='cs_test_Window'+(++sessions);made[session.id]=session;return response;};
 stripe.env.STRIPE_PUBLISHABLE_KEY='pk_test_ExampleOnly';
 try{
  const customer=await core.openCustomer(admin,{fullName:'Window buyer',accountType:'PERSONAL',currencies:['EUR']},key()),windowBuyer={id:'customer-window',customerUserId:customer.userId};
  const {token}=await engine.start(windowBuyer,'https://bank.example.test');assert.equal((await sessionOf(token)).return_origin,'https://bank.example.test');
  const r=await order(token,'CARD','0.01');assert.equal(r.status,'QUOTED');
  assert.match((await engine.card(token,r.id)).checkoutUrl,/^https:\/\/checkout\.stripe\.com\//,'Stripe\'s own page, though an embedded form is configured');
  assert.equal(form.get('success_url'),'https://bank.example.test/?crypto_purchase='+r.id+'#wallets');assert.equal(form.get('ui_mode'),null);
  assert.equal(form.get('cancel_url'),'https://bank.example.test/?crypto_purchase='+r.id+'&card=cancelled#wallets','the cancel link marks the card unpaid');
  assert.match((await engine.cardForBuyer(windowBuyer,r.id)).checkoutUrl,/^https:\/\/checkout\.stripe\.com\//,'the buyer opens the same Stripe page again');
  assert.equal(sessions,1,'no second Stripe page for the same order');await assert.rejects(engine.cardForBuyer(buyer,r.id),/BASKET_ORDER/,'nobody else can');
  stripe.env.STRIPE_PUBLISHABLE_KEY=previous;
  const own=await engine.start(windowBuyer),other=await order(own.token,'CARD','0.01');assert.equal((await sessionOf(own.token)).return_origin,null);
  await engine.card(own.token,other.id);assert.equal(form.get('success_url'),'https://avis.land/avispay/checkout?source=crypto&own=1&order='+other.id);assert.equal(form.get('cancel_url'),form.get('success_url'));
  await assert.rejects(db.query("UPDATE avis_core_v2.crypto_basket_sessions SET return_origin='javascript:alert(1)' WHERE token_hash=$1",[createHash('sha256').update(token).digest('hex')]),/check constraint/i,'only an https page is kept');
 }finally{stripe.fetcher=original;if(previous===undefined)delete stripe.env.STRIPE_PUBLISHABLE_KEY;else stripe.env.STRIPE_PUBLISHABLE_KEY=previous;}
});
// A holder may buy back from its own offer now: only an INSTITUTION holder (AVISPay PLC) is ever an offer's seller, so this frees the
// bank's own-stock purchase in the Purchase window and nothing else (the bank owner: "Every user with his own accounts and own wallets
// must purchase or manage what he decided"). It used to reject BASKET_SELF for anything but the single bankHolder buying AG/AGi; a
// cross-user purchase (buyer not the seller) never reached that guard. Reserving the bank's own-wallet sale returns without a throw.
test('the Purchase window lets a holder buy back its own offer - the self-restriction is gone (previously BASKET_SELF)',async()=>{
 const r={order_id:key(),status:'QUOTED',expires_at:new Date(Date.now()+60000),buyer_id:'1',asset:'ETH',terms:{seller:'1',source:'WALLET'}};
 await engine.reserve(db,r);
});
// The bank owner: "And user must purchase as well AG and AGi" and "can we change the trading for AG and AGi in Swiss ... Then we
// asking 1 Swiss franc for each coin": the Purchase window sells them from the AVIS treasury's own stock at 1 Swiss franc each,
// in EUR, USD or GBP at that day's ECB rate - whatever unit price their sale offer names - booked like any other purchase. Then:
// "Purchase of all the coins ... the fees are a % scroller selection. The purchased coins must be end up in a Suspension wallet".
test('AG and AGi are purchased from the AVIS treasury at 1 Swiss franc each, in other currencies at the ECB rate, with the purchase fee, into the buyer\'s Suspense wallet',async()=>{
 const customer=await core.openCustomer(admin,{fullName:'AG buyer',accountType:'PERSONAL',currencies:['EUR','CHF']},key()),agBuyer={id:'customer-ag',customerUserId:customer.userId},cash={};
 for(const fiat of ['EUR','CHF']){cash[fiat]=await core.userFunding(db,customer.userId,fiat);
  await core.post(db,admin,key(),'FIXTURE_CASH','test',[entry(await core.system(db,'CORRESPONDENT_NOSTRO',fiat,'TEST','ASSET'),'DEBIT','50'),entry(cash[fiat],'CREDIT','50')]);}
 await db.query("UPDATE avis_core_v2.crypto_asset_networks SET approved=true,verified_at=now(),decimals=18 WHERE network='ETHEREUM' AND asset_id IN (SELECT asset_id FROM avis_core_v2.crypto_assets WHERE currency_code IN ('AG','AGi'))");
 const balance=async account=>Number((await db.query('SELECT available_balance FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[account])).rows[0].available_balance);
 await core.addCurrencies(admin,{userId:'1',currencies:['CHF']},key());
 for(const asset of ['AG','AGi']){
  const treasury=await core.networkAccount(db,'USER',asset,'ETHEREUM','CRYPTO','1');
  await core.post(db,admin,key(),'FIXTURE_'+asset,'test',[entry(await core.networkAccount(db,'HOT_WALLET',asset,'ETHEREUM','TEST_'+asset),'DEBIT','20'),entry(treasury,'CREDIT','20')]);
  for(const fiat of ['EUR','CHF'])await db.query('INSERT INTO avis_core_v2.crypto_sale_offers(offer_id,stock_account_id,proceeds_account_id,unit_price) VALUES($1,$2,$3,7)',[key(),treasury,await core.userFunding(db,'1',fiat)]);
 }
 const {token}=await engine.start(agBuyer,'https://bank.example.test'),state=await engine.state(token);
 assert.ok(['AG','AGi'].every(a=>state.assets.some(x=>x.asset===a&&x.network==='ETHEREUM')),'both are in the Purchase window\'s list');
 const price=async(asset,fiat)=>Number((await engine.market(token,{asset,network:'ETHEREUM',fiat})).rate).toFixed(6);
 assert.deepEqual([await price('AG','CHF'),await price('AGi','CHF')],['1.000000','1.000000'],'1 Swiss franc each');
 assert.deepEqual([await price('AG','EUR'),await price('AGi','USD')],['1.063830','1.117021'],'1 Swiss franc at the day\'s ECB rate (0.94 CHF and 1.05 USD per euro)');
 // The purchase fee the administrator set (5% here) is charged on AG and AGi as on every coin.
 for(const [asset,fiat,quantity,principal,fee,total] of [['AG','CHF','5','5.00','0.25','5.25'],['AGi','CHF','4','4.00','0.20','4.20'],['AG','EUR','5','5.32','0.27','5.59']]){
  const wallet=await core.networkAccount(db,'USER',asset,'ETHEREUM','CRYPTO',customer.userId),held=await suspenseAccount(db,{currency:asset,network:'ETHEREUM'});
  const before=[await balance(wallet),await balance(held)];
  const quote=await engine.quote(token,{requestKey:key(),asset,network:'ETHEREUM',quantity,fiat,method:'ACCOUNT'});
  assert.deepEqual([quote.status,quote.principal,quote.fee,quote.total],['QUOTED',principal,fee,total],asset+' in '+fiat+', not at the offer\'s own unit price');
  assert.equal((await engine.confirmAccount(agBuyer,{id:quote.id,total})).status,'PAID');
  assert.deepEqual([await balance(wallet)-before[0],await balance(held)-before[1]],[0,Number(quantity)],asset+' held in the coin\'s Suspense wallet, not yet in the wallet');
  // Kept there as the buyer's booking, until a bank administrator moves it into the buyer's wallet or takes it back.
  const booked=(await db.query("SELECT client_user_id::text AS client,quantity::numeric(38,4)::text AS q,state FROM avis_core_v2.crypto_suspense_bookings WHERE source='PURCHASE' AND source_ref=$1",[quote.id])).rows;
  assert.deepEqual(booked.map(row=>[row.client,row.q,row.state]),[[String(customer.userId),Number(quantity).toFixed(4),'OPEN']]);
 }
 assert.deepEqual([await balance(cash.CHF),await balance(cash.EUR)],[40.55,44.41],'paid from the buyer\'s AVISPay accounts');
 // Or into a Suspense wallet named by hand, picked in a bank administrator's Purchase window: one of the coin bought. A customer's
 // window neither lists the bank's Suspense wallets nor books into one picked.
 const mandate=(await db.query("INSERT INTO avis_core_v2.crypto_suspense_wallets(currency_code,reference,created_by) VALUES('AG','Client Mandate 7','test') RETURNING wallet_id")).rows[0].wallet_id;
 const named=await suspenseAccount(db,{currency:'AG',network:'ETHEREUM',walletId:mandate});
 assert.deepEqual((await engine.state(token)).suspenseWallets,[]);
 await assert.rejects(engine.quote(token,{requestKey:key(),asset:'AG',network:'ETHEREUM',quantity:'1',fiat:'CHF',method:'ACCOUNT',suspenseWallet:mandate}),error=>error.code==='BASKET_WALLET'&&error.field==='suspenseWallet');
 // The bank buys the coin from its own wallet into that named Suspense wallet, paid from a back-office account - no offer, no seller
 // (the bank owner: "Remove any offer or any similar does not exist", "The AGs sitting in the wallets").
 const {ensureLedgerAbiq}=await import('../src/avispay-core-accounts.mjs');
 const commonChf=await core.system(db,'COMMON_POOL','CHF','MANAGED:'+key());await ensureLedgerAbiq(db,commonChf);
 const heldChf=await core.system(db,'SUSPENSE_INBOUND','CHF','MANAGED:'+key());await ensureLedgerAbiq(db,heldChf);
 await core.post(db,admin,key(),'FIXTURE_CASH','fund common chf',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','CHF','TEST','ASSET'),'DEBIT','50'),entry(commonChf,'CREDIT','50')]);
 const bank=(await engine.start(admin,'https://bank.example.test')).token;
 assert.ok((await engine.state(bank)).suspenseWallets.some(w=>w.id===mandate&&w.asset==='AG'&&w.reference==='Client Mandate 7'));
 const picked=await engine.quote(bank,{requestKey:key(),asset:'AG',network:'ETHEREUM',quantity:'20',fiat:'CHF',method:'ACCOUNT',suspenseWallet:mandate});
 assert.equal((await engine.confirmAccount(admin,{id:picked.id,total:picked.total,sourceAccountId:commonChf})).status,'PAID');
 assert.equal(await balance(named),20);
 await assert.rejects(engine.quote(bank,{requestKey:key(),asset:'AGi',network:'ETHEREUM',quantity:'1',fiat:'CHF',method:'ACCOUNT',suspenseWallet:mandate}),error=>error.code==='BASKET_WALLET'&&error.field==='suspenseWallet');
 await assert.rejects(engine.quote(bank,{requestKey:key(),asset:'AG',network:'ETHEREUM',quantity:'1',fiat:'CHF',method:'ACCOUNT',suspenseWallet:'mandate'}),error=>error.code==='INVALID_FIELD');
});

// The bank owner buys AG for the bank itself from a back-office account: "Common purchase direct AG and payment landing in Suspense
// as it is to wait on NOSTRO clearing". A bank administrator's AVISPay-account purchase names which back-office account pays (the bank
// owner: "the selector from where to pay must be in the back office the common, the suspense or any account that belongs to treasury
// as AVISPay is the treasury system"); the whole payment is debited there and held in the registered Suspense cash account, not paid to
// the treasury proceeds account, while the AG goes to the Suspense wallet as every purchase does.
test('a bank administrator pays an AVISPay-account purchase from a chosen back-office account and the whole payment is held in the Suspense cash account',async()=>{
 const {ensureLedgerAbiq}=await import('../src/avispay-core-accounts.mjs');
 const balance=async id=>Number((await db.query('SELECT available_balance FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[id])).rows[0].available_balance);
 // AVISPay PLC's own Common and Suspense back-office EUR accounts, each with an ABIQ identifier; the Common account is funded.
 const common=await core.system(db,'COMMON_POOL','EUR','MANAGED:'+key());await ensureLedgerAbiq(db,common);
 const held=await core.system(db,'SUSPENSE_INBOUND','EUR','MANAGED:'+key());await ensureLedgerAbiq(db,held);
 await core.post(db,admin,key(),'FIXTURE_CASH','fund common',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','EUR','TEST','ASSET'),'DEBIT','100'),entry(common,'CREDIT','100')]);
 // The bank buys its own AG from its own treasury (the bank owner: "the AGs its our own assets and we pay ourselves"); with no purchase
 // fee the whole counter-value lands in Suspense. AG is priced from 1 Swiss franc at the day's ECB rate, whatever the offer's unit price.
 await db.query("UPDATE avis_core_v2.crypto_asset_networks SET approved=true,verified_at=now(),decimals=18 WHERE network='ETHEREUM' AND asset_id IN (SELECT asset_id FROM avis_core_v2.crypto_assets WHERE currency_code='AG')");
 const treasury=await core.networkAccount(db,'USER','AG','ETHEREUM','CRYPTO','1');
 await core.post(db,admin,key(),'FIXTURE_AG_TREASURY','stock',[entry(await core.networkAccount(db,'HOT_WALLET','AG','ETHEREUM','TEST_AG2'),'DEBIT','50'),entry(treasury,'CREDIT','50')]);
 await db.query('INSERT INTO avis_core_v2.crypto_sale_offers(offer_id,stock_account_id,proceeds_account_id,unit_price) VALUES($1,$2,$3,1)',[key(),treasury,await core.userFunding(db,'1','EUR')]);
 await engine.setPolicy(admin,{markupBps:0,participationBps:0},key());
 // The bank window lists the back-office accounts to pay from; a customer's window is never sent any.
 const {token}=await engine.start(admin,'https://bank.example.test'),state=await engine.state(token);
 assert.ok(state.payFromAccounts.some(a=>a.id===common&&a.currency==='EUR'),'the Common account is offered');
 assert.ok(state.payFromAccounts.some(a=>a.id===held),'the Suspense account is offered');
 const guard=await core.openCustomer(admin,{fullName:'Pay-from guard',accountType:'PERSONAL',currencies:['EUR']},key());
 assert.deepEqual((await engine.state((await engine.start({id:'customer-payfrom',customerUserId:guard.userId})).token)).payFromAccounts,[]);
 // Buy AG, paid from Common. With no fee the whole counter-value moves from Common into the Suspense cash account; the AG into the Suspense wallet.
 const quote=await engine.quote(token,{requestKey:key(),asset:'AG',network:'ETHEREUM',quantity:'10',fiat:'EUR',method:'ACCOUNT'});
 assert.equal(quote.fee,'0.00');
 const suspenseWallet=await suspenseAccount(db,{currency:'AG',network:'ETHEREUM'});
 const before=[await balance(common),await balance(held),await balance(suspenseWallet)];
 assert.equal((await engine.confirmAccount(admin,{id:quote.id,total:quote.total,sourceAccountId:common})).status,'PAID');
 assert.equal((before[0]-await balance(common)).toFixed(2),quote.total,'the whole payment left the Common account');
 assert.equal((await balance(held)-before[1]).toFixed(2),quote.total,'and is held in the Suspense cash account');
 assert.equal(await balance(suspenseWallet)-before[2],10,'the AG is in the Suspense wallet');
 // The settlement journal's cash side is exactly debit Common, credit the Suspense cash account - the treasury proceeds account is not paid now.
 const journal=(await db.query('SELECT settlement_journal FROM avis_core_v2.crypto_basket_orders WHERE order_id=$1',[quote.id])).rows[0].settlement_journal;
 const cash=(await db.query("SELECT a.account_id,e.direction,e.amount::numeric(38,2)::text AS amount FROM avis_core_v2.ledger_entries e JOIN avis_core_v2.ledger_accounts a USING(account_id) WHERE e.journal_id=$1 AND a.network IS NULL ORDER BY e.direction DESC",[journal])).rows;
 assert.deepEqual(cash.map(c=>[c.account_id,c.direction,c.amount]),[[common,'DEBIT',quote.total],[held,'CREDIT',quote.total]]);
 // A customer may not pay from a back-office account even if the id is supplied.
 const other=await core.openCustomer(admin,{fullName:'No treasury pay',accountType:'PERSONAL',currencies:['EUR']},key()),otherBuyer={id:'customer-no-treasury',customerUserId:other.userId};
 await core.post(db,admin,key(),'FIXTURE_CASH','test',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','EUR','TEST','ASSET'),'DEBIT','50'),entry(await core.userFunding(db,other.userId,'EUR'),'CREDIT','50')]);
 const theirs=await engine.start(otherBuyer),theirQuote=await engine.quote(theirs.token,{requestKey:key(),asset:'AG',network:'ETHEREUM',quantity:'1',fiat:'EUR',method:'ACCOUNT'});
 await assert.rejects(engine.confirmAccount(otherBuyer,{id:theirQuote.id,total:theirQuote.total,sourceAccountId:common}),/BASKET_ORDER/);
});

// The bank's own Purchase window sells any coin straight from the bank's own wallet. The bank owner: "Remove any offer or any similar
// does not exist", "The AGs sitting in the wallets", "No default as this must be for all Crypto not for AG only", "There is not credit
// nothing no balance", "No owner verification nothing just simply 1:1 ... change rate", "How much is in the wallet it is not of your
// concern". So no sale offer is registered and no coin stock is funded: the coin is sold 1:1 at its change rate (AG and AGi 1 Swiss
// franc, every other coin its market rate), sourced from the bank's own supply wallet (which may run negative) into the Suspense wallet,
// paid from a chosen back-office account. The only thing that can stop a booking is that account not holding enough.
test('the bank Purchase window sells any coin from the bank\'s own wallet with no offer and no coin balance; only the pay-from account must hold enough',async()=>{
 const {ensureLedgerAbiq}=await import('../src/avispay-core-accounts.mjs');
 const balance=async id=>Number((await db.query('SELECT available_balance FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[id])).rows[0].available_balance);
 // A coin the bank has never registered a sale offer for (AG on a fresh network) and a brand-new market coin - neither has any offer or stock.
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,decimals,approved,verified_at) SELECT asset_id,'POLYGON',18,true,now() FROM avis_core_v2.crypto_assets WHERE currency_code='AG' ON CONFLICT(asset_id,network) DO UPDATE SET approved=true,verified_at=now(),decimals=18");
 await db.query("INSERT INTO avis_core_v2.crypto_assets(asset_id,currency_code,name,source) VALUES('basket-bnkx','BNKX','Bank coin','TEST') ON CONFLICT(currency_code) DO NOTHING");
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,decimals,approved,verified_at) SELECT asset_id,'POLYGON',18,true,now() FROM avis_core_v2.crypto_assets WHERE currency_code='BNKX' ON CONFLICT(asset_id,network) DO UPDATE SET approved=true,verified_at=now(),decimals=18");
 // AVISPay PLC's own Common and Suspense EUR back-office accounts, each with an ABIQ identifier; the Common account is funded.
 const common=await core.system(db,'COMMON_POOL','EUR','MANAGED:'+key());await ensureLedgerAbiq(db,common);
 const held=await core.system(db,'SUSPENSE_INBOUND','EUR','MANAGED:'+key());await ensureLedgerAbiq(db,held);
 await core.post(db,admin,key(),'FIXTURE_CASH','fund common',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','EUR','TEST','ASSET'),'DEBIT','1000'),entry(common,'CREDIT','1000')]);
 await engine.setPolicy(admin,{markupBps:0,participationBps:0},key());
 const {token}=await engine.start(admin,'https://bank.example.test');
 // AG is priced 1 Swiss franc at the day's ECB rate (0.94 CHF per euro) with no offer anywhere.
 assert.equal(Number((await engine.market(token,{asset:'AG',network:'POLYGON',fiat:'EUR'})).rate).toFixed(6),'1.063830');
 const agQuote=await engine.quote(token,{requestKey:key(),asset:'AG',network:'POLYGON',quantity:'10',fiat:'EUR',method:'ACCOUNT'});
 assert.deepEqual([agQuote.status,agQuote.principal,agQuote.fee,agQuote.total],['QUOTED','10.64','0.00','10.64'],'AG quoted from the wallet, no offer');
 // A market coin the same way, at its market rate (100 here), again with no offer and no stock.
 const coinQuote=await engine.quote(token,{requestKey:key(),asset:'BNKX',network:'POLYGON',quantity:'3',fiat:'EUR',method:'ACCOUNT'});
 assert.deepEqual([coinQuote.status,coinQuote.total],['QUOTED','300.00'],'every coin, not AG only');
 // The order carries no offer and sources from the bank's own supply wallet.
 const supply=await core.networkAccount(db,'HOT_WALLET','AG','POLYGON','BANK_COIN_SUPPLY');
 const suspense=await suspenseAccount(db,{currency:'AG',network:'POLYGON'});
 const before=[await balance(common),await balance(held),await balance(suspense),await balance(supply)];
 assert.equal(before[3],0,'the supply wallet is empty - no coin is pre-funded');
 const row=(await db.query('SELECT offer_id,terms FROM avis_core_v2.crypto_basket_orders WHERE order_id=$1',[agQuote.id])).rows[0];
 assert.equal(row.offer_id,null);assert.equal(row.terms.source,'WALLET');
 // Paid from the Common account: the whole counter-value leaves Common into the Suspense cash account, the AG into the Suspense wallet;
 // the bank's own supply wallet simply runs negative - its balance is no gate.
 assert.equal((await engine.confirmAccount(admin,{id:agQuote.id,total:'10.64',sourceAccountId:common})).status,'PAID');
 assert.deepEqual([
  (before[0]-await balance(common)).toFixed(2),(await balance(held)-before[1]).toFixed(2),
  await balance(suspense)-before[2],await balance(supply)-before[3]
 ],['10.64','10.64',10,-10],'Common paid, Suspense cash holds it, AG in the Suspense wallet, supply wallet negative');
 // The purchased coin is kept as the bank's own booking until a bank administrator moves or takes it back.
 const booked=(await db.query("SELECT quantity::numeric(38,4)::text AS q,state FROM avis_core_v2.crypto_suspense_bookings WHERE source='PURCHASE' AND source_ref=$1",[agQuote.id])).rows;
 assert.deepEqual(booked.map(b=>[b.q,b.state]),[['10.0000','OPEN']]);
 // The administrator's purchase fee %, when set, applies to a wallet coin too.
 await engine.setPolicy(admin,{markupBps:250,participationBps:0},key());
 assert.ok(Number((await engine.quote(token,{requestKey:key(),asset:'AG',network:'POLYGON',quantity:'10',fiat:'EUR',method:'ACCOUNT'})).fee)>0,'the fee % applies to every coin');
 await engine.setPolicy(admin,{markupBps:0,participationBps:0},key());
 // When the pay-from account does not hold enough, the booking cannot happen (nothing is booked, the supply wallet is untouched).
 const poor=await core.system(db,'COMMON_POOL','EUR','MANAGED:'+key());await ensureLedgerAbiq(db,poor);
 await core.post(db,admin,key(),'FIXTURE_CASH','fund poor',[entry(await core.system(db,'CORRESPONDENT_NOSTRO','EUR','TEST','ASSET'),'DEBIT','50'),entry(poor,'CREDIT','50')]);
 const big=await engine.quote(token,{requestKey:key(),asset:'BNKX',network:'POLYGON',quantity:'3',fiat:'EUR',method:'ACCOUNT'});
 const supplyBnkx=await core.networkAccount(db,'HOT_WALLET','BNKX','POLYGON','BANK_COIN_SUPPLY');
 await assert.rejects(engine.confirmAccount(admin,{id:big.id,total:'300.00',sourceAccountId:poor}),e=>e.code==='INSUFFICIENT_FUNDS');
 assert.equal(await balance(supplyBnkx),0,'no coin left the supply wallet when the account was short');
 assert.equal((await engine.orderForBuyer(admin,big.id)).status,'QUOTED');
});

test('a security wallet purchase session binds the quote and settlement to its Solana custody account',async()=>{
 const {cryptoLedgerAccount}=await import('../src/crypto/rolling-ledger.mjs');
 const currency='AVRT-20261129-123ABC',assetId='rolling:'+currency;
 await db.query("INSERT INTO avis_core_v2.crypto_assets(asset_id,currency_code,name,source) VALUES($1,$2,'Test security','SECURITY')",[assetId,currency]);
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,decimals,approved,verified_at) VALUES($1,'SOLANA',6,true,now())",[assetId]);
 const account=await cryptoLedgerAccount(db,{userId:buyer.customerUserId,currency,network:'SOLANA',scope:'CUSTODY'});
 await assert.rejects(engine.start(other,null,account),/CRYPTO_WALLET_REQUIRED/);
 const {token}=await engine.start(buyer,null,account);
 assert.deepEqual((await engine.state(token)).assets.map(a=>[a.asset,a.network]),[[currency,'SOLANA']]);
 await assert.rejects(order(token),/BASKET_WALLET/);
 const inquiry=await engine.quote(token,{requestKey:key(),asset:currency,network:'SOLANA',quantity:'1',fiat:'EUR',method:'ACCOUNT'});
 assert.equal(inquiry.status,'SOURCING');
 const stockAccount=await cryptoLedgerAccount(db,{userId:issuer.userId,currency,network:'SOLANA',scope:'CUSTODY'});
 const proceedsAccount='TN89AVIP000978000011000101';
 const offerInput={stockAccountId:stockAccount,proceedsAccount,fiatCurrency:'EUR',unitPrice:'3'};
 await assert.rejects(core.registerCryptoOffer(admin,offerInput,key()),/CRYPTO_STOCK_REQUIRED/);
 const security=(await db.query("INSERT INTO avis_core_v2.portfolio_securities(name,short_name,currency_code,denomination,quote_basis,kind,source,created_by) VALUES('Test shares','T','EUR',1,'UNIT','share','MANUAL','test') RETURNING security_id")).rows[0];
 const position=(await db.query("INSERT INTO avis_core_v2.portfolio_positions(user_id,security_id,quantity,issuing_price,market_price) VALUES($1,$2,1,3,3) RETURNING position_id",[issuer.userId,security.security_id])).rows[0];
 const mint='test-fixture-security-mint';
 await db.query("UPDATE avis_core_v2.crypto_asset_networks SET contract_address=$2 WHERE asset_id=$1 AND network='SOLANA'",[assetId,mint]);
 const journal=await core.post(db,admin,key(),'SECURITY_TOKEN_MINT',currency,[entry(await core.networkAccount(db,'HOT_WALLET',currency,'SOLANA','TEST'),'DEBIT','1'),entry(stockAccount,'CREDIT','1')]);
 const wallet=(await db.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES($1,'SOLANA','security-sale-test-receiver') RETURNING address_id",[issuer.userId])).rows[0];
 await db.query(`INSERT INTO avis_core_v2.solana_rolling_issuances(record_id,token_name,position_id,source_quantity,address_id,wallet_address,mint,token_account,signature,transaction_base64,last_valid_height,status,journal_id)
 VALUES($1,'Test security',$2,1,$3,'security-sale-test-receiver',$4,'fixture-account','fixture-signature','Zg==',1,'BOOKED',$5)`,[currency,position.position_id,wallet.address_id,mint,journal]);
 await core.registerCryptoOffer(admin,offerInput,key());
 const quoteInput={asset:currency,network:'SOLANA',quantity:'1',fiat:'EUR',method:'ACCOUNT'};
 const ownSession=await engine.start(other,null,stockAccount);
 assert.equal((await engine.quote(ownSession.token,{...quoteInput,requestKey:key()})).status,'SOURCING');
 const price=await engine.market(token,quoteInput);assert.equal(Number(price.rate),3);
 const quote=await engine.quote(token,{...quoteInput,requestKey:inquiry.requestKey});
 assert.equal(quote.status,'QUOTED');assert.equal(quote.total,'3.00');
 const result=await engine.confirmAccount(buyer,{id:quote.id,total:quote.total});assert.equal(result.status,'PAID');
 assert.equal((await engine.confirmAccount(buyer,{id:quote.id,total:quote.total})).journalId,result.journalId);
 const balance=async id=>Number((await db.query('SELECT available_balance FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[id])).rows[0].available_balance);
 assert.equal(await balance(stockAccount),0);assert.equal(await balance(account),1);
 assert.equal((await engine.quote(token,{...quoteInput,requestKey:key()})).status,'SOURCING');
});
