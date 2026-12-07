import {PublicKey} from '@solana/web3.js';
import {fault} from './core.mjs';
import QRCode from 'qrcode';
import {encryptKey,newWallet,validAddress} from './crypto/networks.mjs';

// The bank owner: "Booking into a MetaMask wallet". The institution's own MetaMask wallet receives the converter's Solana
// tokens: the bank keeps its public address only, never a key, and its own institutional wallet still signs (mint and freeze
// authority, network fee and rent). The address can be replaced until a token was booked into it.
const INSTITUTION='1';
export async function institutionReceiverAddress(db,owner=INSTITUTION){
 return (await db.query("SELECT public_address FROM avis_core_v2.institution_receiving_wallets WHERE user_id=$1 AND network='SOLANA'",[owner])).rows[0]?.public_address||null;
}
export async function registerInstitutionReceiver(core,actor,address,key){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const text=typeof address==='string'?address.trim():'';
 // A token account is made for the wallet's own key: an address off the curve (a program's) can never sign in MetaMask.
 let wallet=false;try{wallet=validAddress('SOLANA',text)&&PublicKey.isOnCurve(new PublicKey(text).toBytes());}catch{}
 if(!wallet)fault('SOLANA_RECEIVER','address');
 return core.operation(actor,'REGISTER_INSTITUTION_RECEIVER',{owner:INSTITUTION,address:text},key,async db=>{
  const named=await db.query("SELECT user_id FROM avis_core_v2.sovereign_users WHERE user_id=$1 AND full_name='AVISPay PLC' AND account_role='INSTITUTION' FOR SHARE",[INSTITUTION]);
  if(!named.rows.length)fault('TREASURY_OWNER_MISMATCH');
  const current=(await db.query("SELECT public_address FROM avis_core_v2.institution_receiving_wallets WHERE user_id=$1 AND network='SOLANA' FOR UPDATE",[INSTITUTION])).rows[0]?.public_address;
  if(current&&current!==text&&(await db.query("SELECT 1 FROM avis_core_v2.solana_rolling_issuances WHERE wallet_address=$1 AND status IN ('SETUP','SIGNED','BOOKED') LIMIT 1",[current])).rows.length)
   fault('SOLANA_RECEIVER_IN_USE','address',409);
  await db.query(`INSERT INTO avis_core_v2.institution_receiving_wallets(user_id,network,public_address,registered_by) VALUES($1,'SOLANA',$2,$3)
   ON CONFLICT (user_id,network) DO UPDATE SET public_address=EXCLUDED.public_address,registered_by=EXCLUDED.registered_by,registered_at=now()`,[INSTITUTION,text,actor.id]);
  return {id:'receiver:'+INSTITUTION,institution:'AVISPay PLC',network:'SOLANA',address:text,kind:'METAMASK'};
 });
}
const TOKEN_PROGRAMS=['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb','TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'];
const decimal=(n,d)=>{const s=n.toString().padStart(d+1,'0');return d?s.slice(0,-d)+'.'+s.slice(-d):s;};
// "The Solana wallets must be live and real connected": a wallet as Solana's finalized state holds it now - its SOL and, by
// mint, each token it holds. Read only: nothing here books, signs or sends.
export async function solanaHoldings(chain,address,{tokens=true}={}){
 const [sol,...programs]=await Promise.all([chain.request('SOLANA','getBalance',[address,{commitment:'finalized'}]),
  ...(tokens?TOKEN_PROGRAMS:[]).map(programId=>chain.request('SOLANA','getTokenAccountsByOwner',[address,{programId},{encoding:'jsonParsed',commitment:'finalized'}]))]);
 if(!Number.isSafeInteger(sol?.value)||sol.value<0)fault('SOLANA_READ');
 const held=new Map();
 for(const read of programs)for(const row of Array.isArray(read?.value)?read.value:[]){
  const info=row?.account?.data?.parsed?.info,amount=info?.tokenAmount;
  if(info?.owner!==address||typeof info.mint!=='string'||!/^\d{1,30}$/.test(String(amount?.amount))||!Number.isInteger(amount?.decimals)||amount.decimals<0||amount.decimals>18)continue;
  const t=held.get(info.mint)||{units:0n,decimals:amount.decimals,frozen:false};
  if(t.decimals!==amount.decimals)continue;
  t.units+=BigInt(amount.amount);t.frozen||=info.state==='frozen';held.set(info.mint,t);
 }
 return {address,slot:Number.isSafeInteger(sol.context?.slot)?sol.context.slot:null,sol:decimal(BigInt(sol.value),9),
  ...(tokens?{tokens:Object.fromEntries([...held].map(([mint,t])=>[mint,{amount:decimal(t.units,t.decimals),frozen:t.frozen}]))}:{})};
}
// The converter's receiving wallet: the MetaMask address registered for AVISPay PLC (none yet: null) and the bank's own
// signing wallet that pays the network fee and rent, each as the chain holds it now. A failed read says so and keeps the rest.
// Both with their tokens: a booking made before a MetaMask address was entered sits in the signing wallet (the bank owner:
// "you have the solana code mismatch to remove so the wallets takes the booking of our security solana").
export async function receiverState(core,actor){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const [address,fee]=await Promise.all([institutionReceiverAddress(core.pool),institutionalReceiver(core,actor)]);
 const read=a=>a?solanaHoldings(core.chain,a).catch(()=>({address:a,error:'Solana did not answer. It is read again shortly.'})):null;
 const [live,feeLive]=await Promise.all([read(address),read(fee.address)]);
 return {institution:'AVISPay PLC',network:'SOLANA',kind:'METAMASK',address,live,fee:{address:fee.address,live:feeLive},observedAt:new Date().toISOString()};
}

// A previous signature keeps its recorded signer. Every new security uses its
// institution's pinned custody address, independent of changes to funding wallets.
export async function solanaIssuanceWallet(db,position,addressId=null,lock=false){
 return (await db.query(`SELECT d.address_id::text AS id,d.address_id,d.user_id,d.network,d.public_address,d.public_address AS address,k.encrypted_key
   FROM avis_core_v2.user_deposit_addresses d JOIN avis_core_v2.crypto_wallet_keys k USING(address_id)
   LEFT JOIN avis_core_v2.institution_security_wallets w ON w.user_id=d.user_id AND w.address_id=d.address_id
   WHERE d.user_id=$1 AND d.network='SOLANA' AND (d.address_id=$2 OR ($2::bigint IS NULL AND w.address_id IS NOT NULL))
   LIMIT 1`+(lock?' FOR SHARE OF d,k':''),[position.user_id,addressId])).rows[0];
}

async function pinReceiver(core,db,owner){
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['wallet:'+owner+':SOLANA']);
 const current=await solanaIssuanceWallet(db,{user_id:owner});
 if(current)return {address:current.address};
 let target=(await db.query(`SELECT d.address_id,d.public_address FROM avis_core_v2.user_deposit_addresses d
  JOIN avis_core_v2.crypto_wallet_keys k USING(address_id) WHERE d.user_id=$1 AND d.network='SOLANA'
  ORDER BY d.is_primary DESC,d.address_id LIMIT 1 FOR SHARE OF d,k`,[owner])).rows[0];
 if(!target){
  const wallet=newWallet('SOLANA'),sealed=encryptKey(wallet.key,'wallet:'+owner+':SOLANA',core.secretEnv);
  target=(await db.query(`INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary)
   SELECT $1,'SOLANA',$2,NOT EXISTS(SELECT 1 FROM avis_core_v2.user_deposit_addresses WHERE user_id=$1 AND network='SOLANA' AND is_primary)
   RETURNING address_id,public_address`,[owner,wallet.address])).rows[0];
  await db.query('INSERT INTO avis_core_v2.crypto_wallet_keys(address_id,encrypted_key) VALUES ($1,$2)',[target.address_id,JSON.stringify(sealed)]);
 }
 await db.query('INSERT INTO avis_core_v2.institution_security_wallets(user_id,address_id) VALUES($1,$2)',[owner,target.address_id]);
 return {address:target.public_address};
}

export async function institutionalReceiver(core,actor,provision=false,key){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const owner='1';
 if(!provision){
  const row=(await core.pool.query(`SELECT d.public_address AS address FROM avis_core_v2.institution_security_wallets w
   JOIN avis_core_v2.sovereign_users u USING(user_id) JOIN avis_core_v2.user_deposit_addresses d ON d.address_id=w.address_id
   WHERE u.user_id=$1 AND u.full_name='AVISPay PLC' AND u.account_role='INSTITUTION'`,[owner])).rows[0];
  return {institution:'AVISPay PLC',network:'SOLANA',address:row?.address||null};
 }
 return core.operation(actor,'PROVISION_INSTITUTION_SOLANA',{owner},key,async db=>{
  const named=await db.query("SELECT user_id FROM avis_core_v2.sovereign_users WHERE user_id=$1 AND full_name='AVISPay PLC' AND account_role='INSTITUTION' FOR SHARE",[owner]);
  if(!named.rows.length)fault('TREASURY_OWNER_MISMATCH');
  return {institution:'AVISPay PLC',network:'SOLANA',...await pinReceiver(core,db,owner)};
 });
}

export async function positionSolanaReceiver(core,actor,positionId){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 // A holding issued in sub-series has several issuances: its latest names the wallet.
 const position=(await core.pool.query(`SELECT p.position_id,p.user_id,i.address_id FROM avis_core_v2.portfolio_positions p
  JOIN avis_core_v2.sovereign_users u USING(user_id) LEFT JOIN avis_core_v2.solana_rolling_issuances i
  ON i.position_id=p.position_id AND i.status IN ('SETUP','SIGNED','BOOKED','FAILED')
  WHERE p.position_id=$1 AND NOT p.register_removed AND u.account_role='INSTITUTION' ORDER BY i.created_at DESC NULLS LAST LIMIT 1`,[positionId])).rows[0];
 if(!position)fault('TREASURY_SECURITY_SOURCE','positionId');
 const recipient=await solanaIssuanceWallet(core.pool,position,position.address_id);
 return {address:recipient?.address||null,network:'SOLANA'};
}
// The bank owner: "Let's make 50 sub 003a …b serials each 100mln" - a holding has a token for each sub-series issued. The
// holding's wallet names the one on its way to Solana (booked and not yet published counts: the converter's record still
// waits for it); with a record, that token's own wallet and booking.
export async function portfolioWallet(core,position,record=null){
 const owner=position.user_id;
 const receipt=(await core.pool.query(`SELECT record_id,address_id,mint,wallet_address,status FROM avis_core_v2.solana_rolling_issuances
  WHERE position_id=$1 AND status IN ('SETUP','SIGNED','BOOKED') AND (record_id=$2::text OR $2::text IS NULL AND (status<>'BOOKED' OR published_at IS NULL))
  ORDER BY status='BOOKED',created_at DESC LIMIT 1`,[position.position_id,record])).rows[0];
 const target=await solanaIssuanceWallet(core.pool,position,receipt?.address_id);
 const wallets=target&&validAddress('SOLANA',target.address)?[{id:target.id,address:target.address,managed:true,qr:await QRCode.toDataURL(target.address,{margin:4,width:160})}]:[];
 // The tokens go to the MetaMask wallet registered for the institution; without one, to the signing wallet as before.
 const metamask=await institutionReceiverAddress(core.pool,owner);
 const [booked]=receipt?.status==='BOOKED'&&(wallets.some(w=>w.address===receipt.wallet_address)||receipt.wallet_address===metamask)
  ?await portfolioWalletBalances(core,[position.position_id],receipt.record_id):[];
 const balance=booked?.accountId?{position_id:booked.position_id,accountId:booked.accountId,currency:booked.currency,visible:booked.visible,holder:booked.holder,external:booked.external,spendable:booked.spendable,allowance:booked.allowance}:{};
 return {wallets,receiver:metamask||wallets[0]?.address||null,receiverKind:metamask?'METAMASK':'BANK',userId:String(owner),positionId:position.position_id,bookingId:position.treasury_booking_id||null,recordId:receipt?.record_id||null,issuanceStatus:receipt?.status||null,...balance};
}

// Every token of the holdings (one of them: with its record), in the order they were issued: the ones on their way to
// Solana, and the booked ones with their wallet.
export async function portfolioWalletBalances(core,ids,record=null){
 if(!ids.length)return [];
 // external: booked into a wallet the bank does not sign for (the institution's MetaMask) - its sends are signed there.
 // holder: the wallet the tokens were booked into, whose chain holdings the wallet card shows.
 return (await core.pool.query(`SELECT s.position_id,s.record_id AS record,s.token_name AS name,s.status,s.mint,
   l.account_id AS "accountId",l.currency_code AS currency,l.wallet_visible AS visible,
   s.wallet_address AS holder,s.wallet_address<>(SELECT public_address FROM avis_core_v2.user_deposit_addresses WHERE address_id=s.address_id) AS external,
   (l.available_balance-l.locked_balance)::text AS spendable,
   COALESCE((SELECT sum(quantity) FROM avis_core_v2.wallet_trading_delegations d WHERE d.account_id=l.account_id AND d.state='ACTIVE'),0)::text AS allowance
   FROM avis_core_v2.solana_rolling_issuances s JOIN avis_core_v2.portfolio_positions p USING(position_id)
   LEFT JOIN avis_core_v2.ledger_accounts l ON s.status='BOOKED' AND l.user_id=p.user_id AND l.currency_code=s.record_id AND l.network='SOLANA'
    AND l.wallet_scope='CUSTODY' AND l.sub_account_code='CRYPTO' AND l.owner_type='USER' AND l.account_category='LIABILITY'
    AND EXISTS(SELECT 1 FROM avis_core_v2.crypto_asset_networks n
     JOIN avis_core_v2.crypto_asset_wallet_routes r ON r.asset_id=n.asset_id AND r.network=n.network AND r.user_id=l.user_id AND r.address_id=s.address_id
     WHERE n.asset_id='rolling:'||s.record_id AND n.network=l.network AND n.contract_address=s.mint)
   WHERE s.position_id=ANY($1::uuid[]) AND s.status IN ('SETUP','SIGNED','BOOKED') AND ($2::text IS NULL OR s.record_id=$2::text)
   ORDER BY s.created_at,s.record_id`,[ids,record])).rows;
}

export async function createPortfolioWallet(core,actor,position,key){
 return core.operation(actor,'CREATE_PORTFOLIO_SOLANA_WALLET',{positionId:position.position_id},key,async db=>{
  const row=(await db.query(`SELECT p.user_id FROM avis_core_v2.portfolio_positions p JOIN avis_core_v2.sovereign_users u USING(user_id)
   WHERE p.position_id=$1 AND p.user_id=$2 AND NOT p.register_removed AND u.account_role='INSTITUTION' FOR SHARE OF p,u`,[position.position_id,position.user_id])).rows[0];
  if(!row)fault('TREASURY_SECURITY_SOURCE','positionId');
  return pinReceiver(core,db,row.user_id);
 });
}
