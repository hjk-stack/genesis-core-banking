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
