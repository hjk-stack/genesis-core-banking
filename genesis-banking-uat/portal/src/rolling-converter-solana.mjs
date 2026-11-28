import {Transaction} from '@solana/web3.js';
import {randomUUID} from 'node:crypto';
import {decryptKey} from './crypto/networks.mjs';
import {cryptoLedgerAccount} from './crypto/rolling-ledger.mjs';
import {portfolioConverterAssets} from './rolling-converter-portfolio-source.mjs';
import {issueError,mainnet,mintReceipt,signMint} from './crypto/solana-rolling-mint.mjs';

const table='avis_core_v2.solana_rolling_issuances';
const readAttempt=async(db,id,lock=false)=>(await db.query('SELECT * FROM '+table+' WHERE record_id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];
const summary=r=>({id:r.record_id,status:r.status,wallet:r.wallet_address,mint:r.mint,signature:r.signature,journalId:r.journal_id});
async function source(db,record,bookingId,positionId,metadata,lock=false){
 const row=(await db.query(`SELECT p.position_id,p.user_id,p.security_id,p.treasury_booking_id,p.version,p.register_terms,u.account_role,
   p.quantity::text,(p.quantity-p.reserved_quantity)::text AS available_quantity,p.issuing_price::text,p.market_price::text,
   s.name,s.short_name,s.kind,s.currency_code,s.isin,s.cusip,s.denomination::text,s.quote_basis,
   t.booking_id,t.owner_user_id,t.asset_class,t.asset_name,t.asset_code,t.source_reference,t.destination
   FROM avis_core_v2.portfolio_positions p LEFT JOIN avis_core_v2.treasury_opening_positions t ON p.treasury_booking_id=t.booking_id
   JOIN avis_core_v2.sovereign_users u USING(user_id) JOIN avis_core_v2.portfolio_securities s USING(security_id)
   WHERE (($2::uuid IS NOT NULL AND p.position_id=$2 AND p.treasury_booking_id IS NOT DISTINCT FROM $1::uuid)
     OR ($2::uuid IS NULL AND t.booking_id=$1)) AND (t.booking_id IS NULL OR p.user_id=t.owner_user_id)
     AND NOT p.register_removed AND NOT EXISTS(SELECT 1 FROM avis_core_v2.treasury_register_retirements rr WHERE rr.booking_id=t.booking_id)`+(lock?' FOR UPDATE OF p FOR SHARE OF s,u':''),[bookingId||null,positionId||null])).rows[0];
 const asset=row&&portfolioConverterAssets([row],metadata,[row])[0];
 const snap=record.treasurySnapshot;
 if(!asset?.linked||asset.key!==record.assetKey||!asset.amount||asset.amount!==record.amount||asset.currency!==record.currency||
   (asset.isinOrWkn||'SPV-PRIVATE-PLACEMENT')!==record.isinOrWkn||asset.issuerName!==record.issuerName||asset.issuerId!==record.issuerId||asset.dateOfIssue!==record.dateOfIssue||
   (asset.haircut!==undefined&&Number(asset.haircut)!==Number(record.haircutPct))||
   (snap&&['assetClass','unitValue','totalValue','quantity','availableQuantity','quoteBasis','marketPrice','denomination','sourceReference','cusip','issuingPrice','haircut'].some(k=>k in snap&&snap[k]!==asset[k])))
  issueError('The current Treasury holding differs from the prepared token record.',409);
 return {asset,row};
}
async function book(core,db,actor,r,receipt){
 if(!mintReceipt(r,receipt)||!Number.isSafeInteger(receipt.blockTime))issueError('The finalized Solana receipt does not match this issuance.',409);
 const userId=(await db.query('SELECT user_id FROM avis_core_v2.user_deposit_addresses WHERE address_id=$1',[r.address_id])).rows[0].user_id;
 const currency=r.record_id,assetId='rolling:'+currency,network='SOLANA';
 const custody=await cryptoLedgerAccount(db,{userId,currency,network,scope:'CUSTODY'});
 const backing=await cryptoLedgerAccount(db,{owner:'HOT_WALLET',currency,network,bucket:'CHAIN_CUSTODY',category:'ASSET'});
 const journal=await core.post(db,actor,'solana-mint:'+r.signature,'SECURITY_TOKEN_MINT',currency,[
  {accountId:backing,direction:'DEBIT',amount:'1'},{accountId:custody,direction:'CREDIT',amount:'1'}]);
 await db.query("INSERT INTO avis_core_v2.crypto_assets(asset_id,currency_code,name,source) VALUES($1,$2,$3,'SECURITY')",[assetId,currency,r.token_name]);
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,contract_address,decimals,approved,verified_at) VALUES($1,'SOLANA',$2,6,true,now())",[assetId,r.mint]);
 await db.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES($1,$2,'SOLANA',$3)",[userId,assetId,r.address_id]);
 await db.query(`INSERT INTO avis_core_v2.onchain_transactions(user_id,journal_id,tx_type,network,tx_hash,event_index,from_address,to_address,currency_code,asset_contract,amount,status,block_timestamp)
  VALUES($1,$2,'SECURITY_TOKEN_MINT','SOLANA',$3,0,$4,$5,$6,$4,1,'CONFIRMED',$7)`,[userId,journal,r.signature,r.mint,r.wallet_address,currency,new Date(receipt.blockTime*1000)]);
 return (await db.query('UPDATE '+table+" SET status='BOOKED',journal_id=$2 WHERE record_id=$1 RETURNING *",[currency,journal])).rows[0];
}

export function solanaBooking(core){
 return async function handle({id,method,body,actor,key,readTerms,publish}){
  const db=core.pool,chain=core.chain;
  let r=await readAttempt(db,id);
  if(method==='GET'&&r&&r.status!=='FAILED')return summary(r);
  if(method==='POST'&&(!body||typeof body!=='object'||Array.isArray(body)))issueError('Choose a booking action.');
  if(method==='GET'||body.action==='issue'){
   if(method==='POST'&&(Object.keys(body).some(k=>!['action','addressId','revision'].includes(k))||!/^\d{1,19}$/.test(body.addressId)||!/^[0-9a-f]{64}$/.test(body.revision)))issueError('Review the selected wallet and Treasury holding.');
   if(!r||r.status==='FAILED'){
    const {record,metadata,bookingId,positionId}=await readTerms();
    if(record?.id!==id||record.status!=='PREPARED'||record.solana?.mint||(!bookingId&&!positionId))issueError('Select a prepared Treasury token record.');
    if(method==='GET'){
     const {asset,row}=await source(db,record,bookingId,positionId,metadata);
     const wallets=(await db.query(`SELECT d.address_id::text AS id,d.public_address AS address FROM avis_core_v2.user_deposit_addresses d
       JOIN avis_core_v2.crypto_wallet_keys k USING(address_id) WHERE d.user_id=$1 AND d.network='SOLANA' ORDER BY d.is_primary DESC,d.address_id`,[row.user_id])).rows;
     return {id,status:'PREPARED',name:record.tokenName,volume:record.solana.volume,revision:asset.revision,sourceQuantity:asset.availableQuantity,sourceName:asset.name,wallets:r?wallets.filter(w=>w.id===String(r.address_id)):wallets};
    }
    await mainnet(chain);
    await core.operation(actor,'SIGN_ROLLING_SOLANA',{id,...body},key,async tx=>{
     await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['solana-rolling:'+id]);
     const prior=await readAttempt(tx,id,true);
     if(prior&&prior.status!=='FAILED')return {id};
     const {asset,row}=await source(tx,record,bookingId,positionId,metadata,true);
     if(asset.revision!==body.revision)issueError('Refresh the Treasury holding before signing.',409);
     const wallet=(await tx.query(`SELECT d.*,k.encrypted_key FROM avis_core_v2.user_deposit_addresses d
       JOIN avis_core_v2.crypto_wallet_keys k USING(address_id) WHERE d.address_id=$1 AND d.user_id=$2 AND d.network='SOLANA' FOR SHARE OF d,k`,[body.addressId,row.user_id])).rows[0];
     if(prior&&String(prior.address_id)!==String(body.addressId))issueError('Retry this booking with its original wallet.');
     if(!wallet)issueError('Select an existing Solana wallet belonging to this Treasury holding.');
     const secret=decryptKey(wallet.encrypted_key,'wallet:'+row.user_id+':SOLANA',core.secretEnv);
     const signed=await signMint(chain,record,wallet,secret);
     if(prior)await tx.query('DELETE FROM '+table+" WHERE record_id=$1 AND status='FAILED'",[id]);
     await tx.query('INSERT INTO '+table+`(record_id,token_name,position_id,source_quantity,address_id,wallet_address,mint,token_account,signature,transaction_base64,last_valid_height,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'SIGNED')`,[id,record.solana.name,row.position_id,asset.availableQuantity,wallet.address_id,wallet.public_address,signed.mint,signed.account,signed.signature,signed.wire,signed.height]);
     await tx.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=reserved_quantity+$2,version=version+1 WHERE position_id=$1',[row.position_id,asset.availableQuantity]);
     return {id,mint:signed.mint,signature:signed.signature};
    });
    r=await readAttempt(db,id);
   }
  }else if(body.action!=='refresh'||Object.keys(body).length!==1)issueError('Choose a booking action.');
  if(!r)issueError('Review the Solana wallet booking first.',409);
  if(r.status==='SIGNED'){
   await mainnet(chain);
   const opts={commitment:'finalized',encoding:'base64',maxSupportedTransactionVersion:0};
   const receipt=await chain.request('SOLANA','getTransaction',[r.signature,opts]);
   let failed=receipt?.meta?.err!=null;
   if(!receipt){
    const height=await chain.request('SOLANA','getBlockHeight',[{commitment:'finalized'}]);
    if(height>Number(r.last_valid_height)){
     // An RPC with pruned or delayed history can miss a successful signature. Never release
     // backing while its mint exists, or while the signature is still known to be pending.
     const status=await chain.request('SOLANA','getSignatureStatuses',[[r.signature],{searchTransactionHistory:true}]);
     const valid=await chain.request('SOLANA','isBlockhashValid',[Transaction.from(Buffer.from(r.transaction_base64,'base64')).recentBlockhash,{commitment:'finalized'}]);
     if(valid?.value===false&&Number.isSafeInteger(valid.context?.slot)){
      const mint=await chain.request('SOLANA','getAccountInfo',[r.mint,{commitment:'finalized',minContextSlot:valid.context.slot,encoding:'base64'}]);
      failed=status?.value?.[0]===null&&mint?.value===null;
     }
    }else{
     const signature=await chain.request('SOLANA','sendTransaction',[r.transaction_base64,{encoding:'base64',preflightCommitment:'confirmed',maxRetries:3}]);
     if(signature!==r.signature)issueError('The RPC returned a different transaction signature.',502);
    }
   }
   if(receipt||failed){
    const observed=r;
    await core.operation(actor,'SETTLE_ROLLING_SOLANA',{id,signature:observed.signature},randomUUID(),async tx=>{
     const locked=await readAttempt(tx,id,true);
     if(locked.status!=='SIGNED'||locked.signature!==observed.signature)return {id};
     if(failed){
      await tx.query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=reserved_quantity-$2,version=version+1 WHERE position_id=$1',[locked.position_id,locked.source_quantity]);
      await tx.query('UPDATE '+table+" SET status='FAILED' WHERE record_id=$1",[id]);
     }else await book(core,tx,actor,locked,receipt);
     return {id};
    });
   }
   r=await readAttempt(db,id);
  }
  if(r.status==='BOOKED'&&!r.published_at){
   await publish({mint:r.mint,signature:r.signature});
   await db.query('UPDATE '+table+' SET published_at=now() WHERE record_id=$1 AND published_at IS NULL',[id]);
  }
  return summary(r);
 };
}

// Complete already signed instructions after the operator closes the converter or a bank process restarts.
export async function recoverSolanaBookings(pool,refresh){
 const {rows}=await pool.query(`UPDATE ${table} SET next_check_at=now()+interval '1 minute'
  WHERE record_id IN (SELECT record_id FROM ${table} WHERE next_check_at<=now()
   AND (status='SIGNED' OR (status='BOOKED' AND published_at IS NULL))
   ORDER BY next_check_at,record_id LIMIT 4 FOR UPDATE SKIP LOCKED) RETURNING record_id`);
 await Promise.all(rows.map(async({record_id:id})=>{
  try{await refresh(id);}catch(error){console.error(JSON.stringify({operation:'SOLANA_BOOKING_RECOVERY',record:id,code:error.code||'SOLANA_BOOKING_REFRESH'}));}
 }));
}
