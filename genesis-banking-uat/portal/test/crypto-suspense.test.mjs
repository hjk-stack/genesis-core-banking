import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {CryptoChainActions} from '../src/crypto-chain-actions.mjs';
import {CustomerAccess} from '../src/customer-access.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';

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
