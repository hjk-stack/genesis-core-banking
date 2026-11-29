import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {CryptoChainActions} from '../src/crypto-chain-actions.mjs';
import {CustomerAccess} from '../src/customer-access.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';
import {robotWalletAllowance} from '../src/robot-wallet-allowance.mjs';

// Suspense wallets. The bank owner: "All purchase or conversion into crypto goes to suspense wallets into a new scroller below
// Convert "portfolio securities" ... exactly like the principal scroller but these are Suspense Wallets", and "The conversion is
// another step and will be done probably manually": a coin bought or converted is held in its holder's Suspense wallet until a bank
// administrator moves it into the holder's wallet by hand.
let pool,db,core,access;
const admin={id:'suspense-admin',admin:true},key=()=>randomUUID();
const balance=async accountId=>(await pool.query('SELECT available_balance::numeric(38,4)::text AS b FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[accountId])).rows[0].b;
before(async()=>{
 if(process.env.TEST_DATABASE_URL){assert.equal(new URL(process.env.TEST_DATABASE_URL).pathname,'/avispay_ci');pool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};}
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}
 core=new CryptoChainActions(pool,{secretEnv:{AVIS_OFFLINE_SIGNING_KEY:'suspense-test-key-never-used-outside-isolated-tests'},chain:{inspectAsset:async()=>({decimals:18}),check:async()=>({chainId:1})}});
 access=new CustomerAccess(core);
});
after(async()=>{if(db)await db.close();else await pool.end();});

// A coin held in a holder's Suspense wallet, as a purchase or a conversion books it: out of the bank's custody on its chain.
async function held(userId,currency,network,amount){
 const suspense=await cryptoLedgerAccount(pool,{userId,currency,network,scope:'SUSPENSE'});
 const custody=await cryptoLedgerAccount(pool,{owner:'HOT_WALLET',currency,network,bucket:'CHAIN_CUSTODY',category:'ASSET'});
 await core.post(pool,admin,key(),'FIXTURE_SUSPENSE','test',[{accountId:custody,direction:'DEBIT',amount},{accountId:suspense,direction:'CREDIT',amount}]);
 return suspense;
}

test('a Suspense wallet is listed in a view of its own, never among the wallet scroller\'s; a customer sees only their own',async()=>{
 const ag=await held('2','AG','ETHEREUM','935.3'),other=await held('1','EURC','SOLANA','10');
 const listed=(await core.list(admin,'cryptosuspense')).map(row=>[row.account_id,row.currency_code,row.network,row.wallet_scope,Number(row.available_balance)]);
 assert.deepEqual(listed.filter(row=>[ag,other].includes(row[0])).sort(),[[ag,'AG','ETHEREUM','SUSPENSE',935.3],[other,'EURC','SOLANA','SUSPENSE',10]].sort());
 assert.ok(!(await core.list(admin,'cryptowallets')).some(row=>[ag,other].includes(row.account_id)),'not in the wallet scroller');
 const own=await access.list({id:'customer-two',admin:false,customerUserId:'2'},'cryptosuspense');
 assert.deepEqual(own.map(row=>row.account_id),[ag]);
});

test('an administrator moves a Suspense wallet\'s whole holding into the holder\'s wallet for the same coin and chain, once',async()=>{
 const suspense=await held('2','AGi','ETHEREUM','250'),k=key();
 const moved=await core.releaseSuspense(admin,{accountId:suspense},k);
 assert.deepEqual([moved.currency,moved.network,Number(moved.quantity)],['AGi','ETHEREUM',250]);
 const wallet=(await pool.query("SELECT account_id,wallet_scope,sub_account_code,wallet_visible FROM avis_core_v2.ledger_accounts WHERE account_id=$1",[moved.accountId])).rows[0];
 assert.deepEqual([wallet.wallet_scope,wallet.sub_account_code,wallet.wallet_visible],['FUNDING','CRYPTO',true]);
 assert.deepEqual([await balance(suspense),await balance(moved.accountId)],['0.0000','250.0000']);
 assert.equal((await pool.query('SELECT event_type FROM avis_core_v2.ledger_journals WHERE journal_id=$1',[moved.journalId])).rows[0].event_type,'CRYPTO_SUSPENSE_RELEASE');
 // The same request again is the same move; an emptied Suspense wallet has nothing to move.
 assert.deepEqual(await core.releaseSuspense(admin,{accountId:suspense},k),moved);
 await assert.rejects(core.releaseSuspense(admin,{accountId:suspense},key()),error=>error.code==='CRYPTO_SUSPENSE_EMPTY'&&error.status===409);
 // Held again later, it goes into the same wallet.
 await held('2','AGi','ETHEREUM','4.5');
 const again=await core.releaseSuspense(admin,{accountId:suspense},key());
 assert.deepEqual([again.accountId,await balance(again.accountId)],[moved.accountId,'254.5000']);
});

test('only a bank administrator moves a Suspense wallet, and only a Suspense wallet',async()=>{
 const suspense=await held('2','USDC','ETHEREUM','5'),wallet=await cryptoLedgerAccount(pool,{userId:'2',currency:'USDC',network:'ETHEREUM'});
 await assert.rejects(access.invoke({id:'customer-two',admin:false,customerUserId:'2'},'releaseSuspense',{accountId:suspense},key()),/FORBIDDEN/);
 await assert.rejects(core.releaseSuspense({id:'customer-admin',admin:true,customerUserId:'2'},{accountId:suspense},key()),/FORBIDDEN/);
 await assert.rejects(core.releaseSuspense(admin,{accountId:wallet},key()),error=>error.code==='CRYPTO_SUSPENSE_REQUIRED'&&error.status===404);
 await assert.rejects(core.releaseSuspense(admin,{accountId:'suspense'},key()),error=>error.code==='INVALID_FIELD');
 assert.equal(await balance(suspense),'5.0000');
});

// The bank owner: "Suspense account are having all the standard tools" - a Suspense card is removed from its scroller as any wallet
// card is, its account and holding kept, and shown again.
test('a Suspense card is removed from its scroller and shown again by the administrator, its holding kept',async()=>{
 const suspense=await held('2','EURC','SOLANA','7');
 await core.setCryptoWalletVisibility(admin,{accountId:suspense,visible:false},key());
 assert.equal((await core.list(admin,'cryptosuspense')).find(row=>row.account_id===suspense).wallet_visible,false);
 await core.setCryptoWalletVisibility(admin,{accountId:suspense,visible:true},key());
 assert.deepEqual([(await core.list(admin,'cryptosuspense')).find(row=>row.account_id===suspense).wallet_visible,await balance(suspense)],[true,'7.0000']);
});

// The bank owner: "Add standard tools as the minting must have liberty": a Suspense wallet's coins are allocated to the trading robot
// and released from it as any wallet's, and count toward the holder's robot allowance - by the bank alone, as they are not yet cleared.
test('the bank allocates a Suspense wallet to the trading robot and releases it; a customer neither allocates, selects nor releases it',async()=>{
 const suspense=await held('1','SOL','SOLANA','12'),customer={id:'customer-one',admin:false,customerUserId:'1'};
 await assert.rejects(access.invoke(customer,'delegateWalletTrading',{accountId:suspense,amount:'2',consent:true},key()),/FORBIDDEN/);
 await assert.rejects(core.delegateWalletTrading({id:'customer-admin',admin:true,customerUserId:'1'},{accountId:suspense,amount:'2',consent:true},key()),/FORBIDDEN/);
 const allocated=await core.delegateWalletTrading(admin,{accountId:suspense,amount:'5',consent:true},key());
 assert.deepEqual([allocated.accountId,Number(allocated.delegated),Number(allocated.available)],[suspense,5,7]);
 assert.ok((await core.list(admin,'tradingallowances')).some(row=>row.account_id===suspense));
 assert.ok(!(await access.list(customer,'tradingallowances')).some(row=>row.account_id===suspense));
 await assert.rejects(access.invoke(customer,'selectWalletTrading',{accountId:suspense,enabled:true,expectedVersion:0},key()),/FORBIDDEN/);
 assert.equal((await core.selectWalletTrading(admin,{accountId:suspense,enabled:true,expectedVersion:0},key())).enabled,true);
 const allowance=await robotWalletAllowance(pool,{user_id:'1',base_asset:'SOL'});
 assert.deepEqual([allowance.governed,Number(allowance.quantity)],[true,5]);
 await assert.rejects(access.invoke(customer,'revokeWalletTrading',{delegationId:allocated.delegationId},key()),/FORBIDDEN/);
 const released=await core.revokeWalletTrading(admin,{delegationId:allocated.delegationId},key());
 assert.deepEqual([released.state,Number(released.available),await balance(suspense)],['REVOKED',12,'12.0000']);
});

// Sent out on a chain the bank sends on by hand: by the bank alone, and only to an address - never into another holder's wallet.
test('the bank sends a Suspense wallet\'s coin out to an address; a customer cannot, nor is it sent to another holder',async()=>{
 const suspense=await held('1','EURC','SOLANA','9'),before=Number(await balance(suspense)),customer={id:'customer-one',admin:false,customerUserId:'1'};
 const out={method:'CRYPTO',cryptoAccount:suspense,cryptoDestination:'EXTERNAL',cryptoAddress:'ExampleSolanaAddress1111111111',receiverName:'Withdrawal',amount:'4',reference:'Withdrawal'};
 await assert.rejects(access.invoke(customer,'preparePayment',out,key()),/FORBIDDEN/);
 await assert.rejects(core.preparePayment(admin,{...out,cryptoDestination:'INTERNAL',receiverUserId:'2'},key()),error=>error.code==='INVALID_FIELD'&&error.field==='cryptoDestination');
 const review=await core.preparePayment(admin,out,key());
 assert.deepEqual([review.mode,review.instruction.currency,review.instruction.network],['MANUAL','EURC','SOLANA']);
 await core.confirmPayment(admin,{requestId:review.id,messageHash:review.messageHash},key());
 assert.deepEqual([Number(await balance(suspense)),(await core.paymentRequest(admin,review.id)).status],[before-4,'OUTGOING']);
});
