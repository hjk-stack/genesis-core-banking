import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../src/migrate.mjs';

// Migration 092 fix: the institution (user 1, AVISPay PLC) is the real ETH holder - its ETH wallet
// (0x5e30, where AG/AGi sit) was hidden (wallet_visible=false) while a duplicate "AVISPay PLC" customer
// account (user 3) showed a wrong ETH wallet (0x3b75) carrying an old-system mapping figure of 22,708 ETH.
// The scroller skips wallet_visible=false, so the wrong card showed and the right one did not. Migration 092
// is visibility only: show the institution ETH, hide the duplicate. This test sets the broken pre-state,
// re-applies 092's SQL and checks the flip; it fails if 092's two UPDATEs are missing or mis-scoped.
let db,pool;
const ins=`INSERT INTO avis_core_v2.ledger_accounts
 (owner_type,user_id,sub_account_code,currency_code,network,wallet_scope,account_category,wallet_visible,available_balance)
 VALUES('USER',$1,'CRYPTO','ETH','ETHEREUM',$2,'LIABILITY',$3,$4)`;
const vis=async(u,scope='FUNDING')=>(await pool.query(
 "SELECT wallet_visible FROM avis_core_v2.ledger_accounts WHERE user_id=$1 AND currency_code='ETH' AND network='ETHEREUM' AND wallet_scope=$2",
 [u,scope])).rows[0].wallet_visible;

before(async()=>{
 db=new PGlite();
 pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),exec:s=>db.exec(s),release(){}})};
 const c=await pool.connect();try{await migrate(c);}finally{c.release();}
 // Two AVISPay PLC holders as live: the institution (1) and the duplicate customer (3).
 await pool.query("INSERT INTO avis_core_v2.sovereign_users(user_id,avis_account_no,full_name,account_role) VALUES(1,'TEST-INST-1','AVISPay PLC','INSTITUTION') ON CONFLICT(user_id) DO UPDATE SET account_role='INSTITUTION'");
 await pool.query("INSERT INTO avis_core_v2.sovereign_users(user_id,avis_account_no,full_name,account_role) VALUES(3,'TEST-DUP-3','AVISPay PLC','CUSTOMER') ON CONFLICT(user_id) DO NOTHING");
 // Broken pre-state: institution ETH hidden, duplicate's wrong 22,708 ETH shown.
 await pool.query(ins,[1,'FUNDING',false,'0.015530422349355']);
 await pool.query(ins,[3,'FUNDING',true,'22708.3408']);
});
after(async()=>{if(db)await db.close();});

test('pre-state is the broken one the owner saw (institution ETH hidden, duplicate shown)',async()=>{
 assert.equal(await vis(1),false,'institution ETH starts hidden');
 assert.equal(await vis(3),true,'duplicate ETH starts shown');
});

test('migration 092 shows the institution ETH wallet and hides the duplicate',async()=>{
 const sql=await readFile(new URL('../migrations/092_eth_wallet_visibility_institution.sql',import.meta.url),'utf8');
 await db.exec(sql); // migration file holds two statements; exec runs them like the migration runner does
 assert.equal(await vis(1),true,'institution ETH (0x5e30) now visible in the scroller');
 assert.equal(await vis(3),false,'duplicate ETH (0x3b75, 22,708) now out of the scroller');
});

test('092 touches only ETH FUNDING visibility - no balance moved',async()=>{
 const sums=(await pool.query(
  "SELECT coalesce(sum(available_balance),0)::text AS t FROM avis_core_v2.ledger_accounts WHERE currency_code='ETH'")).rows[0].t;
 assert.equal(sums,'22708.356330422349355000','ETH balances unchanged by the visibility fix');
});
