import {createHash,randomUUID} from 'node:crypto';
import {walletTradingAllowances,setWalletTradingSelection,WALLET_SELECTION_MESSAGES} from './wallet-trading-selection.mjs';
import {SecuritiesPortfolio,securityValue} from './securities-portfolio.mjs';
import {fault,text,money,decimal} from './core.mjs';
import {NETWORKS,PLATFORM_NETWORKS,ChainAPI,newWallet,encryptKey,networkInfo,validAddress} from './crypto/networks.mjs';
import QRCode from 'qrcode';
import {assetReceivingWallet,existingFundingAccount,cryptoWalletRows} from './crypto-asset-routing.mjs';
import {defaultSuspenseWallet,suspenseAccount,suspenseRows} from './crypto-suspense.mjs';
const securityArtId=id=>id?createHash('sha256').update('AVISPay security art v1:'+String(id).toLowerCase()).digest('hex'):null;
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const actualAdmin=a=>{if(!a?.admin||a.customerUserId)fault('FORBIDDEN',null,403);};
const access=(a,u)=>{if(!a?.admin||(a.customerUserId&&String(a.customerUserId)!==String(u)))fault('FORBIDDEN',null,403);};
const uuid=v=>typeof v==='string'&&/^[0-9a-f-]{36}$/.test(v);
const units=v=>/^0(?:\.0+)?$/.test(String(v))?0n:money(String(v));
export const CRYPTO_MESSAGES={
 LEGACY_CONVERTER_ARCHIVED:'Use the rolling-token converter in Administration.',
 ...WALLET_SELECTION_MESSAGES,
 CRYPTO_ACCOUNT_AMBIGUOUS:'Select the booked asset account in Portfolio Management.',
 CRYPTO_NETWORK:'Select a registered blockchain.',CRYPTO_CONNECTOR:'The blockchain request could not be completed. Retry this action.',
 CRYPTO_WRONG_CHAIN:'The selected endpoint returned a different blockchain. Check its connector setting.',
 CRYPTO_KEY_CONFIGURATION:'Configure the wallet encryption key in Administration.',CRYPTO_EVM_REQUIRED:'Select an EVM network for this Solidity contract.',
 CRYPTO_CONTRACT_CODE:'Check the registered token contract on this blockchain.',CRYPTO_DECIMALS:'This token has an unsupported decimal precision.',
 CRYPTO_APPROVAL_REQUIRED:'Select an asset and blockchain enabled by the administrator.',CRYPTO_RECIPIENT_NOT_APPROVED:'This security token goes only to wallets the bank approved.',CRYPTO_WALLET_REQUIRED:'Create or select this holder’s blockchain wallet.',
 CRYPTO_CATALOGUE:'The currency catalogue could not be refreshed. Existing selections are retained.',CRYPTO_SECURITY:'Select a security wallet.',
 CRYPTO_DEMO_REQUIRED:'Select a demo security for this conversion.',CRYPTO_SOURCE_REQUIRED:'Select the institution’s registered security holding and custody reference.',
 CRYPTO_DOSSIER_CHANGED:'The asset or conversion terms changed. Review the conversion again.',CRYPTO_ACTION_REQUIRED:'Select the next contract action.',
 CRYPTO_REVIEW_CHANGED:'This transaction review expired or changed. Review it again.',CRYPTO_GAS:'The blockchain could not estimate this transaction. Check its wallet balance and contract terms.',
 CRYPTO_SIGNING_KEY:'This address has no signing key in the wallet engine. Select a managed wallet.',CRYPTO_TX_FAILED:'The blockchain rejected this transaction. Its wallet booking was not posted.',
 CRYPTO_RECEIPT:'The transaction receipt does not match the selected wallet and asset.',CRYPTO_CONFIRMATIONS:'The transaction is waiting for blockchain confirmations.',
 CRYPTO_ACTION_ACTIVE:'Complete the existing contract action before starting another.',CRYPTO_SETTLEMENT_ASSET:'Verify and enable AG and AGi contracts on the selected blockchain.',
 CRYPTO_CHANNEL:'Select a rolling channel with valid security quantity and settlement amount.',
 CRYPTO_TRADING_CONSENT:'Confirm the amount and trading authorization before allocating funds.',
 CRYPTO_TRADING_POSITION:'Close the active robot position and pending orders before releasing these funds.',
 CRYPTO_SUSPENSE_REQUIRED:'Select a Suspense wallet.',CRYPTO_SUSPENSE_EXISTS:'A Suspense wallet with this name already holds this currency.',
 CRYPTO_SUSPENSE_BOOKING:'This booking is no longer open in the Suspense wallet.',CRYPTO_SUSPENSE_CLIENT:'Select the client’s account holder.',
 CRYPTO_SUSPENSE_CARRIED:'A booking carried over from a client’s Suspense wallet is moved into the wallet, not taken back.'
};
export class CryptoWorkspace extends SecuritiesPortfolio {
 constructor(pool,options={}){super(pool,options);this.chain=options.chain||new ChainAPI({env:this.secretEnv,fetcher:options.cryptoFetch||fetch});this.cryptoFetch=options.cryptoFetch||fetch;}
 async cryptoNetworks(actor){if(!actor?.admin)fault('FORBIDDEN',null,403);return Object.entries(NETWORKS).map(([code,n])=>({code,name:n.name,kind:n.kind,chainId:n.chainId,native:n.native,explorer:n.explorer}));}
 async approveCrypto(actor,input,key){actualAdmin(actor);if(typeof input.approved!=='boolean')fault('INVALID_FIELD','approved');
  const row=(await this.pool.query('SELECT * FROM avis_core_v2.crypto_asset_networks WHERE asset_id=$1 AND network=$2',[input.assetId,input.network])).rows[0];if(!row)fault('CRYPTO_APPROVAL_REQUIRED','assetId');
  // Disabling is immediate and does not delete existing holdings or addresses.
  const inspected=input.approved?await this.chain.inspectAsset(row.network,row.contract_address):null;
  return this.operation(actor,'CRYPTO_APPROVAL',input,key,async db=>{const current=(await db.query('SELECT * FROM avis_core_v2.crypto_asset_networks WHERE asset_id=$1 AND network=$2 FOR UPDATE',[input.assetId,input.network])).rows[0];if(current.contract_address!==row.contract_address)fault('CRYPTO_DOSSIER_CHANGED','assetId');await db.query('UPDATE avis_core_v2.crypto_asset_networks SET approved=$3,decimals=COALESCE($4,decimals),verified_at=CASE WHEN $3 THEN now() ELSE verified_at END WHERE asset_id=$1 AND network=$2',[input.assetId,input.network,input.approved,inspected?.decimals??null]);return {assetId:input.assetId,network:input.network,approved:input.approved};});
 }
 async activateCrypto(actor,input,key){access(actor,input.userId);if(!/^\d+$/.test(String(input.userId)))fault('INVALID_FIELD','userId');
  const allNetworks=input.network===undefined;
  if(!allNetworks)networkInfo(input.network);
  const networks=allNetworks?Object.keys(NETWORKS).sort():[input.network];
  return this.operation(actor,'CRYPTO_ACTIVATE',input,key,async db=>{
   const assets=(await db.query('SELECT a.currency_code,n.* FROM avis_core_v2.crypto_assets a JOIN avis_core_v2.crypto_asset_networks n USING(asset_id) WHERE a.asset_id=$1 AND n.network=ANY($2::varchar[]) AND n.approved AND n.verified_at IS NOT NULL ORDER BY n.network FOR SHARE OF a,n',[input.assetId,networks])).rows;
   if(!assets.length)fault('CRYPTO_APPROVAL_REQUIRED','assetId');
   const user=(await db.query('SELECT user_id FROM avis_core_v2.sovereign_users WHERE user_id=$1',[input.userId])).rows[0];
   if(!user)fault('ABIQ_CUSTOMER_NOT_FOUND','userId');
   const userId=String(user.user_id),wallets=[];
   // Every currency uses the same per-holder/network locks. Acquire the full
   // sorted set before creating anything so overlapping currency batches agree.
   for(const asset of assets)await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['wallet:'+userId+':'+asset.network]);
   for(const asset of assets){
    const network=asset.network;
    let wallet=await assetReceivingWallet(db,userId,network,input.assetId);
    if(!wallet){const created=newWallet(network);const encrypted=encryptKey(created.key,'wallet:'+userId+':'+network,this.secretEnv);wallet=(await db.query('INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES($1,$2,$3) RETURNING *',[userId,network,created.address])).rows[0];await db.query('INSERT INTO avis_core_v2.crypto_wallet_keys(address_id,encrypted_key) VALUES($1,$2)',[wallet.address_id,JSON.stringify(encrypted)]);}
    const accountId=await existingFundingAccount(this,db,userId,asset);
    // The coin's Suspense wallet on this chain, as the wallet scroller has it (the bank owner: "In suspense are all the same as in
    // the main scroller").
    await suspenseAccount(db,{currency:asset.currency_code,network});
    await db.query('INSERT INTO avis_core_v2.crypto_activations(user_id,asset_id,network,account_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,asset_id,network) DO UPDATE SET account_id=EXCLUDED.account_id',[userId,input.assetId,network,accountId]);
    wallets.push({addressId:String(wallet.address_id),accountId,address:wallet.public_address,network,assetId:input.assetId});
   }
   return allNetworks?{userId,assetId:input.assetId,currency:assets[0].currency_code,wallets}:wallets[0];
  });
 }
 async setCryptoWalletVisibility(actor,input,key){
  actualAdmin(actor);
  if(!uuid(input.accountId)||typeof input.visible!=='boolean')fault('INVALID_FIELD','accountId');
  return this.operation(actor,'CRYPTO_WALLET_VISIBILITY',input,key,async db=>{
   const row=(await db.query(`SELECT l.account_id,l.user_id,l.currency_code,l.network,l.wallet_scope,l.wallet_visible
     FROM avis_core_v2.ledger_accounts l
     WHERE l.account_id=$1 AND l.owner_type='USER' AND l.network IS NOT NULL
       AND l.wallet_scope IN ('FUNDING','CUSTODY','SUSPENSE') AND l.account_category='LIABILITY'
     FOR UPDATE`,[input.accountId])).rows[0];
   if(!row)fault('CRYPTO_WALLET_REQUIRED','accountId');
   if(row.wallet_visible!==input.visible)
    await db.query('UPDATE avis_core_v2.ledger_accounts SET wallet_visible=$2,updated_at=now() WHERE account_id=$1',[row.account_id,input.visible]);
   return {accountId:row.account_id,currency:row.currency_code,network:row.network,visible:input.visible};
  });
 }
 // "＋ Add currency" on the Suspense row: a Suspense wallet for an accepted coin, named by hand in its Reference field (the bank owner:
 // "We should a reference field adding for manually a name") - unnamed, the coin's own - on each blockchain the coin is accepted on.
 async createSuspenseWallet(actor,input,key){
  actualAdmin(actor);
  if(typeof input?.assetId!=='string'||!input.assetId)fault('INVALID_FIELD','assetId');
  const reference=input.reference==null||String(input.reference).trim()===''?null:text(String(input.reference),'reference',80);
  return this.operation(actor,'CRYPTO_SUSPENSE_WALLET',{assetId:input.assetId,reference},key,async db=>{
   const networks=(await db.query(`SELECT a.currency_code,n.network FROM avis_core_v2.crypto_assets a JOIN avis_core_v2.crypto_asset_networks n USING(asset_id)
    WHERE a.asset_id=$1 AND n.approved AND n.verified_at IS NOT NULL AND n.network=ANY($2::varchar[]) ORDER BY n.network`,[input.assetId,Object.keys(NETWORKS)])).rows;
   if(!networks.length)fault('CRYPTO_APPROVAL_REQUIRED','assetId');
   const currency=networks[0].currency_code;
   let walletId;
   if(reference===null)walletId=await defaultSuspenseWallet(db,currency,String(actor.id));
   else{
    const created=(await db.query(`INSERT INTO avis_core_v2.crypto_suspense_wallets(currency_code,reference,created_by) VALUES($1,$2,$3)
     ON CONFLICT DO NOTHING RETURNING wallet_id`,[currency,reference,String(actor.id)])).rows[0];
    if(!created)fault('CRYPTO_SUSPENSE_EXISTS','reference',409);
    walletId=created.wallet_id;
   }
   const accounts=[];
   for(const {network} of networks){
    const accountId=await suspenseAccount(db,{currency,network,walletId});
    await db.query('UPDATE avis_core_v2.ledger_accounts SET wallet_visible=true WHERE account_id=$1',[accountId]);
    accounts.push({accountId,network});
   }
   return {walletId,currency,reference,accounts};
  });
 }
 // An open booking of a Suspense wallet, with its coin and chain, locked with the wallet's account.
 async #openBooking(db,bookingId){
  const b=(await db.query(`SELECT b.booking_id,b.account_id,b.client_user_id,b.quantity::text AS quantity,b.journal_id,b.state,b.source,
    l.currency_code,l.network,(SELECT a.asset_id FROM avis_core_v2.crypto_assets a JOIN avis_core_v2.crypto_asset_networks n USING(asset_id)
     WHERE a.currency_code=l.currency_code AND n.network=l.network ORDER BY a.asset_id LIMIT 1) AS asset_id
   FROM avis_core_v2.crypto_suspense_bookings b JOIN avis_core_v2.ledger_accounts l ON l.account_id=b.account_id
   WHERE b.booking_id=$1 FOR UPDATE OF b,l`,[bookingId])).rows[0];
  if(!b)fault('CRYPTO_SUSPENSE_BOOKING','bookingId',404);
  if(b.state!=='OPEN')fault('CRYPTO_SUSPENSE_BOOKING','bookingId',409);
  return b;
 }
 // A booking's coins moved into the client's wallet for the same coin on the same chain once its clearing has come (the bank owner:
 // "until we get clearing"): into the account holder's it was booked for, or the one a bank administrator names (a transfer booked
 // by name).
 async releaseSuspense(actor,input,key){
  actualAdmin(actor);
  if(!uuid(input?.bookingId))fault('INVALID_FIELD','bookingId');
  if(input.userId!=null&&!/^\d{1,18}$/.test(String(input.userId)))fault('INVALID_FIELD','userId');
  const intent={bookingId:input.bookingId,userId:input.userId==null?null:String(input.userId)};
  return this.operation(actor,'CRYPTO_SUSPENSE_RELEASE',intent,key,async db=>{
   const b=await this.#openBooking(db,intent.bookingId),userId=intent.userId||(b.client_user_id==null?null:String(b.client_user_id));
   if(!userId)fault('CRYPTO_SUSPENSE_CLIENT','userId',409);
   if(!(await db.query('SELECT 1 FROM avis_core_v2.sovereign_users WHERE user_id=$1',[userId])).rows.length)fault('ABIQ_CUSTOMER_NOT_FOUND','userId',404);
   const target=await existingFundingAccount(this,db,userId,{currency_code:b.currency_code,network:b.network,asset_id:b.asset_id});
   const journalId=await this.post(db,actor,'suspense-release:'+b.booking_id,'CRYPTO_SUSPENSE_RELEASE',b.booking_id,
    [{accountId:b.account_id,direction:'DEBIT',amount:b.quantity},{accountId:target,direction:'CREDIT',amount:b.quantity}]);
   await db.query(`UPDATE avis_core_v2.crypto_suspense_bookings SET state='CLEARED',closed_journal_id=$2,target_account_id=$3,closed_by=$4,closed_at=now()
    WHERE booking_id=$1`,[b.booking_id,journalId,target,String(actor.id)]);
   return {bookingId:b.booking_id,journalId,accountId:target,userId,currency:b.currency_code,network:b.network,quantity:b.quantity};
  });
 }
 // A booking taken back when its clearing does not come (the bank owner: "when finally the settlement on NOSTRO not can completed then
 // we take it back"): all its journal booked is booked back - out of the Suspense wallet, back to the bank's common it came from.
 async returnSuspense(actor,input,key){
  actualAdmin(actor);
  if(!uuid(input?.bookingId))fault('INVALID_FIELD','bookingId');
  return this.operation(actor,'CRYPTO_SUSPENSE_RETURN',{bookingId:input.bookingId},key,async db=>{
   const b=await this.#openBooking(db,input.bookingId);
   if(b.source==='CARRIED')fault('CRYPTO_SUSPENSE_CARRIED','bookingId',409);
   const lines=(await db.query('SELECT account_id,direction,amount::text AS amount FROM avis_core_v2.ledger_entries WHERE journal_id=$1 ORDER BY entry_id',[b.journal_id])).rows;
   const journalId=await this.post(db,actor,'suspense-return:'+b.booking_id,'CRYPTO_SUSPENSE_RETURN',b.booking_id,
    lines.map(line=>({accountId:line.account_id,direction:line.direction==='DEBIT'?'CREDIT':'DEBIT',amount:line.amount})),b.journal_id);
   await db.query(`UPDATE avis_core_v2.crypto_suspense_bookings SET state='RETURNED',closed_journal_id=$2,closed_by=$3,closed_at=now() WHERE booking_id=$1`,
    [b.booking_id,journalId,String(actor.id)]);
   return {bookingId:b.booking_id,journalId,currency:b.currency_code,network:b.network,quantity:b.quantity};
  });
 }
 async selectWalletTrading(actor,input,key){return setWalletTradingSelection(this,actor,input,key);}
 async delegateWalletTrading(actor,input,key){
  const amount=decimal(money(input.amount));
  if(input.consent!==true)fault('CRYPTO_TRADING_CONSENT','consent');
  if(!uuid(input.accountId))fault('CRYPTO_WALLET_REQUIRED','accountId');
  const disclosure='By confirming below, I expressly instruct and authorize automated algorithmic trading using the designated portion of assets from this wallet. I acknowledge that cryptocurrency markets are volatile and that algorithmic trading carries a substantial risk of loss, up to and including the total loss of the allocated funds.';
  const consentHash=createHash('sha256').update(disclosure).digest('hex');
  return this.operation(actor,'CRYPTO_ROBOT_DELEGATE',{accountId:input.accountId,amount,consent:true},key,async db=>{
   const wallet=(await db.query(`SELECT account_id,user_id,currency_code,network,wallet_scope,account_category,owner_type,available_balance::text,locked_balance::text
    FROM avis_core_v2.ledger_accounts WHERE account_id=$1 FOR UPDATE`,[input.accountId])).rows[0];
   if(!wallet||wallet.owner_type!=='USER'||!['FUNDING','CUSTODY','SUSPENSE'].includes(wallet.wallet_scope)||wallet.account_category!=='LIABILITY'||!wallet.network)
    fault('CRYPTO_WALLET_REQUIRED','accountId');
   access(actor,wallet.user_id);
   // A Suspense wallet is allocated by the bank alone (its coins are not yet cleared).
   if(wallet.wallet_scope==='SUSPENSE')actualAdmin(actor);
   if(wallet.wallet_scope==='CUSTODY'&&!(await db.query(`SELECT 1 FROM avis_core_v2.crypto_assets a
    JOIN avis_core_v2.crypto_asset_networks n USING(asset_id) WHERE a.source='SECURITY' AND a.currency_code=$1
     AND n.network=$2 AND n.verified_at IS NOT NULL AND n.approved`,[wallet.currency_code,wallet.network])).rows.length)
    fault('CRYPTO_APPROVAL_REQUIRED','accountId');
   if(units(wallet.available_balance)-units(wallet.locked_balance)<units(amount))fault('INSUFFICIENT_FUNDS','amount');
   const updated=await db.query('UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance+$2::numeric,updated_at=now() WHERE account_id=$1 AND available_balance-locked_balance>=$2::numeric RETURNING available_balance::text,locked_balance::text',[wallet.account_id,amount]);
   if(updated.rows.length!==1)fault('INSUFFICIENT_FUNDS','amount');
   const row=(await db.query(`INSERT INTO avis_core_v2.wallet_trading_delegations(account_id,user_id,currency_code,network,quantity,consent_text_hash)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING delegation_id,consent_at`,[wallet.account_id,wallet.user_id,wallet.currency_code,wallet.network,amount,consentHash])).rows[0];
   return {delegationId:row.delegation_id,accountId:wallet.account_id,currency:wallet.currency_code,network:wallet.network,
    delegated:amount,available:decimal(units(updated.rows[0].available_balance)-units(updated.rows[0].locked_balance)),
    frozen:updated.rows[0].locked_balance,consentAt:new Date(row.consent_at).toISOString(),state:'ACTIVE'};
  });
 }
 async revokeWalletTrading(actor,input,key){
  if(!uuid(input.delegationId))fault('CRYPTO_WALLET_REQUIRED','delegationId');
  return this.operation(actor,'CRYPTO_ROBOT_REVOKE',{delegationId:input.delegationId},key,async db=>{
   const d=(await db.query(`SELECT delegation_id,account_id,user_id,currency_code,network,quantity::text,state
     FROM avis_core_v2.wallet_trading_delegations WHERE delegation_id=$1 FOR UPDATE`,[input.delegationId])).rows[0];
   if(!d||d.state!=='ACTIVE')fault('CRYPTO_WALLET_REQUIRED','delegationId');
   access(actor,d.user_id);
   const held=(await db.query('SELECT account_id,wallet_scope FROM avis_core_v2.ledger_accounts WHERE account_id=$1 FOR UPDATE',[d.account_id])).rows[0];
   if(held?.wallet_scope==='SUSPENSE')actualAdmin(actor);
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['wallet-trading:'+String(d.user_id)+':'+String(d.currency_code).toLowerCase()]);
   const active=(await db.query(`SELECT 1 FROM avis_core_v2.trading_robots r
     WHERE r.user_id=$1 AND (lower(r.base_asset)=lower($2) OR lower(r.quote_asset)=lower($2))
     AND ((r.enabled AND COALESCE((SELECT s.enabled FROM avis_core_v2.wallet_trading_selections s WHERE s.account_id=$3),true)) OR r.position_quantity>0 OR EXISTS
       (SELECT 1 FROM avis_core_v2.trading_robot_orders o WHERE o.robot_id=r.robot_id
        AND o.status IN ('CREATED','DISPATCHING','ACKNOWLEDGED'))) LIMIT 1`,
    [d.user_id,d.currency_code,d.account_id])).rows;
   if(active.length)fault('CRYPTO_TRADING_POSITION','delegationId');
   const wallet=await db.query(`UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance-$2::numeric,updated_at=now()
     WHERE account_id=$1 AND locked_balance>=$2::numeric RETURNING available_balance::text,locked_balance::text`,[d.account_id,d.quantity]);
   if(wallet.rows.length!==1)fault('CRYPTO_WALLET_REQUIRED','accountId');
   await db.query(`UPDATE avis_core_v2.wallet_trading_delegations SET state='REVOKED',released_at=now()
    WHERE delegation_id=$1`,[d.delegation_id]);
   return {delegationId:d.delegation_id,accountId:d.account_id,state:'REVOKED',
    available:decimal(units(wallet.rows[0].available_balance)-units(wallet.rows[0].locked_balance)),
    frozen:wallet.rows[0].locked_balance};
  });
 }
 async cryptoWallet(actor,input){const r=(await this.pool.query('SELECT address_id,user_id,network,public_address,destination_tag FROM avis_core_v2.user_deposit_addresses WHERE address_id=$1',[input.addressId])).rows[0];if(!r)fault('CRYPTO_WALLET_REQUIRED','addressId');access(actor,r.user_id);return {...r,qr:await QRCode.toDataURL(r.public_address,{margin:2,width:256,errorCorrectionLevel:'M'})};}
 async cryptoChainBalance(actor,input){const wallet=await this.cryptoWallet(actor,input),asset=(await this.pool.query('SELECT * FROM avis_core_v2.crypto_asset_networks WHERE asset_id=$1 AND network=$2',[input.assetId,wallet.network])).rows[0];if(!asset)fault('CRYPTO_APPROVAL_REQUIRED','assetId');return {...await this.chain.balance(wallet.network,wallet.public_address,asset.contract_address,asset.decimals),observedAt:new Date().toISOString()};}
 async checkCryptoNetwork(actor,input){actualAdmin(actor);return {...await this.chain.check(input.network),checkedAt:new Date().toISOString()};}
 async refreshCryptoMarkets(actor,input,key){actualAdmin(actor);const requests=['usd','eur','chf'].map(async currency=>{const base=this.secretEnv.COINGECKO_API_KEY?'https://pro-api.coingecko.com':'https://api.coingecko.com',r=await this.cryptoFetch(base+'/api/v3/coins/markets?vs_currency='+currency+'&order=market_cap_desc&per_page=200&page=1&sparkline=false&price_change_percentage=24h',{headers:this.secretEnv.COINGECKO_API_KEY?{'x-cg-pro-api-key':this.secretEnv.COINGECKO_API_KEY}:{},signal:AbortSignal.timeout(15000),redirect:'error'});if(!r.ok)fault('CRYPTO_CATALOGUE');const rows=await r.json();if(!Array.isArray(rows)||!rows.length)fault('CRYPTO_CATALOGUE');return {currency,rows};});let feeds;try{feeds=await Promise.all(requests);}catch{fault('CRYPTO_CATALOGUE');}
  return this.operation(actor,'CRYPTO_MARKET_REFRESH',input,key,async db=>{let updated=0;for(const feed of feeds)for(const r of feed.rows){if(!r.id||!Number.isFinite(r.current_price)||r.current_price<0)continue;const patch={[feed.currency]:String(r.current_price),observedAt:r.last_updated,change24h:r.price_change_percentage_24h};const result=await db.query('UPDATE avis_core_v2.crypto_assets SET market_data=market_data||$2::jsonb,market_rank=$3,observed_at=now() WHERE asset_id=$1',[r.id,JSON.stringify(patch),r.market_cap_rank]);updated+=result.rowCount||0;}return {updated};});
 }
 async cryptoSecurityDetails(actor,{cardId}){
  if(!actor?.admin)fault('FORBIDDEN',null,403);
  const r=(await this.pool.query(`SELECT c.*,d.public_address AS wallet_public_address
   FROM avis_core_v2.crypto_security_cards c LEFT JOIN avis_core_v2.user_deposit_addresses d ON d.address_id=c.wallet_address_id
   WHERE c.card_id=$1`,[cardId])).rows[0];
  if(!r)fault('CRYPTO_SECURITY','cardId');
  if(actor.customerUserId&&r.mode!=='DEMO')access(actor,r.user_id);
  const actions=actor.customerUserId?[]:(await this.pool.query('SELECT action_id,action_type,status,tx_hash,created_at,receipt,journal_id FROM avis_core_v2.crypto_chain_actions WHERE card_id=$1 ORDER BY created_at DESC LIMIT 30',[cardId])).rows;
  let sourceHolding=null;
  if(!actor.customerUserId||r.mode==='REAL'){
   const positions=await super.list(actor,'securitypositions');
   const sources=!actor.customerUserId&&r.symbol==='aAVISP'?(await this.pool.query(`SELECT t.* FROM avis_core_v2.treasury_opening_positions t
    JOIN avis_core_v2.sovereign_users u ON u.user_id=t.owner_user_id
    WHERE t.asset_code='AVISPAY-PLC-SHARES' AND t.asset_class='SECURITY' AND u.account_role='INSTITUTION'
      AND NOT EXISTS(SELECT 1 FROM avis_core_v2.treasury_register_retirements retired WHERE retired.booking_id=t.booking_id)
      AND ($1::bigint IS NULL OR t.owner_user_id=$1)`,[r.user_id||null])).rows:[];
   const candidates=positions.filter(p=>r.position_id?p.position_id===r.position_id:
    r.symbol==='aAVISP'&&(sources.length===1?p.treasury_booking_id===sources[0].booking_id&&String(p.user_id)===String(sources[0].owner_user_id)&&p.account_role==='INSTITUTION':
     sources.length===0&&p.account_role==='INSTITUTION'&&['AVISPay PLC','AVISPay PLC shares'].includes(p.name)));
   if(candidates.length===1){const p=candidates[0];sourceHolding={positionId:p.position_id,securityId:p.security_id,bookingId:p.treasury_booking_id||null,userId:p.user_id,name:p.name,
    deliveryTerms:p.register_terms?.deliveryTerms,sellingTerms:p.register_terms?.sellingTerms,
    quantity:p.quantity,currency:p.currency_code,isin:p.isin,cusip:p.cusip,assetType:p.kind==='share'?'STOCK':p.kind.toUpperCase(),
    assetValue:p.portfolio_value,price:p.market_price,reference:p.treasury_source_reference||p.reference||p.position_id,source:'Portfolio Management'};}
   else if(!r.position_id&&sources.length===1){
    const p=sources[0];sourceHolding={positionId:null,securityId:null,bookingId:p.booking_id,userId:p.owner_user_id,name:p.asset_name,
     quantity:String(p.quantity),currency:null,isin:p.isin,cusip:null,assetType:'STOCK',assetValue:null,price:null,
     reference:p.source_reference,source:'Portfolio Management / Treasury register'};
   }
  }
  let solanaWallets=[];
  const owner=sourceHolding?.userId??r.user_id;
  if(owner&&(!actor.customerUserId||String(actor.customerUserId)===String(owner))&&(!r.user_id||String(r.user_id)===String(owner))){
   const {rows}=await this.pool.query(`SELECT d.address_id::text AS id,d.public_address AS address,d.is_primary,
     i.status,i.record_id,i.mint,w.address_id AS pinned_address FROM avis_core_v2.user_deposit_addresses d
     LEFT JOIN avis_core_v2.institution_security_wallets w ON w.user_id=d.user_id AND w.address_id=d.address_id
     LEFT JOIN avis_core_v2.solana_rolling_issuances i ON i.position_id=$2 AND i.address_id=d.address_id
      AND i.wallet_address=d.public_address AND i.status IN ('SETUP','SIGNED','BOOKED')
     WHERE d.user_id=$1 AND d.network='SOLANA' ORDER BY d.address_id`,[owner,sourceHolding?.positionId||null]);
   const valid=rows.filter(w=>validAddress('SOLANA',w.address));
   const preferred=valid.find(w=>w.status)||valid.find(w=>w.pinned_address)||valid.find(w=>w.id===String(r.wallet_address_id))||valid.find(w=>w.is_primary);
   solanaWallets=(preferred?[preferred]:valid).map(w=>({id:w.id,address:w.address,userId:String(owner),
    ...(w.status==='BOOKED'?{recordId:w.record_id,mint:w.mint}:{})}));
   if(solanaWallets.length===1)solanaWallets[0].qr=await QRCode.toDataURL(solanaWallets[0].address,{margin:4,width:176,errorCorrectionLevel:'M'});
  }
  const securityId=sourceHolding?.securityId||r.security_id;
  const artId=securityArtId(securityId);
  return {...r,artId,solanaWallets,sourceHolding,actions,contract:'AVISGreenRollingSecurityToken',
   sourceSpecification:'Rolling Trade-Loop Security Token & Omni-Chain Spec v3.0',
   contractFunctions:['lockSecurityForMargin','executeRollingTradeStep','executeParallelRollingBatch','closeRollingChannel','releaseMarginCollateral','redeemForPhysicalGold']};
 }
 async createSecurityWallet(actor,input,key){
  actualAdmin(actor);if(!uuid(input.cardId)||!/^\d+$/.test(String(input.userId)))fault('INVALID_FIELD','cardId');
  if(networkInfo(input.network).kind!=='EVM')fault('CRYPTO_EVM_REQUIRED','network');
  return this.operation(actor,'SECURITY_RECEIVING_WALLET',input,key,async db=>{
   const card=(await db.query('SELECT * FROM avis_core_v2.crypto_security_cards WHERE card_id=$1 FOR UPDATE',[input.cardId])).rows[0];
   const owner=(await db.query("SELECT user_id FROM avis_core_v2.sovereign_users WHERE user_id=$1 AND account_role='INSTITUTION'",[input.userId])).rows[0];
   if(!card||!owner)fault('CRYPTO_SECURITY','cardId');
   if(card.user_id&&String(card.user_id)!==String(owner.user_id)||card.network&&card.network!==input.network)fault('CRYPTO_DOSSIER_CHANGED','cardId');
   if(card.wallet_address_id)return this.cryptoWallet(actor,{addressId:card.wallet_address_id});
   const created=newWallet(input.network),sealed=encryptKey(created.key,'wallet:'+owner.user_id+':'+input.network,this.secretEnv);
   const wallet=(await db.query('INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES($1,$2,$3,false) RETURNING address_id,user_id,network,public_address',[owner.user_id,input.network,created.address])).rows[0];
   await db.query('INSERT INTO avis_core_v2.crypto_wallet_keys(address_id,encrypted_key) VALUES($1,$2)',[wallet.address_id,JSON.stringify(sealed)]);
   await db.query('UPDATE avis_core_v2.crypto_security_cards SET user_id=$2,network=$3,wallet_address_id=$4,version=version+1 WHERE card_id=$1',[card.card_id,owner.user_id,input.network,wallet.address_id]);
   return wallet;
  });
 }
 async convertDemoSecurity(actor,input,key){actualAdmin(actor);return this.operation(actor,'CONVERT_DEMO_SECURITY',input,key,async db=>{const r=(await db.query('SELECT * FROM avis_core_v2.crypto_security_cards WHERE card_id=$1 FOR UPDATE',[input.cardId])).rows[0];if(!r||r.mode!=='DEMO')fault('CRYPTO_DEMO_REQUIRED','cardId');const code='0x'+hash({cardId:r.card_id,dossier:r.dossier,contract:'AVISGreenRollingSecurityToken:v3'});await db.query("UPDATE avis_core_v2.crypto_security_cards SET state='CONVERTED',conversion_code=$2,token_quantity=$3,version=version+1,updated_at=now() WHERE card_id=$1",[input.cardId,code,r.dossier.issuedVolume]);return {id:r.card_id,mode:'DEMO',conversionCode:code,quantity:r.dossier.issuedVolume};});}
 async prepareRealSecurity(actor,input,key){actualAdmin(actor);const quantity=money(input.quantity),tokens=money(input.tokenQuantity),reference=text(input.custodyReference,'custodyReference',128);if(!uuid(input.cardId)||!uuid(input.positionId))fault('CRYPTO_SOURCE_REQUIRED','positionId');if(!Number.isInteger(input.marginHaircutBps)||input.marginHaircutBps<0||input.marginHaircutBps>=10000||!Number.isInteger(input.tradingFeeBps)||input.tradingFeeBps<0||input.tradingFeeBps>10000)fault('INVALID_FIELD','marginHaircutBps');if(input.greenHighTechVerified!==true)fault('CRYPTO_SOURCE_REQUIRED','greenHighTechVerified');if(networkInfo(input.network).kind!=='EVM')fault('CRYPTO_EVM_REQUIRED','network');
  const requestedSymbol=input.tokenSymbol===undefined?undefined:text(input.tokenSymbol,'tokenSymbol',25);
  if(requestedSymbol!==undefined&&!/^[A-Za-z][A-Za-z0-9._-]{0,24}$/.test(requestedSymbol))fault('INVALID_FIELD','tokenSymbol');
  return this.operation(actor,'PREPARE_ROLLING_SECURITY',input,key,async db=>{
   const card=(await db.query('SELECT * FROM avis_core_v2.crypto_security_cards WHERE card_id=$1 FOR UPDATE',[input.cardId])).rows[0];if(!card||card.mode==='REAL'||card.state==='BOOKED')fault('CRYPTO_DOSSIER_CHANGED','cardId');
   const symbol=requestedSymbol??card.symbol;
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['crypto-symbol:'+symbol.toUpperCase()]);
   if((await db.query(`SELECT 1 FROM avis_core_v2.crypto_assets WHERE upper(currency_code)=upper($1)
    UNION ALL SELECT 1 FROM avis_core_v2.crypto_security_cards WHERE upper(symbol)=upper($1) AND card_id<>$2 LIMIT 1`,[symbol,card.card_id])).rows.length)fault('DUPLICATE_RECORD','tokenSymbol');
   const settlement=(await db.query("SELECT a.currency_code,n.contract_address FROM avis_core_v2.crypto_asset_networks n JOIN avis_core_v2.crypto_assets a USING(asset_id) WHERE a.currency_code IN ('AG','AGi') AND n.network=$1 AND n.approved AND n.verified_at IS NOT NULL FOR SHARE OF n",[input.network])).rows;if(!['AG','AGi'].every(code=>settlement.some(a=>a.currency_code===code&&validAddress(input.network,a.contract_address))))fault('CRYPTO_SETTLEMENT_ASSET','network');
   const p=(await db.query(`SELECT p.*,s.name,s.short_name,s.isin,s.cusip,s.currency_code,s.denomination,s.kind,s.quote_basis,s.quantity_decimals,u.account_role FROM avis_core_v2.portfolio_positions p JOIN avis_core_v2.portfolio_securities s USING(security_id) JOIN avis_core_v2.sovereign_users u USING(user_id) WHERE position_id=$1 FOR UPDATE OF p`,[input.positionId])).rows[0];
   if(!p||p.account_role!=='INSTITUTION'||!p.isin||units(p.quantity)-units(p.reserved_quantity)<quantity)fault('CRYPTO_SOURCE_REQUIRED','positionId');
   const wallet=(await db.query('SELECT * FROM avis_core_v2.user_deposit_addresses WHERE address_id=$1 AND user_id=$2 AND network=$3',[input.addressId,p.user_id,input.network])).rows[0];if(!wallet)fault('CRYPTO_WALLET_REQUIRED','addressId');
   if(card.user_id&&String(card.user_id)!==String(p.user_id)||card.network&&card.network!==input.network||card.wallet_address_id&&String(card.wallet_address_id)!==String(wallet.address_id))fault('CRYPTO_DOSSIER_CHANGED','addressId');
   if(quantity%(10n**BigInt(18-p.quantity_decimals))!==0n)fault('SECURITY_QUANTITY_PRECISION','quantity');
   const assetValue=money(securityValue(decimal(quantity),p.denomination,p.market_price,p.quote_basis,p.currency_code)),faceValue=assetValue*10n**18n/tokens;if(faceValue<=0n||faceValue*tokens/10n**18n!==assetValue)fault('INVALID_AMOUNT','tokenQuantity');
   const dossier={isin:p.isin,cusip:p.cusip||'',assetType:p.kind==='share'?'STOCK':p.kind.toUpperCase(),tokenSymbol:symbol,collateralHouseRef:reference,currency:p.currency_code,faceValue:decimal(faceValue),assetValue:decimal(assetValue),issuedVolume:decimal(tokens),marginHaircutBps:input.marginHaircutBps,tradingFeeBps:input.tradingFeeBps,goldGramsPerToken1e6:0,greenHighTechVerified:true,sourceQuantity:decimal(quantity),sourceSecurityId:p.security_id,sourcePositionId:p.position_id,source:'Green Bond / registered securities',demo:false};
   const code='0x'+hash({cardId:card.card_id,dossier,network:input.network});
   await db.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=reserved_quantity+$2,version=version+1 WHERE position_id=$1',[p.position_id,decimal(quantity)]);
   await db.query("UPDATE avis_core_v2.crypto_security_cards SET mode='REAL',state='DRAFT',name=$2,dossier=$3,conversion_code=$4,security_id=$5,position_id=$6,user_id=$7,network=$8,wallet_address_id=$9,token_quantity=$10,source_quantity=$11,symbol=$12,version=version+1,updated_at=now() WHERE card_id=$1",[card.card_id,p.name,JSON.stringify(dossier),code,p.security_id,p.position_id,p.user_id,input.network,wallet.address_id,decimal(tokens),decimal(quantity),symbol]);
   return {id:card.card_id,symbol,conversionCode:code,quantity:decimal(tokens),dossier};
  });
 }
 async createRollingChannel(actor,input,key){actualAdmin(actor);const amount=decimal(money(input.securityAmount)),gross=decimal(money(input.grossValue));if(!['AG','AGi'].includes(input.settlementAsset)||!/^\d{1,18}$/.test(String(input.channel)))fault('CRYPTO_CHANNEL','channel');return this.operation(actor,'ROLLING_CHANNEL',input,key,async db=>{const card=(await db.query('SELECT * FROM avis_core_v2.crypto_security_cards WHERE card_id=$1',[input.cardId])).rows[0];if(!card)fault('CRYPTO_SECURITY','cardId');const user=card.user_id||(await db.query("SELECT user_id FROM avis_core_v2.sovereign_users WHERE account_role='INSTITUTION' ORDER BY user_id LIMIT 1")).rows[0]?.user_id;if(!user)fault('CRYPTO_SOURCE_REQUIRED','userId');const id=randomUUID();await db.query('INSERT INTO avis_core_v2.crypto_rolling_channels(channel_id,card_id,user_id,chain_channel,settlement_asset,security_amount,gross_value) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,card.card_id,user,String(input.channel),input.settlementAsset,amount,gross]);return {id};});}
 async list(actor,view){
  if(!actor?.admin)fault('FORBIDDEN',null,403);
  if(view==='portfoliosecuritywallets'){
   actualAdmin(actor);
   // A holding issued in sub-series has a row for each of its tokens (tokenName: its name with the sub-series, issued: when).
   return (await this.pool.query(`SELECT p.position_id,p.security_id,d.address_id::text AS id,d.public_address AS address,
    p.user_id::text AS "userId",i.record_id AS "recordId",i.token_name AS "tokenName",i.created_at AS issued,i.status,i.mint,i.journal_id,i.signature,
    t.asset_code,COALESCE(c.card_id,old.card_id) AS legacy_card_id
    FROM avis_core_v2.portfolio_positions p JOIN avis_core_v2.sovereign_users u USING(user_id)
    JOIN avis_core_v2.portfolio_securities s USING(security_id)
    LEFT JOIN avis_core_v2.treasury_opening_positions t ON t.booking_id=p.treasury_booking_id
    LEFT JOIN avis_core_v2.institution_security_wallets w ON w.user_id=p.user_id
    LEFT JOIN avis_core_v2.solana_rolling_issuances i ON i.position_id=p.position_id AND i.status IN ('SETUP','SIGNED','BOOKED')
    LEFT JOIN avis_core_v2.user_deposit_addresses d ON d.address_id=COALESCE(i.address_id,w.address_id) AND d.user_id=p.user_id AND d.network='SOLANA'
    LEFT JOIN LATERAL (SELECT card_id FROM avis_core_v2.crypto_security_cards WHERE position_id=p.position_id AND mode='DEMO' ORDER BY sort_order LIMIT 1) c ON true
    LEFT JOIN LATERAL (SELECT card_id FROM avis_core_v2.crypto_security_cards WHERE symbol='aAVISP' AND mode='DEMO' AND (user_id IS NULL OR user_id=p.user_id) ORDER BY sort_order LIMIT 1) old ON t.asset_code='AVISPAY-PLC-SHARES'
    WHERE NOT p.register_removed AND u.account_role='INSTITUTION' AND s.kind NOT IN ('crypto','token')
    AND NOT EXISTS(SELECT 1 FROM avis_core_v2.treasury_register_retirements rr WHERE rr.booking_id=p.treasury_booking_id)`)).rows.map(row=>({...row,artId:securityArtId(row.security_id)}));
  }
  if(view==='tradingallowances')return walletTradingAllowances(this.pool,actor);
  if(view==='walletdelegations')return (await this.pool.query(`SELECT delegation_id,account_id,user_id,currency_code,network,quantity::text,consent_at,state
   FROM avis_core_v2.wallet_trading_delegations WHERE ($1::bigint IS NULL OR user_id=$1) AND (state='ACTIVE' OR delegation_id IN
    (SELECT delegation_id FROM avis_core_v2.wallet_trading_delegations WHERE state<>'ACTIVE' AND ($1::bigint IS NULL OR user_id=$1)
     ORDER BY consent_at DESC LIMIT 300)) ORDER BY consent_at DESC`,[actor.customerUserId||null])).rows;
  if(view==='treasurypositions'){
   if(actor.customerUserId)fault('FORBIDDEN',null,403);
   return (await this.pool.query(`SELECT t.booking_id,t.source_system,t.source_reference,t.owner_user_id,t.asset_class,
    t.asset_code,t.asset_name,t.isin,t.quantity::text,t.destination,t.ledger_account_id,t.journal_id,t.booking_reference,t.booked_by,t.booked_at,
    p.position_id,p.security_id,(p.register_terms ? 'issuerName') AS manually_ratified,(retired.booking_id IS NOT NULL) AS register_removed,pa.identifier AS portfolio_abiq_iban
    FROM avis_core_v2.treasury_opening_positions t LEFT JOIN avis_core_v2.treasury_register_retirements retired USING(booking_id) LEFT JOIN avis_core_v2.portfolio_positions p ON p.treasury_booking_id=t.booking_id
    LEFT JOIN avis_core_v2.portfolio_abiq_accounts pa ON pa.user_id=t.owner_user_id AND t.asset_class='SECURITY'
    ORDER BY t.asset_class,t.asset_code`)).rows;
  }
  if(view==='cryptomarkets')return (await this.pool.query('SELECT * FROM avis_core_v2.crypto_assets WHERE market_rank IS NOT NULL ORDER BY market_rank LIMIT 200')).rows;
  if(view==='cryptocatalogue')return (await this.pool.query(`SELECT a.*,COALESCE(jsonb_agg(jsonb_build_object('network',n.network,'contractAddress',n.contract_address,'decimals',n.decimals,'approved',n.approved,'verifiedAt',n.verified_at) ORDER BY n.network) FILTER(WHERE n.network IS NOT NULL),'[]'::jsonb) AS networks FROM avis_core_v2.crypto_assets a LEFT JOIN avis_core_v2.crypto_asset_networks n ON n.asset_id=a.asset_id AND ($1::boolean OR n.approved) WHERE $1::boolean OR n.approved GROUP BY a.asset_id ORDER BY a.market_rank NULLS LAST,a.name`,[!actor.customerUserId])).rows;
  if(view==='cryptowallets')return cryptoWalletRows(this.pool,actor);
  // The Suspense wallets are the bank's own: a customer has none (src/crypto-suspense.mjs).
  if(view==='cryptosuspense')return actor.customerUserId?[]:suspenseRows(this.pool);
  if(view==='cryptosecurities')return (await this.pool.query(`SELECT c.*,d.public_address AS wallet_public_address,
   p.security_id AS position_security,sw.public_address AS institutional_address,p.register_terms->>'deliveryTerms' AS delivery_terms,p.register_terms->>'sellingTerms' AS selling_terms
   FROM avis_core_v2.crypto_security_cards c LEFT JOIN avis_core_v2.user_deposit_addresses d ON d.address_id=c.wallet_address_id
   LEFT JOIN avis_core_v2.portfolio_positions p ON p.position_id=c.position_id AND p.user_id=c.user_id AND NOT p.register_removed
    AND ($1::bigint IS NULL OR p.user_id=$1)
   LEFT JOIN avis_core_v2.institution_security_wallets iw ON iw.user_id=p.user_id AND ($1::bigint IS NULL OR iw.user_id=$1)
   LEFT JOIN avis_core_v2.user_deposit_addresses sw ON sw.address_id=iw.address_id
   WHERE ($1::bigint IS NULL OR c.mode='DEMO' OR c.user_id=$1) ORDER BY c.sort_order`,[actor.customerUserId||null])).rows.map(r=>({...r,artId:securityArtId(r.position_security||r.security_id)}));
  if(view==='cryptonetworks')return this.cryptoNetworks(actor);
  if(view==='cryptorobots'){if(actor.customerUserId)return [];return (await this.pool.query('SELECT r.*,c.name,c.mode,c.contract_address FROM avis_core_v2.crypto_rolling_channels r JOIN avis_core_v2.crypto_security_cards c USING(card_id) ORDER BY r.updated_at DESC')).rows;}
  if(view==='cryptoactions'){if(actor.customerUserId)return [];return (await this.pool.query('SELECT action_id,card_id,user_id,network,action_type,status,tx_hash,receipt,journal_id,created_at FROM avis_core_v2.crypto_chain_actions ORDER BY created_at DESC LIMIT 100')).rows;}
  return super.list(actor,view);
 }
}
