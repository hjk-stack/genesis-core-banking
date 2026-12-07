// Portfolio Management owns the position and valuation. Existing Treasury receipts
// retain their published identifiers, including those on historical token records.
import {createHash} from 'node:crypto';
import {securityValue} from './securities-portfolio.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const classes=Object.freeze({share:'corporate-stock',bond:'bond',note:'bond',cd:'cds'});
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const numeric=/^\d{1,36}(?:\.\d{1,18})?$/;
const positive=v=>numeric.test(String(v??''))&&/[1-9]/.test(String(v));
const clean=v=>String(v??'').trim();
const text=(v,max=200)=>clean(v).slice(0,max);
const quantity=v=>numeric.test(clean(v))?clean(v).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'):'';
// The bank owner: "The 5 bln we have now for issuance are the serial 003 (serial 002 is for Tunisia) ... Let's make 50 sub
// 003a …b serials each 100mln": a holding's conversions are the sub-series of its series, lettered in their order - a to z,
// then aa, ab and on (the 50th is ax).
export function subSeriesLetters(n){let out='';for(;n>0;n=Math.floor((n-1)/26))out=String.fromCharCode(97+(n-1)%26)+out;return out;}
// Whole and fractional units, exact (18 decimals), for the down counter.
const fixed=v=>{const m=/^(\d{1,36})(?:\.(\d{1,18}))?$/.exec(clean(v));return m?BigInt(m[1])*10n**18n+BigInt((m[2]||'').padEnd(18,'0')):null;};
const unfixed=n=>quantity(String(n/10n**18n)+'.'+String(n%10n**18n).padStart(18,'0'));
export const portfolioKey=id=>'portfolio:'+hash('AVISPay Treasury booking v1:'+String(id).toLowerCase());
export const positionKey=id=>'portfolio:'+hash('AVISPay Portfolio position v1:'+String(id).toLowerCase());
export function portfolioSources(rows,treasury){
 const sources=[];
 for(const p of rows){
  if(p?.account_role!=='INSTITUTION'||p.register_removed||!uuid.test(p.position_id)||!uuid.test(p.security_id)||['token','crypto'].includes(p.kind))continue;
  const receipt=p.current_treasury_receipt===true?{booking_id:p.treasury_booking_id,source_reference:p.treasury_source_reference}:
   p.current_treasury_receipt!==false&&p.treasury_booking_id&&treasury.find(t=>t.booking_id===p.treasury_booking_id&&t.position_id===p.position_id&&t.security_id===p.security_id&&String(t.owner_user_id)===String(p.user_id)&&!t.register_removed&&t.asset_class==='SECURITY'&&t.destination==='TREASURY_PORTFOLIO');
  // A current position remains visible even if its historical receipt is unavailable.
  // Never authorize issuance against an unresolved receipt or silently change its key.
  if(p.treasury_booking_id&&!receipt){
   if(uuid.test(p.treasury_booking_id))sources.push({p,t:{},key:portfolioKey(p.treasury_booking_id),unresolved:true});
   continue;
  }
  sources.push({p,t:receipt||{},key:receipt?portfolioKey(receipt.booking_id):positionKey(p.position_id)});
 }
 for(const t of treasury){
  if(t&&!sources.some(s=>s.key===portfolioKey(t.booking_id))&&!t.position_id&&!t.register_removed&&t.asset_class==='SECURITY'&&t.destination==='TREASURY_PORTFOLIO'&&uuid.test(t.booking_id)&&positive(t.quantity))sources.push({t,key:portfolioKey(t.booking_id)});
 }
 // A resolved holding wins over a conflicting historical reference. Never expose
 // two selectable rows with the same stable booking key.
 const resolved=new Set(sources.filter(s=>!s.unresolved).map(s=>s.key));
 const seen=new Set();
 return sources.filter(s=>{
  if(s.unresolved&&resolved.has(s.key))return false;
  if(seen.has(s.key))return false;
  seen.add(s.key);return true;
 });
}
function amountOf(p,heldQuantity=p.available_quantity){
 if(!positive(heldQuantity)||!positive(p.market_price)||!positive(p.denomination)||!['UNIT','PERCENT'].includes(p.quote_basis))return '';
 try{
  const result=securityValue(heldQuantity,p.denomination,p.market_price,p.quote_basis,p.currency_code);
  const match=/^(\d{1,15})(?:\.(\d{1,18}))?$/.exec(String(result));
  if(!match)return '';
  const amount=match[1]+'.'+(match[2]||'').padEnd(2,'0').slice(0,2);
  return positive(amount)?amount:'';
 }catch{return '';}
}
function matchMetadata(p,metadata,assetClass){
 const matches=metadata.filter(m=>p.isin&&m?.isinOrWkn===p.isin&&m.currency===p.currency_code&&m.assetClass===assetClass);
 const primary=matches.filter(m=>m.canonical===true);
 const candidates=primary.length?primary:matches;
 const unique=new Map(candidates.map(m=>[JSON.stringify([m.issuerName,m.issuerId,m.dateOfIssue]),m]));
 return unique.size===1?[...unique.values()][0]:null;
}
export function portfolioConverterAssets(rows,metadata=[],treasury=[]){
 if(!Array.isArray(rows)||!Array.isArray(metadata)||!Array.isArray(treasury))throw Error('Treasury source response');
 return portfolioSources(rows,treasury).map(({p,t,key,unresolved})=>{
  const manual=p?.register_terms||{};
  const issued=Number(p?.issued_series||0),seriesBase=/^[0-9A-Za-z]{1,8}$/.test(manual.series||'')?manual.series:'';
  const assetClass=manual.assetClass||classes[p?.kind]||'',m=p?matchMetadata(p,metadata,assetClass):null;
  const asset={key,name:text(p?.name||t.asset_name),symbol:text(p?.short_name||t.asset_code,80),assetClass,
   issuerName:text(manual.issuerName??m?.issuerName),issuerId:text(manual.issuerId??m?.issuerId,40),isinOrWkn:text(p?(p.isin||manual.wkn):t.isin,12),
   // The bank owner: "we only working in tranches even we have in treasury the full amount": the converter takes the dedicated
   // converter amount set in the holding's editor, never the whole holding.
   currency:text(p?.currency_code,3),amount:p?amountOf(p,p.converter_quantity??'0'):'',totalValue:p?amountOf(p,p.quantity):'',
   unitValue:p&&positive(p.market_price)&&p.quote_basis==='UNIT'?quantity(p.market_price):p?amountOf(p,'1'):'',
   cusip:text(p?.cusip,9),issuingPrice:quantity(p?.issuing_price),sourceReference:text(manual.sourceReference??t.source_reference??p?.treasury_source_reference),
   dateOfIssue:text(manual.dateOfIssue??m?.dateOfIssue,10),amountOpen:false,
   // The Token-2022 fields of the bank owner's template, each from the holding's register.
   isin:text(p?p.isin:t.isin,12),wkn:text(manual.wkn,6),registrarName:text(manual.registrarName,120),registrationType:text(manual.registrationType,20),
   termsUri:text(manual.termsUri,200),termsSha256:text(manual.termsSha256,64),transferRestriction:text(manual.transferRestriction,20)||'NONE',
   quantity:quantity(p?.quantity??t.quantity),availableQuantity:quantity(p?.converter_quantity),marketPrice:quantity(p?.market_price),
   denomination:quantity(p?.denomination),tokenDenomination:quantity(p?.token_denomination||'1'),quoteBasis:text(p?.quote_basis,10),source:'Treasury / Portfolio Management',linked:Boolean(p),...(unresolved?{issuanceEligible:false}:{}),
   ...(seriesBase?{series:seriesBase+subSeriesLetters(issued+1)}:{})};
  // "for holdings Haircut must be off from treasury ... The haircut is to be registered in the left side of the converter":
  // the haircut comes with each conversion, never from the Treasury register.
  const revision=hash(JSON.stringify([String(p?.version??''),asset]));
  // "NO block on same security is autorized as long there is from same security still amounts available. That means we must
  // have a down counter": what the holding's issuances took, counted down from its units (shown, never signed).
  const held=fixed(p?.quantity),taken=fixed(p?.issued_quantity??'0'),face=fixed(p?.denomination),token=fixed(p?.token_denomination||'1');
  const left=held!==null&&taken!==null&&held>=taken?held-taken:null;
  const counter=p&&left!==null?{leftUnits:unfixed(left),...(face!==null&&token?{leftVolume:unfixed(left*face/token)}:{}),
   ...(seriesBase?{seriesBase,seriesIssued:issued,seriesCount:/^[1-9]\d{0,2}$/.test(manual.subSeries||'')?Number(manual.subSeries):null}:{})}:{};
  return {...asset,revision,...counter,...(p?{positionRef:positionKey(p.position_id),artId:hash('AVISPay security art v1:'+p.security_id.toLowerCase())}:{})};
 });
}
export function portfolioSnapshot(asset){
 // The bank owner, converting GENESIS: "Check step 2". avis.land's converter takes only the fields it knows and answered a
 // snapshot with the token denomination in it "Select a current Treasury security.". Its token is 1,00 each ("in token we
 // have a denomination of 1"), and the bank checks that against its own register before it signs (rolling-converter-solana.mjs
 // validateCollateralQuantity), so the snapshot goes without it.
 const fields=["key","assetClass","issuerName","issuerId","isinOrWkn","currency","amount","dateOfIssue","revision",
  "unitValue","totalValue","cusip","issuingPrice","sourceReference","quantity","availableQuantity","marketPrice","denomination","quoteBasis",
  "symbol","isin","wkn","registrarName","registrationType","termsUri","termsSha256","transferRestriction"];
 // The sub-series a holding's conversion issues travels with it (avis.land names the token after it).
 if(asset.series)fields.push("series");
 if(asset.haircut)fields.push("haircut");
 return {...Object.fromEntries(fields.map(field=>[field,asset[field]])),...(asset.artId?{name:asset.name,artId:asset.artId}:{})};
}
