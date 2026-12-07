// Operator corrections use the original position and append to its movement history.
import {randomUUID} from 'node:crypto';
import {fault,text,decimal,money} from './core.mjs';
import {securityMetadata,securityValue} from './securities-portfolio.mjs';

const uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const classes=['corporate-stock','bond','cds','cash','real-world-assets','real-estate','airplanes','ships','industry','commodity','future','jewelry','patents','technology','distressed-assets'];
// The bank owner: "the issuing price is 100% the market price is 100% not 100. This means we must change the 2 fields into %":
// a bond, note or certificate of deposit is priced in % of its denomination.
const PERCENT_PRICED=['bond','note','cd'];
const number=(value,field)=>{
 if(!/^\d{1,18}(?:\.\d{1,18})?$/.test(String(value)))fault('INVALID_AMOUNT',field);
 return /^0+(?:\.0+)?$/.test(value)?0n:money(String(value));
};
const optional=(value,field,size)=>value?text(value,field,size):'';
// "for holdings Haircut must be off from treasury as this is not applicable for a treasury operation about 100value holding":
// a holding's terms carry no haircut; the converter takes one with each conversion.
function terms(input){
 const {assetClass='',dateOfIssue='',wkn=''}=input;
 if(assetClass&&!classes.includes(assetClass))fault('INVALID_FIELD','assetClass');
 if(dateOfIssue&&(!/^\d{4}-\d\d-\d\d$/.test(dateOfIssue)||!Number.isFinite(Date.parse(dateOfIssue))||new Date(dateOfIssue).toISOString().slice(0,10)!==dateOfIssue))fault('INVALID_FIELD','dateOfIssue');
 if(wkn&&!/^[A-Z0-9]{6}$/.test(wkn))fault('INVALID_FIELD','wkn');
 return {assetClass,dateOfIssue,wkn,issuerName:optional(input.issuerName,'issuerName',200),issuerId:optional(input.issuerId,'issuerId',40),sourceReference:optional(input.sourceReference,'sourceReference',128)};
}
// The bank owner's Token-2022 template for the converter ("the conversion and the final product must fit conform regulations"):
// the registrar with its BaFin ID, the eWpG registration type, the terms document (its link and SHA-256) and the transfer
// restriction travel from the holding onto the token. A field the editor does not send keeps its saved value.
const REGISTRATION=['Einzeleintragung','Sammeleintragung'],RESTRICTION=['KYC_ALLOWLIST_ONLY','NONE'];
// The bank owner: "The 5 bln we have now for issuance are the serial 003 (serial 002 is for Tunisia) ... Let's make 50 sub
// 003a …b serials each 100mln": the holding's series and how many sub-series it is issued in; each conversion is one of them.
export const TOKEN_TERMS=['registrarName','registrationType','termsUri','termsSha256','transferRestriction','series','subSeries'];
function tokenTerms(input,saved={}){
 const value=k=>String(input[k]??saved[k]??'').trim();
 const out={registrarName:optional(value('registrarName'),'registrarName',120),registrationType:value('registrationType'),
  termsUri:value('termsUri'),termsSha256:value('termsSha256').toLowerCase(),transferRestriction:value('transferRestriction'),
  series:value('series'),subSeries:value('subSeries')};
 if(out.series&&!/^[0-9A-Za-z]{1,8}$/.test(out.series))fault('INVALID_FIELD','series');
 if(out.subSeries&&(!/^[1-9]\d{0,2}$/.test(out.subSeries)||Number(out.subSeries)>702||!out.series))fault('INVALID_FIELD',out.series?'subSeries':'series');
 if(out.registrationType&&!REGISTRATION.includes(out.registrationType))fault('INVALID_FIELD','registrationType');
 if(out.transferRestriction&&!RESTRICTION.includes(out.transferRestriction))fault('INVALID_FIELD','transferRestriction');
 if(out.termsUri&&(out.termsUri.length>200||!/^https:\/\/[^\s"'<>\\]+$/.test(out.termsUri)||!URL.canParse(out.termsUri)))fault('INVALID_FIELD','termsUri');
 if(out.termsSha256&&!/^[0-9a-f]{64}$/.test(out.termsSha256))fault('INVALID_FIELD','termsSha256');
 return Object.fromEntries(Object.entries(out).filter(([,v])=>v));
}
export async function ratifyPortfolioRegister(core,actor,input,key){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const {bookingId,positionId,securityId}=input;
 for(const [field,value] of Object.entries({bookingId,positionId,securityId}))if(value&&!uuid.test(value))fault('INVALID_FIELD',field);
 if(!['save','remove'].includes(input.action))fault('INVALID_FIELD','action');
 const reference=input.reference?text(input.reference,'reference',128):'Register '+input.action+' '+(positionId||bookingId||key);
 return core.operation(actor,'RATIFY_PORTFOLIO_REGISTER',input,key,async db=>{
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const source=bookingId&&await one('SELECT * FROM avis_core_v2.treasury_opening_positions WHERE booking_id=$1 FOR UPDATE',[bookingId]);
  if(bookingId&&(!source||source.asset_class!=='SECURITY'||source.destination!=='TREASURY_PORTFOLIO'||await one('SELECT 1 FROM avis_core_v2.treasury_register_retirements WHERE booking_id=$1',[bookingId])))fault('TREASURY_SECURITY_SOURCE','bookingId',409);
  const originalOwner=String(input.userId||'');
  const owner=String(input.assignedUserId||originalOwner);
  // The bank owner: "Remove the non existing checks that blocks the system in the security editor". A booking made for another
  // holder, or a holder who is not an institution, no longer stops the save: the editor saves the holder it shows.
  if(!/^[1-9]\d{0,17}$/.test(owner))fault('INVALID_FIELD','userId');
  const holder=await one('SELECT account_role FROM avis_core_v2.sovereign_users WHERE user_id=$1 FOR SHARE',[owner]);
  if(!holder)fault('INVALID_FIELD','userId');
  const id=securityId||randomUUID();
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['securities:'+id]);
  let p=positionId&&await one('SELECT * FROM avis_core_v2.portfolio_positions WHERE position_id=$1 FOR UPDATE',[positionId]);
  if(positionId&&(!p||p.register_removed||p.security_id!==id||String(p.user_id)!==originalOwner||Number(input.version)!==p.version||p.treasury_booking_id&&p.treasury_booking_id!==bookingId))fault('POSITION_CHANGED','quantity',409);
  if(source){
   const attached=await one('SELECT position_id FROM avis_core_v2.portfolio_positions WHERE treasury_booking_id=$1',[bookingId]);
   if(attached&&attached.position_id!==positionId)fault('POSITION_CHANGED','securityId',409);
  }
  if(!p&&securityId){
   const previous=await one('SELECT * FROM avis_core_v2.portfolio_positions WHERE user_id=$1 AND security_id=$2 FOR UPDATE',[owner,id]);
   if(previous&&(!previous.register_removed||input.action!=='save'))fault('POSITION_CHANGED','securityId',409);
   if(previous)p=previous;
  }
  const reserved=number(p?.reserved_quantity||'0','quantity');
  // The bank owner: "should be called dedicated converter amount and in the treasury should be going to register the dedicated
  // amount", "Calls 'reserved units'": the dedicated amount sits inside the reserved units; the rest of them is locked by
  // conversions and open orders.
  const dedicatedBefore=number(p?.converter_quantity||'0','dedicated'),locked=reserved-dedicatedBefore;
  const activeOrders=()=>one("SELECT 1 FROM avis_core_v2.securities_orders WHERE security_id=$1 AND user_id=$2 AND (status='OPEN' OR status='REVIEW' AND expires_at>now()) LIMIT 1",[id,originalOwner]);
  const movement=async(pid,qty,prior)=>db.query('INSERT INTO avis_core_v2.portfolio_movements(position_id,quantity_delta,resulting_quantity,reference,actor_id) VALUES($1,$2,$3,$4,$5)',[pid,decimal(qty-prior),decimal(qty),reference,actor.id]);
  if(input.action==='remove'){
   if(source&&p&&p.treasury_booking_id!==bookingId)fault('POSITION_CHANGED','bookingId',409);
   if(!source&&!p)fault('INVALID_FIELD','positionId');
   if(reserved||p&&await activeOrders())fault('REGISTER_IN_USE','quantity',409);
   if(p){
    await db.query('UPDATE avis_core_v2.portfolio_positions SET register_removed=true,treasury_booking_id=NULL,quantity=0,version=version+1,updated_at=now() WHERE position_id=$1',[positionId]);
    await movement(positionId,0n,number(p.quantity,'quantity'));
   }
   if(source)await db.query('INSERT INTO avis_core_v2.treasury_register_retirements(booking_id,actor_id) VALUES($1,$2)',[bookingId,actor.id]);
   return {id:positionId||bookingId,removed:true};
  }
  const registered=securityId&&await one('SELECT * FROM avis_core_v2.portfolio_securities WHERE security_id=$1 FOR UPDATE',[id]);
  if(securityId&&!registered)fault('SECURITY_NOT_FOUND','securityId');
  const meta=securityMetadata({...input,...(PERCENT_PRICED.includes(input.kind)?{quoteBasis:'PERCENT'}:{}),quantityDecimals:registered?.quantity_decimals??input.quantityDecimals??0});
  if(!['share','bond','note','cd','fund','other','token','crypto'].includes(input.kind)||registered&&(['token','crypto'].includes(registered.kind)!==['token','crypto'].includes(meta.kind)))fault('INVALID_FIELD','kind');
  if(source?.asset_code==='AVISPAY-PLC-SHARES'&&meta.kind!=='share')fault('TREASURY_SECURITY_IDENTITY','kind');
  const qty=number(input.quantity,'quantity'),issue=number(input.issuingPrice,'issuingPrice'),market=number(input.marketPrice,'marketPrice');
  const dedicated=input.dedicated===undefined?dedicatedBefore:number(input.dedicated,'dedicated');
  if(qty<locked)fault('SECURITY_QUANTITY_RESERVED','quantity');
  if(qty%10n**BigInt(18-meta.quantityDecimals))fault('SECURITY_QUANTITY_PRECISION','quantity');
  if(dedicated%10n**BigInt(18-meta.quantityDecimals))fault('SECURITY_QUANTITY_PRECISION','dedicated');
  if(dedicated&&['token','crypto'].includes(meta.kind))fault('INVALID_FIELD','dedicated');
  if(locked+dedicated>qty)fault('CONVERTER_AMOUNT_TOO_HIGH','dedicated');
  if(input.portfolioIban){
   const custody=await one('SELECT identifier FROM avis_core_v2.portfolio_abiq_accounts WHERE user_id=$1',[owner]);
   if(custody?.identifier!==input.portfolioIban||['token','crypto'].includes(meta.kind))fault('INVALID_FIELD','abiq');
  }
  // The bank owner: "In account selector must be 'Portfolio Account' as the account number is wrong (Yellow marked is the security
  // account)": the Correspondent Bank Register account that keeps the holding in custody.
  // An account picked before stays with the holding even if the register closed it since.
  const custodyAccount=input.custodyAccountId===undefined?p?.custody_cash_account_id??null:input.custodyAccountId||null;
  if(custodyAccount&&(['token','crypto'].includes(meta.kind)||String(custodyAccount)!==String(p?.custody_cash_account_id)&&(!uuid.test(String(custodyAccount))||
   !await one('SELECT 1 FROM avis_core_v2.external_cash_accounts WHERE cash_account_id=$1 AND is_active',[custodyAccount]))))fault('INVALID_FIELD','custodyAccountId');
  const extra=terms(input);
  const walletTerms={};
  for(const field of ['deliveryTerms','sellingTerms']){
   const value=optional(input[field]??p?.register_terms?.[field],field,256);
   if(value)walletTerms[field]=value;
  }
  const token=tokenTerms(input,p?.register_terms);
  // Each sub-series is the same share of the holding (5.000.000 units in 50: 100.000 units, 100 mln); the dedicated
  // converter amount is one of them.
  if(token.subSeries){
   const count=BigInt(token.subSeries);
   if(qty%count||(qty/count)%10n**BigInt(18-meta.quantityDecimals))fault('SUB_SERIES_UNITS','subSeries');
   if(dedicated&&dedicated!==qty/count)fault('SUB_SERIES_VOLUME','dedicated');
  }
  const total=securityValue(decimal(qty),meta.denomination,decimal(market),meta.quoteBasis,meta.currency);
  if(input.portfolioValue!==undefined&&number(input.portfolioValue,'portfolioValue')!==number(total,'portfolioValue'))fault('INVALID_FIELD','portfolioValue');
  // A token on its way to Solana or written there keeps the terms it carries.
  if(p&&reserved&&await one("SELECT 1 FROM avis_core_v2.solana_rolling_issuances WHERE position_id=$1 AND status IN ('SETUP','SIGNED','BOOKED')",[p.position_id])){
   if(number(p.market_price,'marketPrice')!==market||Object.keys(extra).some(k=>String(p.register_terms?.[k]??'')!==extra[k])||
    TOKEN_TERMS.some(k=>String(p.register_terms?.[k]??'')!==String(token[k]??'')))fault('REGISTER_IN_USE','marketPrice',409);
  }
  const args=[id,meta.name,meta.shortName,meta.currency,meta.isin,meta.cusip,meta.denomination,meta.quoteBasis,meta.kind,meta.tokenDenomination];
  if(registered){
   const changed=registered.name!==meta.name||registered.short_name!==meta.shortName||registered.currency_code!==meta.currency||registered.isin!==meta.isin||registered.cusip!==meta.cusip||number(registered.denomination,'denomination')!==number(meta.denomination,'denomination')||number(registered.token_denomination,'tokenDenomination')!==number(meta.tokenDenomination,'tokenDenomination')||registered.quote_basis!==meta.quoteBasis||registered.kind!==meta.kind;
   if(changed){
    if(locked||await one("SELECT 1 FROM avis_core_v2.portfolio_positions WHERE security_id=$1 AND position_id IS DISTINCT FROM $2 AND NOT register_removed UNION ALL SELECT 1 FROM avis_core_v2.securities_orders WHERE security_id=$1 AND (status='OPEN' OR status='REVIEW' AND expires_at>now()) LIMIT 1",[id,positionId||null]))fault('TREASURY_SECURITY_SHARED','name',409);
    await db.query('UPDATE avis_core_v2.portfolio_securities SET name=$2,short_name=$3,currency_code=$4,isin=$5,cusip=$6,denomination=$7,quote_basis=$8,kind=$9,token_denomination=$10,manually_ratified=true WHERE security_id=$1',args);
   }
  }else await db.query("INSERT INTO avis_core_v2.portfolio_securities(security_id,name,short_name,currency_code,isin,cusip,denomination,quote_basis,kind,token_denomination,quantity_decimals,created_by,source,manually_ratified) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'MANUAL',true)",[...args,meta.quantityDecimals,actor.id]);
  let booking=bookingId||null;
  if(owner!==originalOwner){
   if(!p&&!source||reserved||await activeOrders())fault('REGISTER_IN_USE','userId',409);
   // Keep the old position and source receipt for historical statements.
   if(p){
    await db.query('UPDATE avis_core_v2.portfolio_positions SET register_removed=true,treasury_booking_id=NULL,quantity=0,version=version+1,updated_at=now() WHERE position_id=$1',[p.position_id]);
    await movement(p.position_id,0n,number(p.quantity,'quantity'));
   }
   if(source)await db.query('INSERT INTO avis_core_v2.treasury_register_retirements(booking_id,actor_id) VALUES($1,$2)',[bookingId,actor.id]);
   p=await one('SELECT * FROM avis_core_v2.portfolio_positions WHERE user_id=$1 AND security_id=$2 FOR UPDATE',[owner,id]);
   if(p&&!p.register_removed)fault('REGISTER_DESTINATION_EXISTS','userId',409);
   booking=null;
  }else if(source&&String(source.owner_user_id)!==owner){
   // A booking made for another holder moves to the holder shown by the same holder change.
   if(reserved||await activeOrders())fault('REGISTER_IN_USE','userId',409);
   await db.query('INSERT INTO avis_core_v2.treasury_register_retirements(booking_id,actor_id) VALUES($1,$2)',[bookingId,actor.id]);
   booking=null;
  }
  if(!booking&&holder.account_role==='INSTITUTION'&&!['token','crypto'].includes(meta.kind)){
   if(!extra.sourceReference||qty===0n)fault('INVALID_FIELD',!extra.sourceReference?'sourceReference':'quantity');
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['treasury-source:'+extra.sourceReference]);
   const known=await one("SELECT t.booking_id FROM avis_core_v2.treasury_opening_positions t WHERE owner_user_id=$1 AND asset_class='SECURITY' AND (source_reference=$2 OR isin=$3 OR asset_code=$4 OR (asset_code='AVISPAY-PLC-SHARES' AND $5='share' AND lower($6) IN ('avispay plc','avispay plc shares'))) AND NOT EXISTS (SELECT 1 FROM avis_core_v2.treasury_register_retirements r WHERE r.booking_id=t.booking_id) LIMIT 1",[owner,extra.sourceReference,meta.isin,id,meta.kind,meta.name]);
   // The holder's own booking is linked rather than stopping the save; a booking is never recorded twice.
   const prior=!known&&await one("SELECT t.booking_id FROM avis_core_v2.treasury_register_retirements r JOIN avis_core_v2.treasury_opening_positions t USING(booking_id) WHERE owner_user_id=$1 AND source_reference=$2 AND asset_code=$3 FOR UPDATE OF r",[owner,extra.sourceReference,meta.isin||id]);
   if(known){
    const linked=await one('SELECT position_id FROM avis_core_v2.portfolio_positions WHERE treasury_booking_id=$1',[known.booking_id]);
    if(!linked||linked.position_id===p?.position_id)booking=known.booking_id;
   }else if(prior){
    booking=prior.booking_id;
    await db.query('DELETE FROM avis_core_v2.treasury_register_retirements WHERE booking_id=$1',[booking]);
   }else{
    booking=randomUUID();
    await db.query("INSERT INTO avis_core_v2.treasury_opening_positions(booking_id,source_system,source_reference,owner_user_id,asset_class,asset_code,asset_name,isin,quantity,destination,booking_reference,booked_by) VALUES($1,$10,$2,$3,'SECURITY',$4,$5,$6,$7,'TREASURY_PORTFOLIO',$8,$9)",[booking,extra.sourceReference,owner,meta.isin||id,meta.name,meta.isin,decimal(qty),'TREASURY:'+booking,actor.id,'REGISTER:'+owner]);
   }
  }
  const pid=p?.position_id||randomUUID(),values=[pid,id,owner,decimal(qty),decimal(issue),decimal(market),booking,JSON.stringify({...extra,...walletTerms,...token}),
   decimal(locked+dedicated),decimal(dedicated),custodyAccount];
  if(p)await db.query('UPDATE avis_core_v2.portfolio_positions SET register_removed=false,quantity=$4,issuing_price=$5,market_price=$6,treasury_booking_id=$7,register_terms=$8,reserved_quantity=$9,converter_quantity=$10,custody_cash_account_id=$11,version=version+1,updated_at=now() WHERE position_id=$1 AND security_id=$2 AND user_id=$3',values);
  else await db.query('INSERT INTO avis_core_v2.portfolio_positions(position_id,security_id,user_id,quantity,issuing_price,market_price,treasury_booking_id,register_terms,reserved_quantity,converter_quantity,custody_cash_account_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',values);
  await movement(pid,qty,number(p?.quantity||'0','quantity'));
  return {id:pid,positionId:pid,bookingId:booking,securityId:id,portfolioValue:total};
 });
}

// The bank owner, after deleting a holding by accident: "We need having an undo possibility for such mistakes". A deleted
// holding keeps its prices, terms and history; its units are in its last movement and its Treasury booking in the delete request.
// A holding retired by a holder change is not a deletion: its last register request is a save, so it is never listed.
const lastMovement='SELECT quantity_delta,resulting_quantity,created_at FROM avis_core_v2.portfolio_movements WHERE position_id=p.position_id ORDER BY movement_id DESC LIMIT 1';
const lastRequest="SELECT request FROM avis_core_v2.operation_requests WHERE operation='RATIFY_PORTFOLIO_REGISTER' AND request->>'positionId'=p.position_id::text ORDER BY created_at DESC LIMIT 1";
const deleted=(joins='')=>`FROM avis_core_v2.portfolio_positions p ${joins} JOIN LATERAL (${lastMovement}) m ON m.resulting_quantity=0 AND m.quantity_delta<=0
 JOIN LATERAL (${lastRequest}) o ON o.request->>'action'='remove' WHERE p.register_removed`;
export async function deletedPortfolioPositions(db){
 const rows=(await db.query(`SELECT p.position_id,p.user_id,u.full_name,s.security_id,s.name,s.short_name,s.kind,s.currency_code,s.isin,s.denomination::text,
  s.quote_basis,p.market_price::text,(-m.quantity_delta)::text AS quantity,m.created_at AS deleted_at
  ${deleted('JOIN avis_core_v2.portfolio_securities s USING(security_id) JOIN avis_core_v2.sovereign_users u ON u.user_id=p.user_id')} ORDER BY m.created_at DESC LIMIT 100`)).rows;
 return rows.map(r=>({...r,portfolio_value:securityValue(r.quantity,r.denomination,r.market_price,r.quote_basis,r.currency_code)}));
}
export async function restorePortfolioRegister(core,actor,input,key){
 if(!actor?.admin||actor.customerUserId)fault('FORBIDDEN',null,403);
 const positionId=String(input?.positionId||'');
 if(!uuid.test(positionId))fault('INVALID_FIELD','positionId');
 const reference=input.reference?text(input.reference,'reference',128):'Register restore '+positionId;
 return core.operation(actor,'RESTORE_PORTFOLIO_REGISTER',input,key,async db=>{
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const p=await one('SELECT security_id,user_id FROM avis_core_v2.portfolio_positions WHERE position_id=$1 AND register_removed FOR UPDATE',[positionId]);
  if(!p)fault('REGISTER_NOT_RESTORABLE','positionId',409);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['securities:'+p.security_id]);
  const r=await one(`SELECT (-m.quantity_delta)::text AS quantity,o.request ${deleted()} AND p.position_id=$1`,[positionId]);
  if(!r)fault('REGISTER_NOT_RESTORABLE','positionId',409);
  // Its Treasury booking returns with it while that booking is still this holder's and no other holding's.
  const bookingId=uuid.test(String(r.request.bookingId||''))?r.request.bookingId:null;
  const source=bookingId&&await one(`SELECT t.booking_id FROM avis_core_v2.treasury_opening_positions t WHERE t.booking_id=$1 AND t.owner_user_id=$2
   AND t.asset_class='SECURITY' AND t.destination='TREASURY_PORTFOLIO' AND NOT EXISTS (SELECT 1 FROM avis_core_v2.portfolio_positions o WHERE o.treasury_booking_id=t.booking_id) FOR UPDATE`,[bookingId,p.user_id]);
  if(source)await db.query('DELETE FROM avis_core_v2.treasury_register_retirements WHERE booking_id=$1',[bookingId]);
  await db.query('UPDATE avis_core_v2.portfolio_positions SET register_removed=false,quantity=$2,treasury_booking_id=$3,version=version+1,updated_at=now() WHERE position_id=$1',[positionId,r.quantity,source?bookingId:null]);
  await db.query('INSERT INTO avis_core_v2.portfolio_movements(position_id,quantity_delta,resulting_quantity,reference,actor_id) VALUES($1,$2,$2,$3,$4)',[positionId,r.quantity,reference,actor.id]);
  return {id:positionId,positionId,restored:true,quantity:r.quantity,bookingId:source?bookingId:null};
 });
}
