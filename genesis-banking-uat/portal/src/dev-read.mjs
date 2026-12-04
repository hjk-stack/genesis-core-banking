import {createPublicKey,verify} from 'node:crypto';
import {fault} from './core.mjs';

// Read-only developer diagnostic read (the bank owner, 4 Dec 2026: "developer has its own access not the admin").
// The admin data views need an approved bank workstation; the developer has none. This read is authenticated
// instead by an Ed25519 signature the developer makes with a private key held only in the developer's session.
// The matching public key below is NOT a secret (like a JWKS entry), so it is safe in the source. The endpoint
// is read-only - it selects wallet structure (addresses, routes, ledger accounts, holder names) and never a
// signing key, and it writes nothing. It exists to diagnose the HSM-era per-token Ethereum addresses.
const DEV_READ_PUBLIC_KEY=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:'JUxOpYyotko-4mAmVwEf--x0nSzCzL2zxLijANYTjd4'},format:'jwk'});
const b64=s=>Buffer.from(s,'base64url');

// Authorization: AVIS-DEV-READ <base64url(payload)>.<base64url(signature)>
// payload = {"path":"<request path>","exp":<unix seconds, <=120s ahead>}; signature is Ed25519 over the payload part's ASCII bytes.
export function verifyDevRead(request,now=Date.now()){
 const m=/^AVIS-DEV-READ ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(request.headers.authorization||'');
 if(!m)fault('DEV_READ_AUTH',null,401);
 const sig=b64(m[2]);if(sig.length!==64||!verify(null,Buffer.from(m[1]),DEV_READ_PUBLIC_KEY,sig))fault('DEV_READ_AUTH',null,401);
 let payload;try{payload=JSON.parse(b64(m[1]).toString('utf8'));}catch{fault('DEV_READ_AUTH',null,401);}
 const nowSec=Math.floor(now/1000);
 if(!payload||typeof payload!=='object'||payload.path!==request.url||!Number.isSafeInteger(payload.exp)||payload.exp<=nowSec||payload.exp>nowSec+120)fault('DEV_READ_AUTH',null,401);
}

// Full footprint for the AVISPay duplicate-holder merge: the two AVISPay holders, every ledger account they own,
// the bank's internal counterpart accounts (COMMON_POOL, SUSPENSE, HOT_WALLET, MIGRATION_OFFSET) so the double
// entry is visible, their deposit addresses and routes, logins, and every row in the schema that references the
// duplicate (user 3) so nothing is orphaned when it is removed. Read-only.
export async function devReadMergeFootprint(pool){
 const q=async(sql,params=[])=>(await pool.query(sql,params)).rows;
 const users=[1,3];
 const fks=await q(`SELECT (c.conrelid::regclass)::text AS tbl,a.attname AS col
   FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
   WHERE c.contype='f' AND c.confrelid='avis_core_v2.sovereign_users'::regclass ORDER BY 1,2`);
 const user3_references=[];
 for(const f of fks){const n=(await pool.query(`SELECT count(*)::int n FROM ${f.tbl} WHERE ${f.col}=$1`,[3])).rows[0].n;if(n)user3_references.push({table:f.tbl,column:f.col,user3_rows:n});}
 // Everything that references a ledger account by account_id, so we know what blocks deleting or re-owning
 // user 3's own ledger accounts (ledger_entries history among them). Counts only rows pointing at a user-3 account.
 const afks=await q(`SELECT (c.conrelid::regclass)::text AS tbl,a.attname AS col
   FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
   WHERE c.contype='f' AND c.confrelid='avis_core_v2.ledger_accounts'::regclass
   AND (SELECT attname FROM pg_attribute WHERE attrelid=c.confrelid AND attnum=c.confkey[1])='account_id' ORDER BY 1,2`);
 const user3_account_references=[];
 for(const f of afks){const n=(await pool.query(`SELECT count(*)::int n FROM ${f.tbl} t WHERE t.${f.col} IN
   (SELECT account_id FROM avis_core_v2.ledger_accounts WHERE user_id=3)`)).rows[0].n;if(n)user3_account_references.push({table:f.tbl,column:f.col,rows:n});}
 return {
  portfolio_positions:await q("SELECT p.user_id,p.quantity::text AS quantity,p.reserved_quantity::text AS reserved,p.issuing_price::text AS issuing_price,p.market_price::text AS market_price,s.name AS security,s.security_id FROM avis_core_v2.portfolio_positions p JOIN avis_core_v2.portfolio_securities s ON s.security_id=p.security_id WHERE p.user_id=ANY($1) ORDER BY p.user_id",[users]),
  abiq_bridge:await q("SELECT user_id,participant_code,currency_code,abiq_iban,status,ledger_account_id FROM avis_core_v2.abiq_routing_bridge WHERE user_id=ANY($1) ORDER BY user_id,currency_code",[users]),
  abiq_customer:await q("SELECT user_id,customer_number FROM avis_core_v2.abiq_customer_numbers WHERE user_id=ANY($1) ORDER BY user_id",[users]),
  portfolio_abiq:await q("SELECT user_id,identifier FROM avis_core_v2.portfolio_abiq_accounts WHERE user_id=ANY($1) ORDER BY user_id",[users]),
  user3_account_references,
  sovereign:await q("SELECT user_id,full_name,account_role,kyc_status,avis_account_no FROM avis_core_v2.sovereign_users WHERE user_id=ANY($1) ORDER BY user_id",[users]),
  holder_accounts:await q("SELECT user_id,account_id,owner_type,currency_code,network,sub_account_code,wallet_scope,account_category,wallet_visible,available_balance::text AS available,locked_balance::text AS locked FROM avis_core_v2.ledger_accounts WHERE user_id=ANY($1) ORDER BY user_id,currency_code,network NULLS FIRST,wallet_scope",[users]),
  internal_accounts:await q("SELECT owner_type,user_id,currency_code,network,sub_account_code,wallet_scope,account_category,available_balance::text AS available,locked_balance::text AS locked FROM avis_core_v2.ledger_accounts WHERE owner_type<>'USER' ORDER BY owner_type,currency_code,network NULLS FIRST,wallet_scope"),
  addresses:await q("SELECT user_id,address_id,network,public_address,is_primary FROM avis_core_v2.user_deposit_addresses WHERE user_id=ANY($1) ORDER BY user_id,network,address_id",[users]),
  routes:await q("SELECT user_id,asset_id,network,address_id FROM avis_core_v2.crypto_asset_wallet_routes WHERE user_id=ANY($1) ORDER BY user_id,network,asset_id",[users]),
  logins:await q("SELECT principal_id,user_id,created_by FROM avis_core_v2.customer_logins WHERE user_id=ANY($1)",[users]),
  user3_references
 };
}

export async function devReadEthMap(pool){
 const q=async(sql)=>(await pool.query(sql)).rows;
 return {
  addresses:await q("SELECT user_id,address_id,public_address,is_primary FROM avis_core_v2.user_deposit_addresses WHERE network='ETHEREUM' ORDER BY user_id,address_id"),
  routes:await q("SELECT user_id,asset_id,address_id FROM avis_core_v2.crypto_asset_wallet_routes WHERE network='ETHEREUM' ORDER BY user_id,asset_id"),
  accounts:await q("SELECT account_id,owner_type,user_id,currency_code,wallet_scope,account_category,available_balance::text AS available_balance,locked_balance::text AS locked_balance FROM avis_core_v2.ledger_accounts WHERE network='ETHEREUM' ORDER BY user_id,currency_code,wallet_scope"),
  holders:await q(`SELECT user_id,full_name,account_role FROM avis_core_v2.sovereign_users WHERE user_id IN (
    SELECT user_id FROM avis_core_v2.user_deposit_addresses WHERE network='ETHEREUM'
    UNION SELECT user_id FROM avis_core_v2.ledger_accounts WHERE network='ETHEREUM' AND user_id IS NOT NULL) ORDER BY user_id`),
  assets:await q("SELECT asset_id,currency_code,name FROM avis_core_v2.crypto_assets ORDER BY currency_code")
 };
}
