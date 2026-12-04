import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {CryptoWorkspace} from '../src/crypto-workspace.mjs';
import {EvmWalletTransfers} from '../src/crypto-wallet-transfers.mjs';
import {assetReceivingWallet,enrichPortfolioHistory} from '../src/crypto-asset-routing.mjs';
let db,pool,core,original,funded,historical;
const admin={id:'asset-history-test',admin:true},key=()=>randomUUID();
const env={AVIS_WALLET_ENCRYPTION_KEY:'isolated-history-test-encryption-key-2026'};
before(async()=>{
 if(process.env.TEST_DATABASE_URL){assert.equal(new URL(process.env.TEST_DATABASE_URL).pathname,'/avispay_ci');pool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};}
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}
 core=new CryptoWorkspace(pool,{secretEnv:env,chain:{inspectAsset:async()=>({decimals:18})}});
 for(const assetId of ['avis-green','avis-green-investment'])await core.approveCrypto(admin,{assetId,network:'ETHEREUM',approved:true},key());
 original=await core.activateCrypto(admin,{userId:'1',assetId:'avis-green',network:'ETHEREUM'},key());
 funded=await core.networkAccount(pool,'USER','AG','ETHEREUM','REGISTERED_EXISTING','1');
 // Isolated database fixture: activation must not overwrite or repost this balance.
 await pool.query('UPDATE avis_core_v2.ledger_accounts SET available_balance=10000000000 WHERE account_id=$1',[funded]);
 historical=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,false) RETURNING *",['0x'+'1'.repeat(40)])).rows[0];
 await pool.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES(1,'avis-green','ETHEREUM',$1)",[historical.address_id]);
 await pool.query(`INSERT INTO avis_core_v2.crypto_asset_provenance(user_id,asset_id,network,contract_address,historical_wallet_address,transaction_hash,source_url,source_record)
  SELECT 1,asset_id,network,contract_address,$1,$2,$3,'Isolated historical fixture' FROM avis_core_v2.crypto_asset_networks WHERE asset_id='avis-green' AND network='ETHEREUM'`,
  [historical.public_address,'0x'+'a'.repeat(64),'https://etherscan.io/token/0x713d3a1785219aeb37e52260ff8f96660851842b?a='+historical.public_address+'#transactions']);
});
after(async()=>{if(db)await db.close();else await pool.end();});
test('asset selection reuses the funded Portfolio account and original historical receiver without new bookings',async()=>{
 const before=(await pool.query('SELECT account_id,available_balance::text,locked_balance::text FROM avis_core_v2.ledger_accounts ORDER BY account_id')).rows;
 const keys=(await pool.query('SELECT * FROM avis_core_v2.crypto_wallet_keys ORDER BY address_id')).rows;
 const result=await core.activateCrypto(admin,{userId:'1',assetId:'avis-green',network:'ETHEREUM'},key());
 assert.equal(result.accountId,funded);assert.equal(result.address,historical.public_address);
 assert.equal(String(result.addressId),String(historical.address_id));
 assert.deepEqual((await pool.query('SELECT account_id,available_balance::text,locked_balance::text FROM avis_core_v2.ledger_accounts ORDER BY account_id')).rows,before);
 assert.deepEqual((await pool.query('SELECT * FROM avis_core_v2.crypto_wallet_keys ORDER BY address_id')).rows,keys);
 const wallets=await core.list(admin,'cryptowallets');
 assert.equal(wallets.find(w=>w.account_id===funded).available_balance,'10000000000.000000000000000000');
 assert.equal(wallets.find(w=>w.account_id===funded).wallet_visible,true);
 assert.equal(wallets.find(w=>w.account_id===original.accountId).wallet_visible,false);
 assert.equal(wallets.filter(w=>w.account_id===funded).length,1);
});
test('each asset resolves its own route and a historical address never falls through to a generated signing key',async()=>{
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','avis-green')).public_address,historical.public_address);
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','avis-green-investment')).public_address,original.address);
 const transfers=new EvmWalletTransfers(pool,{secretEnv:env});
 await assert.rejects(transfers.walletSendSource(pool,admin,funded),/CRYPTO_SIGNING_KEY/);
});
test('portfolio history adds exact source fields without changing totals or showing another holders records',async()=>{
 const rows=await core.portfolio(admin),row=rows.find(r=>r.currency_code==='AG');
 assert.equal(row.available_balance,'10000000000.000000000000000000');
 assert.equal(row.historical_wallet_address,historical.public_address);
 assert.equal(row.smart_contract,'0x713d3a1785219aeb37e52260ff8f96660851842b');
 assert.equal(row.historical_proof[0].walletAddress,historical.public_address);
 assert.match(row.historical_proof[0].url,/etherscan\.io\/token\//);
 const other=await enrichPortfolioHistory(pool,{admin:true,customerUserId:'2'},[{currency_code:'AG',network:'ETHEREUM',available_balance:'0'}]);
 assert.equal(other[0].historical_wallet_address,undefined);
});
test('conflicting funded accounts are not consolidated or silently reassigned',async()=>{
 const conflicting=await core.networkAccount(pool,'USER','AG','ETHEREUM','SECOND_SOURCE','1');
 await pool.query('UPDATE avis_core_v2.ledger_accounts SET available_balance=1 WHERE account_id=$1',[conflicting]);
 await assert.rejects(core.activateCrypto(admin,{userId:'1',assetId:'avis-green',network:'ETHEREUM'},key()),/CRYPTO_ACCOUNT_AMBIGUOUS/);
 await pool.query('UPDATE avis_core_v2.ledger_accounts SET available_balance=0 WHERE account_id=$1',[conflicting]);
});
test('security receiving wallets are independent, idempotent and cannot overwrite payment wallet routes',async()=>{
 const cards=await core.list(admin,'cryptosecurities'),card=cards.find(c=>c.symbol==='aAVISP');
 const input={cardId:card.card_id,userId:'1',network:'ETHEREUM'};
 const one=await core.createSecurityWallet(admin,input,key()),two=await core.createSecurityWallet(admin,input,key());
 assert.equal(String(one.address_id),String(two.address_id));
 assert.notEqual(one.public_address,original.address);assert.notEqual(one.public_address,historical.public_address);
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','avis-green')).public_address,historical.public_address);
 assert.equal((await core.cryptoSecurityDetails(admin,{cardId:card.card_id})).wallet_public_address,one.public_address);
 await assert.rejects(core.createSecurityWallet({id:'customer',admin:true,customerUserId:'2'},input,key()),/FORBIDDEN/);
});
test('089 re-points ETH to the AG/AGi shared address even when ETH already carries its own route',async()=>{
 // Live case (3 Dec 2026): AG and AGi sit at one Ethereum address (0x5e30…) where the owner delivered ETH for
 // their network fee, but Receive ETH showed a different, empty address. AGi shares AG's historical receiver here.
 await pool.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES(1,'avis-green-investment','ETHEREUM',$1) ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id",[historical.address_id]);
 const stray=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,false) RETURNING *",['0x'+'3'.repeat(40)])).rows[0];
 await pool.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES(1,'ethereum','ETHEREUM',$1) ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id",[stray.address_id]);
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address,stray.public_address,'ETH starts on the stray address');
 const keysBefore=(await pool.query('SELECT address_id FROM avis_core_v2.crypto_wallet_keys ORDER BY address_id')).rows;
 await pool.query(await readFile(new URL('../migrations/089_eth_route_follows_coin_address.sql',import.meta.url),'utf8'));
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address,historical.public_address,'ETH now follows AG/AGi to their shared address');
 // The route change creates or moves no signing key.
 assert.deepEqual((await pool.query('SELECT address_id FROM avis_core_v2.crypto_wallet_keys ORDER BY address_id')).rows,keysBefore);
});
test('090 points ETH at the coin address even when AG receives via its primary, not an explicit route',async()=>{
 // The institution receives AG via its primary Ethereum deposit address 0x5e30...92 (no explicit AG route), so 089
 // had nothing to anchor ETH to. Seed that coin address and put ETH on a stray route, then apply 090.
 const coin=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,false) RETURNING *",['0x5e30240f7a56ebc15ba28dd8e8ba94aeaa9be692'])).rows[0];
 const stray=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,false) RETURNING *",['0x'+'4'.repeat(40)])).rows[0];
 await pool.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES(1,'ethereum','ETHEREUM',$1) ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id",[stray.address_id]);
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address,stray.public_address,'ETH starts on the stray address');
 await pool.query(await readFile(new URL('../migrations/090_eth_route_to_coin_address_primary.sql',import.meta.url),'utf8'));
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address.toLowerCase(),coin.public_address.toLowerCase(),'ETH now receives at the coin address 0x5e30...92');
});
test('091 points ETH at the exact address AG resolves to, even when AG receives via its primary with no route',async()=>{
 // Live institution case (4 Dec 2026): AG and AGi receive at their primary deposit address (no AG route), so 089
 // had nothing to read; 090 pointed at a hardcoded address that did not match the live wallet, so it changed
 // nothing. Reproduce it: AG with no route receives at its primary coin address; ETH sits on its own stray route.
 await pool.query("DELETE FROM avis_core_v2.crypto_asset_wallet_routes WHERE user_id=1 AND network='ETHEREUM' AND asset_id IN ('avis-green','avis-green-investment')");
 await pool.query("UPDATE avis_core_v2.user_deposit_addresses SET is_primary=false WHERE user_id=1 AND network='ETHEREUM'");
 const coin=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,true) RETURNING *",['0x'+'7'.repeat(40)])).rows[0];
 const stray=(await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'ETHEREUM',$1,false) RETURNING *",['0x'+'8'.repeat(40)])).rows[0];
 await pool.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES(1,'ethereum','ETHEREUM',$1) ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id",[stray.address_id]);
 // Precondition: AG (no route) receives at its primary coin address; ETH (its own route) is on the stray address.
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','avis-green')).public_address,coin.public_address,'AG receives at the coin address via its primary');
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address,stray.public_address,'ETH starts on the stray address');
 await pool.query(await readFile(new URL('../migrations/091_eth_route_follows_ag_resolved.sql',import.meta.url),'utf8'));
 // ETH now receives at exactly AG's address, and AG itself is unchanged.
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','ethereum')).public_address,coin.public_address,'ETH now receives at AG\'s address');
 assert.equal((await assetReceivingWallet(pool,'1','ETHEREUM','avis-green')).public_address,coin.public_address,'AG unchanged');
});
