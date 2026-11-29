import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {CryptoChainActions} from '../src/crypto-chain-actions.mjs';
import {CustomerAccess} from '../src/customer-access.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';
import {robotWalletAllowance} from '../src/robot-wallet-allowance.mjs';
import {suspenseAccount,bookSuspense,suspenseRows} from '../src/crypto-suspense.mjs';

// The Suspense wallets (migration 073, src/crypto-suspense.mjs). The bank owner: "Account holders are SUSPENSE", "A suspense account
// has not owner", "In suspense are all the same as in the main scroller", "We should a reference field adding for manually a name",
// "There is no settlement then we book the common to suspense until we get clearing", and "when finally the settlement on NOSTRO
// not can completed then we take it back". A Suspense wallet is the bank's own (AVISPay PLC, holder 1), shown as SUSPENSE; what is
// booked into it waits there for its client until a bank administrator moves it into the client's wallet, or takes it back.
let pool,db,core,access;
const admin={id:'suspense-admin',admin:true},key=()=>randomUUID(),customer={id:'customer-two',admin:false,customerUserId:'2'};
const balance=async accountId=>(await pool.query('SELECT available_balance::numeric(38,4)::text AS b FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[accountId])).rows[0].b;
const booking=async id=>(await pool.query('SELECT state,target_account_id,closed_journal_id FROM avis_core_v2.crypto_suspense_bookings WHERE booking_id=$1',[id])).rows[0];
const custodyOf=(currency,network)=>cryptoLedgerAccount(pool,{owner:'HOT_WALLET',currency,network,bucket:'CHAIN_CUSTODY',category:'ASSET'});
before(async()=>{
 if(process.env.TEST_DATABASE_URL){assert.equal(new URL(process.env.TEST_DATABASE_URL).pathname,'/avispay_ci');pool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};}
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}
 core=new CryptoChainActions(pool,{secretEnv:{AVIS_OFFLINE_SIGNING_KEY:'suspense-test-key-never-used-outside-isolated-tests'},chain:{inspectAsset:async()=>({decimals:18}),check:async()=>({chainId:1})}});
 access=new CustomerAccess(core);
 await pool.query("UPDATE avis_core_v2.crypto_asset_networks SET approved=true,verified_at=now() WHERE (asset_id,network) IN (('avis-green','ETHEREUM'),('usd-coin','ETHEREUM'),('usd-coin','SOLANA'))");
});
after(async()=>{if(db)await db.close();else await pool.end();});

// A conversion as the FinTerminal books one: out of the bank's custody on the chain into a Suspense wallet, for a client.
async function converted(currency,network,amount,{walletId=null,clientUserId=null,clientLabel='Example Debtor GmbH'}={}){
 const suspense=await suspenseAccount(pool,{currency,network,walletId}),custody=await custodyOf(currency,network);
 const ref=key(),journalId=await core.post(pool,admin,ref,'FIXTURE_SUSPENSE','test',[{accountId:custody,direction:'DEBIT',amount},{accountId:suspense,direction:'CREDIT',amount}]);
 await bookSuspense(pool,{accountId:suspense,clientUserId,clientLabel,quantity:amount,source:'CONVERSION',sourceRef:ref,journalId});
 const bookingId=(await pool.query('SELECT booking_id FROM avis_core_v2.crypto_suspense_bookings WHERE journal_id=$1',[journalId])).rows[0].booking_id;
 return {suspense,custody,journalId,bookingId};
}

test('a Suspense wallet is the bank\'s own, shown as SUSPENSE, with its bookings; never in the wallet scroller, and no customer has one',async()=>{
 const {suspense,bookingId}=await converted('AG','ETHEREUM','935.3',{clientUserId:'2'});
 const rows=(await core.list(admin,'cryptosuspense')).filter(row=>row.account_id===suspense);
 assert.deepEqual(rows.map(row=>[row.full_name,String(row.user_id),row.currency_code,row.network,row.wallet_scope,row.reference,Number(row.available_balance)]),
  [['SUSPENSE','1','AG','ETHEREUM','SUSPENSE',null,935.3]]);
 // Each booking waits on the card with its client and the amount.
 assert.deepEqual(rows[0].bookings.map(b=>[b.bookingId,b.client,b.clientUserId,Number(b.quantity),b.source]),[[bookingId,'Frontend user','2',935.3,'CONVERSION']]);
 assert.ok(!(await core.list(admin,'cryptowallets')).some(row=>row.account_id===suspense),'not in the wallet scroller');
 assert.deepEqual(await access.list(customer,'cryptosuspense'),[]);
});

test('a coin added to the wallet scroller has its Suspense wallet on each of its chains, at 0',async()=>{
 await core.activateCrypto(admin,{userId:'2',assetId:'usd-coin'},key());
 const rows=(await suspenseRows(pool)).filter(row=>row.currency_code==='USDC'&&row.reference===null);
 assert.deepEqual(rows.map(row=>[row.network,Number(row.available_balance),row.bookings.length]).sort(),[['ETHEREUM',0,0],['SOLANA',0,0]]);
});

test('"＋ Add currency" on the Suspense row: a coin named by hand in its Reference field, on each chain the coin is accepted on',async()=>{
 const made=await core.createSuspenseWallet(admin,{assetId:'usd-coin',reference:' Client Mandate 7 '},key());
 assert.deepEqual([made.currency,made.reference,made.accounts.map(a=>a.network)],['USDC','Client Mandate 7',['ETHEREUM','SOLANA']]);
 const rows=(await suspenseRows(pool)).filter(row=>row.wallet_id===made.walletId);
 assert.deepEqual(rows.map(row=>[row.full_name,row.reference,row.network,Number(row.available_balance),row.wallet_visible]),
  [['SUSPENSE','Client Mandate 7','ETHEREUM',0,true],['SUSPENSE','Client Mandate 7','SOLANA',0,true]]);
 // A name once per coin; without a name, the coin's own wallet, as it is.
 await assert.rejects(core.createSuspenseWallet(admin,{assetId:'usd-coin',reference:'client mandate 7'},key()),error=>error.code==='CRYPTO_SUSPENSE_EXISTS'&&error.status===409);
 const own=await core.createSuspenseWallet(admin,{assetId:'usd-coin',reference:''},key());
 assert.equal(own.reference,null);assert.notEqual(own.walletId,made.walletId);
 await assert.rejects(core.createSuspenseWallet(admin,{assetId:'tether',reference:'Mandate'},key()),error=>error.code==='CRYPTO_APPROVAL_REQUIRED');
 await assert.rejects(core.createSuspenseWallet(admin,{assetId:'usd-coin',reference:'x'.repeat(81)},key()),error=>error.code==='INVALID_FIELD');
 await assert.rejects(access.invoke(customer,'createSuspenseWallet',{assetId:'usd-coin',reference:'Mine'},key()),/FORBIDDEN/);
});

test('clearing come, a booking is moved into the client\'s wallet - the holder it was booked for, or the one named - once',async()=>{
 const wallet=await cryptoLedgerAccount(pool,{userId:'2',currency:'AG',network:'ETHEREUM'}),had=Number(await balance(wallet));
 const first=await converted('AG','ETHEREUM','250',{clientUserId:'2'}),k=key(),held=Number(await balance(first.suspense));
 const moved=await core.releaseSuspense(admin,{bookingId:first.bookingId},k);
 assert.deepEqual([moved.accountId,moved.userId,moved.currency,moved.network,Number(moved.quantity)],[wallet,'2','AG','ETHEREUM',250]);
 assert.deepEqual([Number(await balance(first.suspense)),Number(await balance(wallet))],[held-250,had+250]);
 assert.deepEqual(await booking(first.bookingId),{state:'CLEARED',target_account_id:wallet,closed_journal_id:moved.journalId});
 assert.equal((await pool.query('SELECT event_type FROM avis_core_v2.ledger_journals WHERE journal_id=$1',[moved.journalId])).rows[0].event_type,'CRYPTO_SUSPENSE_RELEASE');
 // The same request again is the same move; a booking cleared is no longer open.
 assert.deepEqual(await core.releaseSuspense(admin,{bookingId:first.bookingId},k),moved);
 await assert.rejects(core.releaseSuspense(admin,{bookingId:first.bookingId},key()),error=>error.code==='CRYPTO_SUSPENSE_BOOKING'&&error.status===409);
 // Booked by the transfer's name alone, the administrator names the account holder.
 const named=await converted('AG','ETHEREUM','4.5');
 await assert.rejects(core.releaseSuspense(admin,{bookingId:named.bookingId},key()),error=>error.code==='CRYPTO_SUSPENSE_CLIENT');
 await assert.rejects(core.releaseSuspense(admin,{bookingId:named.bookingId,userId:'987654'},key()),error=>error.code==='ABIQ_CUSTOMER_NOT_FOUND');
 const into=await core.releaseSuspense(admin,{bookingId:named.bookingId,userId:'2'},key());
 assert.deepEqual([into.accountId,Number(await balance(wallet))],[wallet,had+254.5]);
 await assert.rejects(core.releaseSuspense(admin,{bookingId:randomUUID()},key()),error=>error.code==='CRYPTO_SUSPENSE_BOOKING'&&error.status===404);
});

test('no clearing, a booking is taken back: all its journal booked is booked back, out of Suspense to the bank\'s common',async()=>{
 const own=await suspenseAccount(pool,{currency:'USDC',network:'SOLANA'}),custody=await custodyOf('USDC','SOLANA');
 const was=[await balance(own),await balance(custody)];
 const {suspense,journalId,bookingId}=await converted('USDC','SOLANA','40');
 assert.equal(suspense,own);assert.notDeepEqual([await balance(own),await balance(custody)],was);
 const back=await core.returnSuspense(admin,{bookingId},key());
 assert.deepEqual([await balance(own),await balance(custody)],was);
 assert.equal((await pool.query('SELECT reverses_journal_id FROM avis_core_v2.ledger_journals WHERE journal_id=$1',[back.journalId])).rows[0].reverses_journal_id,journalId);
 assert.equal((await booking(bookingId)).state,'RETURNED');
 await assert.rejects(core.returnSuspense(admin,{bookingId},key()),error=>error.code==='CRYPTO_SUSPENSE_BOOKING'&&error.status===409);
 await assert.rejects(core.releaseSuspense(admin,{bookingId,userId:'2'},key()),error=>error.code==='CRYPTO_SUSPENSE_BOOKING'&&error.status===409);
});

test('only a bank administrator moves or takes back a booking',async()=>{
 const {bookingId,suspense}=await converted('USDC','ETHEREUM','5',{clientUserId:'2'}),held=await balance(suspense);
 for(const method of ['releaseSuspense','returnSuspense'])await assert.rejects(access.invoke(customer,method,{bookingId},key()),/FORBIDDEN/);
 for(const method of ['releaseSuspense','returnSuspense'])await assert.rejects(core[method]({id:'customer-admin',admin:true,customerUserId:'2'},{bookingId},key()),/FORBIDDEN/);
 await assert.rejects(core.releaseSuspense(admin,{bookingId:'suspense'},key()),error=>error.code==='INVALID_FIELD');
 await assert.rejects(core.releaseSuspense(admin,{bookingId,userId:'two'},key()),error=>error.code==='INVALID_FIELD');
 assert.deepEqual([await balance(suspense),(await booking(bookingId)).state],[held,'OPEN']);
});

test('what a client\'s own Suspense wallet held (bank PR #167) is carried into the coin\'s Suspense wallet as a booking for that client',async()=>{
 const legacy=await cryptoLedgerAccount(pool,{userId:'2',currency:'AG',network:'ETHEREUM',scope:'SUSPENSE'});
 await core.post(pool,admin,key(),'FIXTURE_SUSPENSE','test',[{accountId:await custodyOf('AG','ETHEREUM'),direction:'DEBIT',amount:'12'},{accountId:legacy,direction:'CREDIT',amount:'12'}]);
 const own=await suspenseAccount(pool,{currency:'AG',network:'ETHEREUM'}),held=Number(await balance(own));
 // The migration's step, run again as it ran on the bank's ledger.
 const sql=await readFile(new URL('../migrations/073_suspense_without_owner.sql',import.meta.url),'utf8'),step=sql.slice(sql.indexOf('DO $$'));
 await pool.query(step);
 assert.deepEqual([await balance(legacy),Number(await balance(own))],['0.0000',held+12]);
 const carried=(await pool.query("SELECT booking_id,account_id,client_user_id::text AS client,quantity::numeric(38,4)::text AS q FROM avis_core_v2.crypto_suspense_bookings WHERE source='CARRIED' AND source_ref=$1",[legacy])).rows[0];
 assert.deepEqual([carried.account_id,carried.client,carried.q],[own,'2','12.0000']);
 // Carried, it is moved into the client's wallet; it is not taken back into a client's Suspense wallet no one sees any more.
 await assert.rejects(core.returnSuspense(admin,{bookingId:carried.booking_id},key()),error=>error.code==='CRYPTO_SUSPENSE_CARRIED'&&error.status===409);
 assert.equal((await core.releaseSuspense(admin,{bookingId:carried.booking_id},key())).userId,'2');
 // Run once more, nothing is carried twice.
 await pool.query(step);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM avis_core_v2.crypto_suspense_bookings WHERE source='CARRIED'")).rows[0].n,1);
});

// The bank owner: "Add standard tools as the minting must have liberty": a Suspense wallet's coins are allocated to the trading robot
// and released from it as any wallet's, and count toward the bank's robot allowance - by a bank administrator alone.
test('the bank allocates a Suspense wallet to the trading robot and releases it; a customer neither allocates, selects nor releases it',async()=>{
 const {suspense}=await converted('SOL','SOLANA','12'),bank={id:'customer-one',admin:false,customerUserId:'1'},held=Number(await balance(suspense));
 await assert.rejects(access.invoke(bank,'delegateWalletTrading',{accountId:suspense,amount:'2',consent:true},key()),/FORBIDDEN/);
 await assert.rejects(core.delegateWalletTrading({id:'customer-admin',admin:true,customerUserId:'1'},{accountId:suspense,amount:'2',consent:true},key()),/FORBIDDEN/);
 const allocated=await core.delegateWalletTrading(admin,{accountId:suspense,amount:'5',consent:true},key());
 assert.deepEqual([allocated.accountId,Number(allocated.delegated),Number(allocated.available)],[suspense,5,held-5]);
 assert.ok((await core.list(admin,'tradingallowances')).some(row=>row.account_id===suspense));
 assert.ok(!(await access.list(bank,'tradingallowances')).some(row=>row.account_id===suspense));
 await assert.rejects(access.invoke(bank,'selectWalletTrading',{accountId:suspense,enabled:true,expectedVersion:0},key()),/FORBIDDEN/);
 assert.equal((await core.selectWalletTrading(admin,{accountId:suspense,enabled:true,expectedVersion:0},key())).enabled,true);
 const allowance=await robotWalletAllowance(pool,{user_id:'1',base_asset:'SOL'});
 assert.deepEqual([allowance.governed,Number(allowance.quantity)],[true,5]);
 await assert.rejects(access.invoke(bank,'revokeWalletTrading',{delegationId:allocated.delegationId},key()),/FORBIDDEN/);
 const released=await core.revokeWalletTrading(admin,{delegationId:allocated.delegationId},key());
 assert.deepEqual([released.state,Number(released.available),Number(await balance(suspense))],['REVOKED',held,held]);
});

// Sent out on a chain the bank sends on by hand: by the bank alone, and only to an address - never into another holder's wallet.
test('the bank sends a Suspense wallet\'s coin out to an address; a customer cannot, nor is it sent to another holder',async()=>{
 const {suspense}=await converted('EURC','SOLANA','9'),before=Number(await balance(suspense)),bank={id:'customer-one',admin:false,customerUserId:'1'};
 const out={method:'CRYPTO',cryptoAccount:suspense,cryptoDestination:'EXTERNAL',cryptoAddress:'ExampleSolanaAddress1111111111',receiverName:'Withdrawal',amount:'4',reference:'Withdrawal'};
 await assert.rejects(access.invoke(bank,'preparePayment',out,key()),/FORBIDDEN/);
 await assert.rejects(core.preparePayment(admin,{...out,cryptoDestination:'INTERNAL',receiverUserId:'2'},key()),error=>error.code==='INVALID_FIELD'&&error.field==='cryptoDestination');
 const review=await core.preparePayment(admin,out,key());
 assert.deepEqual([review.mode,review.instruction.currency,review.instruction.network],['MANUAL','EURC','SOLANA']);
 await core.confirmPayment(admin,{requestId:review.id,messageHash:review.messageHash},key());
 assert.deepEqual([Number(await balance(suspense)),(await core.paymentRequest(admin,review.id)).status],[before-4,'OUTGOING']);
});

// The bank owner: "Suspense account are having all the standard tools" - a Suspense card is removed from its scroller as any wallet
// card is, its account and holding kept, and shown again.
test('a Suspense card is removed from its scroller and shown again by the administrator, its holding kept',async()=>{
 const {suspense}=await converted('AG','ETHEREUM','7'),held=await balance(suspense);
 await core.setCryptoWalletVisibility(admin,{accountId:suspense,visible:false},key());
 assert.equal((await core.list(admin,'cryptosuspense')).find(row=>row.account_id===suspense).wallet_visible,false);
 await core.setCryptoWalletVisibility(admin,{accountId:suspense,visible:true},key());
 assert.deepEqual([(await core.list(admin,'cryptosuspense')).find(row=>row.account_id===suspense).wallet_visible,await balance(suspense)],[true,held]);
});
