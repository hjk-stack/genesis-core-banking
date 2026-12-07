import {Transaction} from '@solana/web3.js';
import {randomUUID} from 'node:crypto';
import {decryptKey} from './crypto/networks.mjs';
import {cryptoLedgerAccount} from './crypto/rolling-ledger.mjs';
import {institutionReceiverAddress,solanaIssuanceWallet} from './rolling-converter-wallet.mjs';
import {portfolioConverterAssets} from './rolling-converter-portfolio-source.mjs';
import {issueError,mainnet,mintReceipt,signMint,signedMintBaseUnits} from './crypto/solana-rolling-mint.mjs';
import {readMint2022,signToken2022Issue,signToken2022Setup,token2022Terms,tokenAccountOf} from './crypto/solana-token-2022.mjs';

const table='avis_core_v2.solana_rolling_issuances';
export const OPEN_ISSUANCE='An issuance of this holding is still on its way to Solana. Wait for its booking.';
const readAttempt=async(db,id,lock=false)=>(await db.query('SELECT * FROM '+table+' WHERE record_id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];
const summary=r=>({id:r.record_id,status:r.status,wallet:r.wallet_address,mint:r.mint,signature:r.signature||r.setup_signature,journalId:r.journal_id});
const FINALIZED={commitment:'finalized',encoding:'base64',maxSupportedTransactionVersion:0};
// An RPC with pruned or delayed history can miss a successful signature. A transaction counts as lapsed only once its
// blockhash expired, no node knows its signature and its effect (landed) is absent at that slot.
async function lapsed(chain,signature,wire,landed){
 const status=await chain.request('SOLANA','getSignatureStatuses',[[signature],{searchTransactionHistory:true}]);
 const valid=await chain.request('SOLANA','isBlockhashValid',[Transaction.from(Buffer.from(wire,'base64')).recentBlockhash,{commitment:'finalized'}]);
 if(valid?.value!==false||!Number.isSafeInteger(valid.context?.slot))return false;
 return status?.value?.[0]===null&&!await landed(valid.context.slot);
}
const mintAt=(chain,mint,slot)=>chain.request('SOLANA','getAccountInfo',[mint,{commitment:'finalized',encoding:'base64',...(slot===undefined?{}:{minContextSlot:slot})}]);
// A failed transaction hands the issuance's units back to the dedicated converter amount; they stay reserved in the Treasury.
const giveBack=(tx,row)=>tx.query('UPDATE avis_core_v2.portfolio_positions SET converter_quantity=converter_quantity+$2,version=version+1 WHERE position_id=$1',[row.position_id,row.source_quantity]);
// A Token-2022 setup (solana-token-2022.mjs): once finalized, the issue is signed from the mint as the chain holds it - also by
// the settlement sweep after the operator closed the converter. It signs only what the operator's issue stored for this record.
async function settleSetup(core,actor,r){
 const db=core.pool,chain=core.chain,id=r.record_id;
 await mainnet(chain);
 const receipt=await chain.request('SOLANA','getTransaction',[r.setup_signature,FINALIZED]);
 let failed=receipt?.meta?.err!=null;
 if(receipt&&!failed){
  if(receipt.transaction?.[0]!==r.setup_transaction_base64)issueError('The finalized Solana setup does not match this issuance.',409);
  await core.operation(actor,'SIGN_ROLLING_SOLANA_ISSUE',{id,setup:r.setup_signature},randomUUID(),async tx=>{
   const locked=await readAttempt(tx,id,true);
   if(locked.status!=='SETUP'||locked.setup_signature!==r.setup_signature)return {id};
   const owner=(await tx.query('SELECT user_id FROM avis_core_v2.user_deposit_addresses WHERE address_id=$1',[locked.address_id])).rows[0];
   const wallet=await solanaIssuanceWallet(tx,owner,locked.address_id,true);
   const secret=decryptKey(wallet.encrypted_key,'wallet:'+wallet.user_id+':SOLANA',core.secretEnv);
   const issued=await signToken2022Issue(chain,locked,locked.token_terms,wallet,secret);
   await tx.query('UPDATE '+table+" SET status='SIGNED',signature=$2,transaction_base64=$3,last_valid_height=$4,next_check_at=now() WHERE record_id=$1",[id,issued.signature,issued.wire,issued.height]);
   return {id};
  });
  return readAttempt(db,id);
 }
 if(!receipt){
  const height=await chain.request('SOLANA','getBlockHeight',[{commitment:'finalized'}]);
  if(height>Number(r.setup_last_valid_height))failed=await lapsed(chain,r.setup_signature,r.setup_transaction_base64,async slot=>(await mintAt(chain,r.mint,slot))?.value!==null);
  else{
   const signature=await chain.request('SOLANA','sendTransaction',[r.setup_transaction_base64,{encoding:'base64',preflightCommitment:'confirmed',maxRetries:3}]);
   if(signature!==r.setup_signature)issueError('The RPC returned a different transaction signature.',502);
  }
 }
 if(failed)await core.operation(actor,'SETTLE_ROLLING_SOLANA',{id,signature:r.setup_signature},randomUUID(),async tx=>{
  const locked=await readAttempt(tx,id,true);
  if(locked.status!=='SETUP'||locked.setup_signature!==r.setup_signature)return {id};
  await giveBack(tx,locked);
  await tx.query('UPDATE '+table+" SET status='FAILED' WHERE record_id=$1",[id]);
  return {id};
 });
 return readAttempt(db,id);
}
// Mirror the registered portfolio valuation in integer cents. Never trust a supplied mint quantity.
const defaultHaircuts=Object.freeze({'corporate-stock':'15',bond:'10',cds:'5',cash:'1','real-world-assets':'20','real-estate':'25',airplanes:'30',ships:'30',industry:'30',commodity:'15',future:'20',jewelry:'25',patents:'40',technology:'40','distressed-assets':'55'});
const moneyText=n=>String(n/100n)+'.'+String(n%100n).padStart(2,'0');
export function validateCollateralQuantity(asset,record){
 const pct=String(asset.haircut??defaultHaircuts[asset.assetClass]??'');
 const match=/^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(pct);
 if(!match||!/^\d{1,15}\.\d{2}$/.test(asset.amount))issueError('Review the registered collateral valuation.',409);
 const bps=BigInt(match[1])*100n+BigInt((match[2]||'').padEnd(2,'0'));
 if(bps>9500n)issueError('Review the registered collateral haircut.',409);
 // The bank owner, converting GENESIS: "the amount is allways the same 10.000.000 remains. For what is the haircut? That is
 // the trading value for nautilus": one token for each unit of the amount; the haircut lowers the trading value, never the tokens.
 const gross=BigInt(asset.amount.replace('.','')),retention=10000n-bps,net=gross*retention/10000n,supply=gross/100n,credit=net*retention/10000n;
 const tdParts=(asset.tokenDenomination||'1').split('.'),expectedFace=tdParts[0]+'.'+(tdParts[1]||'').padEnd(2,'0').slice(0,2);
 if(supply<1n||supply*1000000n>18446744073709551615n||
   record.haircutPct!==moneyText(bps)||record.marginHaircutBps!==Number(bps)||
   record.netCollateral!==moneyText(net)||record.creditLine!==moneyText(credit)||
   record.faceValuePerToken!==expectedFace||record.tokenSupply!==String(supply)||record.tokenVolume!==String(supply)||
   record.solana?.volume!==String(supply)||record.solana?.baseUnits!==String(supply*1000000n))
  issueError('Prepared token quantity differs from the registered amount. Prepare the holding again.',409);
}
async function source(db,record,bookingId,positionId,metadata,lock=false){
 const row=(await db.query(`SELECT p.position_id,p.user_id,p.security_id,p.treasury_booking_id,p.version,p.register_terms,u.account_role,
   p.quantity::text,(p.quantity-p.reserved_quantity)::text AS available_quantity,p.converter_quantity::text,p.issuing_price::text,p.market_price::text,
   (SELECT count(*) FROM avis_core_v2.solana_rolling_issuances i WHERE i.position_id=p.position_id AND i.status<>'FAILED')::int AS issued_series,
   s.name,s.short_name,s.kind,s.currency_code,s.isin,s.cusip,s.denomination::text,s.token_denomination::text,s.quote_basis,
   t.booking_id,t.owner_user_id,t.asset_class,t.asset_name,t.asset_code,t.source_reference,t.destination
   FROM avis_core_v2.portfolio_positions p LEFT JOIN avis_core_v2.treasury_opening_positions t ON p.treasury_booking_id=t.booking_id
   JOIN avis_core_v2.sovereign_users u USING(user_id) JOIN avis_core_v2.portfolio_securities s USING(security_id)
   WHERE (($2::uuid IS NOT NULL AND p.position_id=$2 AND p.treasury_booking_id IS NOT DISTINCT FROM $1::uuid)
     OR ($2::uuid IS NULL AND t.booking_id=$1)) AND (t.booking_id IS NULL OR p.user_id=t.owner_user_id)
     AND NOT p.register_removed AND NOT EXISTS(SELECT 1 FROM avis_core_v2.treasury_register_retirements rr WHERE rr.booking_id=t.booking_id)`+(lock?' FOR UPDATE OF p FOR SHARE OF s,u':''),[bookingId||null,positionId||null])).rows[0];
 const asset=row&&portfolioConverterAssets([row],metadata,[row])[0];
 const snap=record.treasurySnapshot;
 // The haircut was typed in the converter for this conversion and prepared with it; the Treasury holding has none.
 if(asset&&snap?.haircut!==undefined)asset.haircut=snap.haircut;
 if(!asset?.linked||asset.key!==record.assetKey||!asset.amount||asset.amount!==record.amount||asset.currency!==record.currency||
   (asset.isinOrWkn||'SPV-PRIVATE-PLACEMENT')!==record.isinOrWkn||asset.issuerName!==record.issuerName||asset.issuerId!==record.issuerId||asset.dateOfIssue!==record.dateOfIssue||
   (asset.haircut!==undefined&&Number(asset.haircut)!==Number(record.haircutPct))||
   (snap&&['assetClass','unitValue','totalValue','quantity','availableQuantity','quoteBasis','marketPrice','denomination','sourceReference','cusip','issuingPrice','haircut','artId','name',
    'symbol','isin','wkn','registrarName','registrationType','termsUri','termsSha256','transferRestriction','series'].some(k=>k in snap&&snap[k]!==asset[k]))||
   // A record prepared for one sub-series is never signed as another, nor one without a series for a holding that has one.
   (snap&&snap.series!==asset.series))
  issueError('The current Treasury holding differs from the prepared token record.',409);
 validateCollateralQuantity(asset,record);
 return {asset,row};
}
async function book(core,db,actor,r,receipt){
 if(!mintReceipt(r,receipt)||!Number.isSafeInteger(receipt.blockTime))issueError('The finalized Solana receipt does not match this issuance.',409);
 const quantity=String(signedMintBaseUnits(r)/1000000n);
 const userId=(await db.query('SELECT user_id FROM avis_core_v2.user_deposit_addresses WHERE address_id=$1',[r.address_id])).rows[0].user_id;
 const currency=r.record_id,assetId='rolling:'+currency,network='SOLANA';
 const custody=await cryptoLedgerAccount(db,{userId,currency,network,scope:'CUSTODY'});
 const backing=await cryptoLedgerAccount(db,{owner:'HOT_WALLET',currency,network,bucket:'CHAIN_CUSTODY',category:'ASSET'});
 const journal=await core.post(db,actor,'solana-mint:'+r.signature,'SECURITY_TOKEN_MINT',currency,[
  {accountId:backing,direction:'DEBIT',amount:quantity},{accountId:custody,direction:'CREDIT',amount:quantity}]);
 await db.query("INSERT INTO avis_core_v2.crypto_assets(asset_id,currency_code,name,source) VALUES($1,$2,$3,'SECURITY')",[assetId,currency,r.token_name]);
 await db.query("INSERT INTO avis_core_v2.crypto_asset_networks(asset_id,network,contract_address,decimals,approved,verified_at) VALUES($1,'SOLANA',$2,6,true,now())",[assetId,r.mint]);
 await db.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) VALUES($1,$2,'SOLANA',$3)",[userId,assetId,r.address_id]);
 await db.query(`INSERT INTO avis_core_v2.onchain_transactions(user_id,journal_id,tx_type,network,tx_hash,event_index,from_address,to_address,currency_code,asset_contract,amount,status,block_timestamp)
  VALUES($1,$2,'SECURITY_TOKEN_MINT','SOLANA',$3,0,$4,$5,$6,$4,$8,'CONFIRMED',$7)`,[userId,journal,r.signature,r.mint,r.wallet_address,currency,new Date(receipt.blockTime*1000),quantity]);
 // The bank owner: "NO block on same security is autorized as long there is from same security still amounts available". A
 // holding issued in sub-series dedicates its next one by itself once this one is booked, while units are left for it; the
 // Volume is not entered again in the holding's editor between two sub-series.
 await db.query(`UPDATE avis_core_v2.portfolio_positions p SET converter_quantity=n.next,reserved_quantity=p.reserved_quantity+n.next,version=p.version+1
  FROM (SELECT position_id,quantity/CASE WHEN register_terms->>'subSeries' ~ '^[1-9][0-9]{0,2}$' THEN (register_terms->>'subSeries')::numeric END AS next
   FROM avis_core_v2.portfolio_positions WHERE position_id=$1) n
  WHERE p.position_id=n.position_id AND n.next>0 AND p.converter_quantity=0 AND p.reserved_quantity+n.next<=p.quantity`,[r.position_id]);
 return (await db.query('UPDATE '+table+" SET status='BOOKED',journal_id=$2 WHERE record_id=$1 RETURNING *",[currency,journal])).rows[0];
}

export function solanaBooking(core){
 return async function handle({id,method,body,actor,key,readTerms,publish}){
  const db=core.pool,chain=core.chain;
  let r=await readAttempt(db,id);
  if(method==='GET'&&r&&r.status!=='FAILED')return summary(r);
  if(method==='POST'&&(!body||typeof body!=='object'||Array.isArray(body)))issueError('Choose a booking action.');
  if(method==='GET'||body.action==='issue'){
   if(method==='POST'&&(Object.keys(body).some(k=>!['action','addressId','revision','receiver'].includes(k))||!/^\d{1,19}$/.test(body.addressId)||!/^[0-9a-f]{64}$/.test(body.revision)||
    'receiver' in body&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.receiver)))issueError('Review the selected wallet and Treasury holding.');
   if(!r||r.status==='FAILED'){
    const {record,metadata,bookingId,positionId}=await readTerms();
    if(record?.id!==id||record.status!=='PREPARED'||record.solana?.mint||(!bookingId&&!positionId))issueError('Select a prepared Treasury token record.');
    const t22=record.solana?.program==='token-2022';
    if(method==='GET'){
     const {asset,row}=await source(db,record,bookingId,positionId,metadata);
     if(t22)token2022Terms(asset,record);
     const target=await solanaIssuanceWallet(db,row,r?.address_id);
     const wallets=target?[{id:target.id,address:target.address}]:[];
     // wallets: the signer (fee, rent, authorities); receiver: where the supply is booked.
     const receiver=t22&&await institutionReceiverAddress(db,row.user_id)||target?.address||null;
     return {id,status:'PREPARED',name:record.tokenName,volume:record.solana.volume,revision:asset.revision,sourceQuantity:asset.availableQuantity,sourceName:asset.name,wallets,receiver};
    }
    await mainnet(chain);
    // A mint an earlier Token-2022 setup left on the chain is issued into, never written a second time.
    const minted=t22&&r?.token_program==='token-2022'&&Boolean(readMint2022((await mintAt(chain,r.mint))?.value,r.mint));
    await core.operation(actor,'SIGN_ROLLING_SOLANA',{id,...body},key,async tx=>{
     await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['solana-rolling:'+id]);
     const prior=await readAttempt(tx,id,true);
     if(prior&&prior.status!=='FAILED')return {id};
     const {asset,row}=await source(tx,record,bookingId,positionId,metadata,true);
     if(asset.revision!==body.revision)issueError('Refresh the Treasury holding before signing.',409);
     // "NO block on same security ... as long there is from same security still amounts available": a holding is issued again
     // and again, one sub-series at a time - the next is named after the ones before it, so it waits for the one on its way.
     if((await tx.query('SELECT 1 FROM '+table+" WHERE position_id=$1 AND record_id<>$2 AND status IN ('SETUP','SIGNED')",[row.position_id,id])).rows.length)issueError(OPEN_ISSUANCE,409);
     const wallet=await solanaIssuanceWallet(tx,row,prior?.address_id,true);
     if(!wallet||String(wallet.id)!==String(body.addressId))issueError('Review the existing Solana wallet registered for this holding.',409);
     const secret=decryptKey(wallet.encrypted_key,'wallet:'+row.user_id+':SOLANA',core.secretEnv);
     const name=record.artId?record.tokenName:record.solana.name;
     if(t22){
      // "Booking into a MetaMask wallet": the supply goes to the institution's registered MetaMask address, the one the
      // operator confirmed; without one, to the signing wallet as before.
      const receiver=await institutionReceiverAddress(tx,row.user_id)||wallet.public_address;
      if(body.receiver!==undefined&&body.receiver!==receiver)issueError('The receiving wallet changed. Review the booking.',409);
      const terms=token2022Terms(asset,record),again=minted&&prior?.token_program==='token-2022'&&{...prior,wallet_address:receiver,token_account:tokenAccountOf(prior.mint,receiver)};
      const signed=again?await signToken2022Issue(chain,again,terms,wallet,secret):await signToken2022Setup(chain,id,terms,wallet,secret,receiver);
      if(prior)await tx.query('DELETE FROM '+table+" WHERE record_id=$1 AND status='FAILED'",[id]);
      await tx.query('INSERT INTO '+table+`(record_id,token_name,position_id,source_quantity,address_id,wallet_address,mint,token_account,token_program,token_terms,
        setup_signature,setup_transaction_base64,setup_last_valid_height,signature,transaction_base64,last_valid_height,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'token-2022',$9,$10,$11,$12,$13,$14,$15,$16)`,[id,name,row.position_id,asset.availableQuantity,wallet.address_id,receiver,
       again?prior.mint:signed.mint,again?again.token_account:signed.account,JSON.stringify(terms),
       again?prior.setup_signature:signed.signature,again?prior.setup_transaction_base64:signed.wire,again?prior.setup_last_valid_height:signed.height,
       again?signed.signature:null,again?signed.wire:null,again?signed.height:null,again?'SIGNED':'SETUP']);
     }else{
      const signed=await signMint(chain,record,wallet,secret);
      if(prior)await tx.query('DELETE FROM '+table+" WHERE record_id=$1 AND status='FAILED'",[id]);
      await tx.query('INSERT INTO '+table+`(record_id,token_name,position_id,source_quantity,address_id,wallet_address,mint,token_account,signature,transaction_base64,last_valid_height,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'SIGNED')`,[id,name,row.position_id,asset.availableQuantity,wallet.address_id,wallet.public_address,signed.mint,signed.account,signed.signature,signed.wire,signed.height]);
     }
     // The dedicated units are already reserved in the Treasury; signing hands them from the converter amount to this issuance.
     const taken=await tx.query('UPDATE avis_core_v2.portfolio_positions SET converter_quantity=converter_quantity-$2,version=version+1 WHERE position_id=$1 AND converter_quantity>=$2 RETURNING position_id',[row.position_id,asset.availableQuantity]);
     if(!taken.rows.length)issueError('Refresh the Treasury holding before signing.',409);
     return {id};
    });
    r=await readAttempt(db,id);
   }
  }else if(body.action!=='refresh'||Object.keys(body).length!==1)issueError('Choose a booking action.');
  if(!r)issueError('Review the Solana wallet booking first.',409);
  if(r.status==='SETUP')r=await settleSetup(core,actor,r);
  if(r.status==='SIGNED'){
   await mainnet(chain);
   const receipt=await chain.request('SOLANA','getTransaction',[r.signature,FINALIZED]);
   let failed=receipt?.meta?.err!=null;
   if(!receipt){
    const height=await chain.request('SOLANA','getBlockHeight',[{commitment:'finalized'}]);
    if(height>Number(r.last_valid_height)){
     // Never release backing while the supply exists: a classic issuance's mint exists only once it landed; a Token-2022
     // setup made its mint before, so its supply tells. An unreadable mint counts as landed.
     failed=await lapsed(chain,r.signature,r.transaction_base64,async slot=>{
      const mint=await mintAt(chain,r.mint,slot);
      return r.token_program==='token-2022'?readMint2022(mint?.value,r.mint)?.supply!==0n:mint?.value!==null;
     });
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
      await giveBack(tx,locked);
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
   AND (status IN ('SETUP','SIGNED') OR (status='BOOKED' AND published_at IS NULL))
   ORDER BY next_check_at,record_id LIMIT 4 FOR UPDATE SKIP LOCKED) RETURNING record_id`);
 await Promise.all(rows.map(async({record_id:id})=>{
  try{await refresh(id);}catch(error){console.error(JSON.stringify({operation:'SOLANA_BOOKING_RECOVERY',record:id,code:error.code||'SOLANA_BOOKING_REFRESH'}));}
 }));
}
