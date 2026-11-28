import {fault} from './core.mjs';
import QRCode from 'qrcode';
import {encryptKey,newWallet,validAddress} from './crypto/networks.mjs';

// Prefer the address bound to this issuance, then the position's registered
// wallet, then the holder's primary managed Solana address. Oldest resolves ties.
export async function solanaIssuanceWallet(db,position,addressId=null,lock=false){
 return (await db.query(`SELECT d.address_id::text AS id,d.address_id,d.user_id,d.network,d.public_address,d.public_address AS address,k.encrypted_key
   FROM avis_core_v2.user_deposit_addresses d JOIN avis_core_v2.crypto_wallet_keys k USING(address_id)
   WHERE d.user_id=$1 AND d.network='SOLANA' AND ($2::bigint IS NULL OR d.address_id=$2)
   ORDER BY EXISTS(SELECT 1 FROM avis_core_v2.crypto_security_cards c WHERE c.position_id=$3 AND c.wallet_address_id=d.address_id
     AND c.user_id=d.user_id AND c.network='SOLANA') DESC,d.is_primary DESC,d.address_id LIMIT 1`+(lock?' FOR SHARE OF d,k':''),
   [position.user_id,addressId,position.position_id])).rows[0];
}

export async function positionSolanaReceiver(core,actor,positionId){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const position=(await core.pool.query(`SELECT p.position_id,p.user_id,i.address_id FROM avis_core_v2.portfolio_positions p
  JOIN avis_core_v2.sovereign_users u USING(user_id) LEFT JOIN avis_core_v2.solana_rolling_issuances i
  ON i.position_id=p.position_id AND i.status IN ('SIGNED','BOOKED','FAILED')
  WHERE p.position_id=$1 AND NOT p.register_removed AND u.account_role='INSTITUTION'`,[positionId])).rows[0];
 if(!position)fault('TREASURY_SECURITY_SOURCE','positionId');
 const recipient=await solanaIssuanceWallet(core.pool,position,position.address_id);
 return {address:recipient?.address||null,network:'SOLANA'};
}
export async function portfolioWallet(core,position){
 const owner=position.user_id;
 const receipt=(await core.pool.query("SELECT record_id,address_id,mint,wallet_address,status FROM avis_core_v2.solana_rolling_issuances WHERE position_id=$1 AND status IN ('SIGNED','BOOKED')",[position.position_id])).rows[0];
 const target=await solanaIssuanceWallet(core.pool,position,receipt?.address_id);
 const wallets=target&&validAddress('SOLANA',target.address)?[{id:target.id,address:target.address,managed:true,qr:await QRCode.toDataURL(target.address,{margin:4,width:160})}]:[];
 const [balance]=receipt?.status==='BOOKED'&&wallets.some(w=>w.address===receipt.wallet_address)
  ?await portfolioWalletBalances(core,[position.position_id]):[];
 return {wallets,userId:String(owner),positionId:position.position_id,bookingId:position.treasury_booking_id||null,recordId:receipt?.record_id||null,...balance};
}

export async function portfolioWalletBalances(core,ids){
 if(!ids.length)return [];
 return (await core.pool.query(`SELECT s.position_id,l.account_id AS "accountId",l.currency_code AS currency,
   (l.available_balance-l.locked_balance)::text AS spendable,
   COALESCE((SELECT sum(quantity) FROM avis_core_v2.wallet_trading_delegations d WHERE d.account_id=l.account_id AND d.state='ACTIVE'),0)::text AS allowance
   FROM avis_core_v2.solana_rolling_issuances s JOIN avis_core_v2.portfolio_positions p USING(position_id)
   JOIN avis_core_v2.ledger_accounts l ON l.user_id=p.user_id AND l.currency_code=s.record_id AND l.network='SOLANA'
   JOIN avis_core_v2.crypto_asset_networks n ON n.asset_id='rolling:'||s.record_id AND n.network=l.network AND n.contract_address=s.mint
   JOIN avis_core_v2.crypto_asset_wallet_routes r ON r.asset_id=n.asset_id AND r.user_id=l.user_id AND r.network=l.network AND r.address_id=s.address_id
   WHERE s.position_id=ANY($1::uuid[]) AND s.status='BOOKED' AND l.wallet_scope='CUSTODY' AND l.sub_account_code='CRYPTO'
   AND l.owner_type='USER' AND l.account_category='LIABILITY'`,[ids])).rows;
}

export async function createPortfolioWallet(core,actor,position,key){
 return core.operation(actor,'CREATE_PORTFOLIO_SOLANA_WALLET',{positionId:position.position_id},key,async db=>{
  const row=(await db.query(`SELECT p.user_id FROM avis_core_v2.portfolio_positions p JOIN avis_core_v2.sovereign_users u USING(user_id)
   WHERE p.position_id=$1 AND p.user_id=$2 AND NOT p.register_removed AND u.account_role='INSTITUTION' FOR SHARE OF p,u`,[position.position_id,position.user_id])).rows[0];
  if(!row)fault('TREASURY_SECURITY_SOURCE','positionId');
  const owner=row.user_id;
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['wallet:'+owner+':SOLANA']);
  const present=(await db.query("SELECT d.public_address FROM avis_core_v2.user_deposit_addresses d JOIN avis_core_v2.crypto_wallet_keys k USING(address_id) WHERE d.user_id=$1 AND d.network='SOLANA' ORDER BY d.is_primary DESC,d.address_id LIMIT 1",[owner])).rows[0];
  if(present)return {address:present.public_address};
  const wallet=newWallet('SOLANA'),sealed=encryptKey(wallet.key,'wallet:'+owner+':SOLANA',core.secretEnv);
  const result=await db.query(`INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary)
   SELECT $1,'SOLANA',$2,NOT EXISTS(SELECT 1 FROM avis_core_v2.user_deposit_addresses WHERE user_id=$1 AND network='SOLANA' AND is_primary) RETURNING address_id`,[owner,wallet.address]);
  await db.query('INSERT INTO avis_core_v2.crypto_wallet_keys(address_id,encrypted_key) VALUES ($1,$2)',[result.rows[0].address_id,JSON.stringify(sealed)]);
  return {address:wallet.address};
 });
}
