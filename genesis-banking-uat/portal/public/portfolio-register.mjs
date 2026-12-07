import {portfolioValue} from './portfolio.mjs';
import {european,plainNumber,EUROPEAN_PATTERN} from './european-number.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option=(v,t)=>`<option value="${esc(v)}">${esc(t)}</option>`;
const field=(n,t,attrs='')=>`<label>${t}<input name="${n}" aria-label="${t}" ${attrs}></label>`;
const select=(n,t,options)=>`<label>${t}<select name="${n}" aria-label="${t}">${options}</select></label>`;
// "Only European form must be accepted in all the banking": every figure of the editor is typed and shown 1.234.567,89.
const numberField=(n,t)=>field(n,t,`required inputmode="decimal" pattern="${EUROPEAN_PATTERN}"`);
const numeric=['denomination','issuedVolume','tokenDenomination','quantity','reserved','dedicated','issuingPrice','marketPrice','portfolioValue','dedicatedValue','converterUnits','leftVolume'];
// The bank owner: "the issuing price is 100% the market price is 100% not 100. This means we must change the 2 fields into %":
// a bond, note or certificate of deposit is priced in % of its denomination, with no other price basis to pick.
const percentPriced=['bond','note','cd'];
const choices=entries=>entries.map(([v,t])=>option(v,t)).join('');
const trim=v=>String(v??'').replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
const scale=10n**18n;
const fixed=v=>{if(!/^\d{1,18}(?:\.\d{1,18})?$/.test(v))throw Error();const [w,d='']=v.split('.');return BigInt(w)*scale+BigInt(d.padEnd(18,'0'));};
const display=n=>trim(String(n/scale)+'.'+String(n%scale).padStart(18,'0'));
const classes=[['corporate-stock','Corporate stock'],['bond','Bond'],['cds','Certificate of deposit'],['cash','Cash'],['real-world-assets','Real-world assets'],['real-estate','Real estate'],['airplanes','Airplanes'],['ships','Ships'],['industry','Industry'],['commodity','Commodity'],['future','Future'],['jewelry','Jewelry'],['patents','Patents'],['technology','Technology'],['distressed-assets','Distressed assets']];
const kinds=[['share','Share'],['bond','Bond'],['note','Note'],['cd','Certificate of deposit'],['fund','Fund'],['other','Other'],['token','Token'],['crypto','Crypto']];
const defaultClass={share:'corporate-stock',bond:'bond',note:'bond',cd:'cds'};
// The bank owner's Token-2022 template: the token carries the holding's registrar, registration type, terms and transfer restriction.
const registrations=[['Einzeleintragung','Einzeleintragung'],['Sammeleintragung','Sammeleintragung']];
const restrictions=[['NONE','None'],['KYC_ALLOWLIST_ONLY','KYC allowlist only']];
export async function openPortfolioRegister({api,modal,isCurrent,onSaved,positionId='',bookingId=''}){
 const reads=await Promise.all(['treasurypositions','securitypositions','securities','customers','nostroclearing'].map(v=>api('views/'+v)));
 if(!isCurrent())return;
 const [receipts,positions,securities,customers,nostros]=reads.map(v=>v.rows);
 const {assets=[]}=await api('crypto/rolling-converter/assets').catch(()=>({}));
 if(!isCurrent())return;
 const identityByBooking=new Map(await Promise.all(receipts.filter(t=>t.asset_class==='SECURITY').map(async t=>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('AVISPay Treasury booking v1:'+t.booking_id.toLowerCase()));
  const key='portfolio:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  return [t.booking_id,assets.find(a=>a.key===key)];
 })));
 if(!isCurrent())return;
 const sources=receipts.filter(t=>t.asset_class==='SECURITY'&&t.destination==='TREASURY_PORTFOLIO'&&!t.register_removed);
 const original=positions.find(p=>p.position_id===positionId);
 if(positionId&&!original||bookingId&&!sources.some(t=>t.booking_id===bookingId))throw Error('Refresh the register and select the holding again.');
 const initialBooking=bookingId||original?.treasury_booking_id||'';
 // The bank owner: "In account selector must be 'Portfolio Account' as the account number is wrong (Yellow marked is the
 // security account)": the holding's custody account is picked from the Correspondent Bank Register.
 const account=c=>option(c.cash_account_id,[c.institution_name,c.bank_reference,c.currency_code,c.iban_or_account_no].filter(Boolean).join(' · '));
 const dialog=modal(positionId||bookingId?'Edit registered holding':'Book security holding',`<form class="portfolio-register"><div class="portfolio-fields"><fieldset class="portfolio-register-inputs">
 ${select('bookingId','Treasury booking',option('','New or unlinked holding')+sources.map(t=>option(t.booking_id,t.asset_name+' · '+t.source_reference)).join(''))}
 ${select('userId','Portfolio holder','')}${select('custodyAccountId','Portfolio Account',option('','—')+nostros.filter(c=>c.is_active).map(account).join(''))}
 ${select('securityId','Registered security','')}
 <div class="payment-grid">${field('name','Name of security','required maxlength="200"')}${field('shortName','Short name','required maxlength="80"')}
 ${select('kind','Security type',choices(kinds))}${select('assetClass','Converter asset class',option('','Use security type')+choices(classes))}
 ${field('issuerName','Issuer','maxlength="200"')}${field('issuerId','Issuer ID (LEI / DUNS)','maxlength="40"')}
 ${field('isin','ISIN','maxlength="12"')}${field('wkn','WKN','maxlength="6"')}${field('cusip','CUSIP','maxlength="9"')}${field('dateOfIssue','Date of issue','type="date"')}
 ${field('currency','Currency','required maxlength="3"')}${numberField('denomination','Denomination')}
 ${field('issuedVolume','Issued volume','readonly')}${numberField('portfolioValue','Portfolio value')}${numberField('tokenDenomination','Token denomination')}
 ${select('quoteBasis','Price basis',choices([['UNIT','Price per unit'],['PERCENT','% of denomination']]))}${numberField('quantity','Registered units')}
 ${field('reserved','Reserved units','readonly')}${numberField('dedicated','Volume')}
 ${numberField('issuingPrice','Issuing price')}${numberField('marketPrice','Market price')}
 ${field('dedicatedValue','Dedicated converter value','readonly')}${field('converterUnits','Converter units','readonly')}
 ${field('series','Series','maxlength="8" pattern="[0-9A-Za-z]{1,8}"')}${field('subSeries','Number of sub-series','inputmode="numeric" maxlength="3" pattern="[1-9][0-9]{0,2}"')}
 ${field('seriesIssued','Sub-series issued','readonly')}${field('leftVolume','Left to issue','readonly')}
 ${field('sourceReference','Custody / source reference','maxlength="128"')}
 ${field('deliveryTerms','Delivery terms','maxlength="256"')}${field('sellingTerms','Selling terms','maxlength="256"')}
 ${field('registrarName','Registrar · BaFin ID','maxlength="120"')}${select('registrationType','Registration type',option('','—')+choices(registrations))}
 ${field('termsUri','Terms document link','type="url" maxlength="200" pattern="https://.+"')}${field('termsFile','Terms document','type="file" accept="application/pdf"')}
 ${field('termsSha256','Terms SHA-256','readonly')}${select('transferRestriction','Transfer restriction',choices(restrictions))}
 </div>${field('reference','Revision reference','maxlength="128"')}</fieldset></div>
 <p class="payment-error" role="alert"></p><div class="payment-footer"><button type="button" data-remove>Delete register entry</button><button type="submit" class="primary">Save holding</button></div></form>`);
 const form=dialog.querySelector('form'),e=form.elements,remove=form.querySelector('[data-remove]'),error=form.querySelector('[role=alert]');
 let busy=false,removeConfirm=false,previous='',key='',source=null,position=null,locked=0n;
 const set=(k,v)=>{e[k].value=numeric.includes(k)?european(v):v??'';};
 const plain=k=>plainNumber(e[k].value)??'';
 // Coins have no custody account and no converter amount.
 function accounts(){
  const token=['token','crypto'].includes(e.kind.value);
  if(token){set('custodyAccountId','');set('dedicated','0');}
  e.custodyAccountId.disabled=token;e.dedicated.readOnly=token;valuation();
 }
 const matched=(p,t)=>p&&t&&String(p.user_id)===String(t.owner_user_id)&&!p.treasury_booking_id&&
  (t.isin?p.isin===t.isin:t.asset_code==='AVISPAY-PLC-SHARES'?p.kind==='share'&&['avispay plc','avispay plc shares'].includes(p.name?.toLowerCase()):p.name===t.asset_name);
 const suggest=original?sources.filter(t=>matched(original,t)&&!t.position_id):[];
 set('bookingId',initialBooking||(suggest.length===1?suggest[0].booking_id:''));
 e.bookingId.disabled=Boolean(initialBooking);
 // The bank owner: "should be called dedicated converter amount and in the treasury should be going to register the dedicated
 // amount", "Calls 'reserved units'": the dedicated amount joins the units already reserved; the registered units stay.
 function valuation(){
  let dedicated=0n;try{dedicated=fixed(plain('dedicated'));}catch{}
  set('reserved',display(locked+dedicated));
  const amount=q=>portfolioValue(q,plain('denomination'),plain('marketPrice'),e.quoteBasis.value,e.currency.value);
  try{set('portfolioValue',amount(plain('quantity')));}catch{set('portfolioValue','');}
  try{set('dedicatedValue',amount(plain('dedicated')));}catch{set('dedicatedValue','');}
  // "We have a converter value but not a converter unit": converter units = dedicated × denomination / tokenDenomination.
  try{set('converterUnits',display(fixed(plain('dedicated'))*fixed(plain('denomination'))/fixed(plain('tokenDenomination'))));}catch{set('converterUnits','');}
  // The bank owner: "After Denomination '1.000' a new field calls 'Issued volume' here comes 5.000.000.000, Then move the
  // Portfolio Value here comes 5.000.000.000,00 this is the cash value all the rest is the converter" and "We have 5.000.000
  // units of bonds each having 1000 denomination that makes 5.000.000.000 issued bonds": registered units × denomination.
  // "'Volume' is the Token volume not the bond issue volume": that field stays the converter's own.
  try{set('issuedVolume',display(fixed(plain('quantity'))*fixed(plain('denomination'))/scale));}catch{set('issuedVolume','');}
  // "NO block on same security is autorized as long there is from same security still amounts available. That means we must
  // have a down counter": what the holding's conversions took, counted down from its volume, and its sub-series out of their number.
  try{
   const left=fixed(plain('quantity'))-fixed(trim(position?.issued_quantity||'0'));
   set('leftVolume',left<0n?'':display(left*fixed(plain('denomination'))/fixed(plain('tokenDenomination'))));
  }catch{set('leftVolume','');}
  set('seriesIssued',e.series.value?String(Number(position?.issued_series)||0)+(e.subSeries.value?' of '+e.subSeries.value:''):'');
 }
 function pricing(loaded){
  const percent=percentPriced.includes(e.kind.value),basis=e.quoteBasis.closest('label');
  if(percent)set('quoteBasis','PERCENT');else if(basis.hidden&&!loaded)set('quoteBasis','UNIT');
  basis.hidden=percent;
  for(const [k,t] of [['issuingPrice','Issuing price'],['marketPrice','Market price']]){
   const name=percent?t+' (%)':t;e[k].closest('label').firstChild.textContent=name;e[k].setAttribute('aria-label',name);
  }
 }
 function holding(){
  const s=securities.find(x=>x.security_id===e.securityId.value);
  position=original||positions.find(p=>p.security_id===s?.security_id&&String(p.user_id)===String(source?.owner_user_id||e.userId.value));
  const terms={...identityByBooking.get(source?.booking_id),...position?.register_terms};
  for(const [k,v] of Object.entries({name:s?.name??source?.asset_name,shortName:s?.short_name,kind:s?.kind||(source?.asset_code==='AVISPAY-PLC-SHARES'?'share':source?.isin?'bond':'share'),isin:s?.isin??source?.isin,cusip:s?.cusip,currency:s?.currency_code,denomination:trim(s?.denomination||'1'),tokenDenomination:trim(s?.token_denomination||'1'),quoteBasis:s?.quote_basis||'UNIT',quantity:trim(position?.quantity??source?.quantity),dedicated:trim(position?.converter_quantity||'0'),issuingPrice:trim(position?.issuing_price??s?.reference_price),marketPrice:trim(position?.market_price??s?.reference_price),deliveryTerms:terms.deliveryTerms,sellingTerms:terms.sellingTerms,issuerName:terms.issuerName,issuerId:terms.issuerId,dateOfIssue:terms.dateOfIssue,wkn:terms.wkn,assetClass:terms.assetClass,registrarName:terms.registrarName,registrationType:terms.registrationType,termsUri:terms.termsUri,termsSha256:terms.termsSha256,transferRestriction:terms.transferRestriction||'NONE',series:terms.series,subSeries:terms.subSeries,sourceReference:terms.sourceReference??source?.source_reference}))set(k,v);
  if(!terms.assetClass)set('assetClass',defaultClass[e.kind.value]||'');
  pricing(true);
  // Units held by conversions and open orders stay reserved; the dedicated amount is what the editor changes.
  locked=position?fixed(trim(position.reserved_quantity||'0'))-fixed(trim(position.converter_quantity||'0')):0n;
  const saved=position?.custody_cash_account_id||'',kept=nostros.find(c=>c.cash_account_id===saved);
  if(kept&&![...e.custodyAccountId.options].some(o=>o.value===saved))e.custodyAccountId.insertAdjacentHTML('beforeend',account(kept));
  set('custodyAccountId',saved);
  remove.hidden=!(position||source);removeConfirm=false;remove.textContent='Delete register entry';error.textContent='';accounts();
 }
 function instruments(){
  const options=securities.filter(s=>original?s.security_id===original.security_id:source?.security_id?s.security_id===source.security_id:!['token','crypto'].includes(s.kind));
  const group=(label,rows)=>rows.length?'<optgroup label="'+label+'">'+rows.map(s=>option(s.security_id,[s.name,s.short_name,s.isin].filter(Boolean).join(' · '))).join('')+'</optgroup>':'';
  e.securityId.innerHTML=option('','Enter security manually')+group('Green Bond Databank',options.filter(s=>s.source==='GREEN_BOND'))+group('Registered securities',options.filter(s=>s.source!=='GREEN_BOND'));
  const matches=positions.filter(p=>matched(p,source));
  set('securityId',original?.security_id||source?.security_id||(matches.length===1?matches[0].security_id:''));
  e.securityId.disabled=Boolean(original||source?.security_id);holding();
 }
 function booking(){
  source=sources.find(t=>t.booking_id===e.bookingId.value);
  const holders=customers.filter(c=>c.account_role==='INSTITUTION'||String(c.user_id)===String(original?.user_id));
  e.userId.innerHTML=holders.map(c=>option(c.user_id,c.full_name)).join('');
  if(original||source)set('userId',original?.user_id||source.owner_user_id);instruments();
 }
 booking();e.bookingId.onchange=booking;e.userId.onchange=()=>{if(!position&&!source)instruments();};e.securityId.onchange=()=>{
  const selected=positions.find(p=>p.security_id===e.securityId.value&&String(p.user_id)===e.userId.value);
  if(!source&&selected?.treasury_booking_id){set('bookingId',selected.treasury_booking_id);booking();return;}
  // Auto-link a matching Treasury booking when a Green Bond Databank security is selected without one.
  if(!source&&!selected){
   const sec=securities.find(x=>x.security_id===e.securityId.value);
   const byIsin=sec?.isin&&sources.find(t=>t.isin===sec.isin);
   const byId=sec&&sources.find(t=>t.security_id===sec.security_id);
   const match=byIsin||byId;
   if(match){set('bookingId',match.booking_id);booking();return;}
  }
  holding();
 };
 e.kind.onchange=()=>{set('assetClass',defaultClass[e.kind.value]||'');pricing();accounts();};
 for(const k of ['quantity','denomination','tokenDenomination','marketPrice','currency','quoteBasis','dedicated','series'])e[k].addEventListener('input',valuation);
 // The bank owner: "Let's make 50 sub 003a …b serials each 100mln": one sub-series is the holding's units divided by their
 // number, and that is the volume of each conversion - typing the number sets it.
 e.subSeries.addEventListener('input',()=>{
  try{const count=BigInt(e.subSeries.value),units=fixed(plain('quantity'));if(count>0n&&units%count===0n&&!e.dedicated.readOnly)set('dedicated',display(units/count));}catch{}
  valuation();
 });
 // A figure typed without dots ("50000000") is shown the European way ("50.000.000") once the field is left.
 for(const k of ['denomination','tokenDenomination','quantity','dedicated','issuingPrice','marketPrice','portfolioValue'])e[k].addEventListener('change',()=>{const v=plainNumber(e[k].value);if(v!==null)set(k,v);});
 function priceFromValue(field,units,other,otherUnits){
  try{
   const percent=e.quoteBasis.value==='PERCENT';
   const numerator=fixed(plain(field))*scale*(percent?100n*scale:1n);
   const denominator=fixed(plain(units))*(percent?fixed(plain('denomination')):1n);
   set('marketPrice',display((numerator+denominator/2n)/denominator));
   set(other,portfolioValue(plain(otherUnits),plain('denomination'),plain('marketPrice'),e.quoteBasis.value,e.currency.value));
  }catch{set('marketPrice','');set(other,'');}
 }
 e.portfolioValue.oninput=()=>priceFromValue('portfolioValue','quantity','dedicatedValue','dedicated');
 const active=()=>dialog.open&&isCurrent();
 // The terms document's SHA-256 is calculated here from the chosen file; the file itself stays on this computer.
 e.termsFile.onchange=async()=>{
  const file=e.termsFile.files?.[0];if(!file)return;
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  if(active())set('termsSha256',Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''));
 };
 async function submit(action){
  if(busy||!active())return;
  if(action==='save'&&!form.reportValidity()||action==='remove'&&!e.reference.reportValidity())return;
  const payload={action,reference:e.reference.value,bookingId:e.bookingId.value,positionId:position?.position_id||'',securityId:e.securityId.value,userId:String(position?.user_id||source?.owner_user_id||e.userId.value),assignedUserId:e.userId.value,version:position?.version};
  if(action==='remove'){
   if(source&&!original&&!source.position_id){payload.positionId='';payload.securityId='';}
   if(original&&!original.treasury_booking_id)payload.bookingId='';
   payload.assignedUserId=payload.userId;
  }
  if(action==='save')for(const k of ['name','shortName','kind','assetClass','issuerName','issuerId','isin','wkn','cusip','dateOfIssue','currency','denomination','tokenDenomination','quoteBasis','quantity','issuingPrice','marketPrice','portfolioValue','sourceReference','deliveryTerms','sellingTerms','registrarName','registrationType','termsUri','termsSha256','transferRestriction','series','subSeries','dedicated','custodyAccountId'])payload[k]=numeric.includes(k)?plain(k):e[k].value;
  const hash=JSON.stringify(payload);if(hash!==previous){previous=hash;key=crypto.randomUUID();}
  busy=true;const fs=form.querySelector('fieldset');fs.disabled=true;for(const b of form.querySelectorAll('button'))b.disabled=true;
  try{await api('portfolio/register',payload,key);if(active())await onSaved(action);}
  catch(err){if(active()){error.textContent=err.message;fs.disabled=false;e.namedItem(err.field)?.focus();}}
  finally{busy=false;if(active()){fs.disabled=false;for(const b of form.querySelectorAll('button'))b.disabled=false;}}
 }
 form.onsubmit=event=>{event.preventDefault();void submit('save');};
 form.oninput=()=>{removeConfirm=false;remove.textContent='Delete register entry';};
 remove.onclick=()=>{if(!e.reference.reportValidity())return;if(!removeConfirm){removeConfirm=true;remove.textContent='Confirm deletion';return;}void submit('remove');};
}
