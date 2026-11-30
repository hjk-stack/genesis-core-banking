import {european,plainNumber,FIGURE_FIELD} from './european-number.mjs';
import {portfolioValue} from './portfolio.mjs';
// Account opening reads the existing holder register, without generating a second customer identity.
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const holderTypes=new Set(['PERSONAL','BUSINESS']);
const validHolders=holders=>(holders||[]).filter(holder=>
 holderTypes.has(holder.account_type)&&/^[1-9][0-9]*$/.test(String(holder.user_id))
).sort((a,b)=>String(a.full_name).localeCompare(String(b.full_name))||String(a.user_id).localeCompare(String(b.user_id)));

// The bank owner: Open account → Currency "Securities", with a "Quality selector (Stock,Bonds, Futures, CDs, Commodity others)
// short description, ID, ISIN/Cusip, counted units, issuing pice, denomination, market price total, price". A securities account
// is a registered holder's; the bank works out the total, for bonds and CDs from prices in % of the denomination.
export const SECURITIES='SECURITIES';
export const securityQualities=[['STOCK','Stock'],['BONDS','Bonds'],['FUTURES','Futures'],['CDS','CDs'],['COMMODITY','Commodity'],['OTHERS','Others']];
const percentPriced=new Set(['BONDS','CDS']);
const field=(name,title,attrs='')=>`<label>${esc(title)}<input name="${name}" aria-label="${esc(title)}" ${attrs}></label>`;
const figure=(name,title)=>field(name,title,'required '+FIGURE_FIELD);
const choose=(name,title,options,first='<option value="">Select…</option>')=>`<label>${esc(title)}<select name="${name}" aria-label="${esc(title)}" required>${first}${options.map(([v,t])=>`<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></label>`;
export function openAccountCurrencyField(currencies){
 const list=currencies.map(c=>[c,c]);
 return choose('currency','Currency',[...list,[SECURITIES,'Securities']])+
  `<fieldset class="open-securities" data-open-securities hidden disabled>${choose('quality','Quality',securityQualities)}`+
  field('description','Short description','required maxlength="200"')+field('identifier','ID','required maxlength="80"')+
  field('isinCusip','ISIN / CUSIP','maxlength="12" autocomplete="off" pattern="[A-Za-z0-9*@#]{9}|[A-Za-z0-9]{12}"')+
  figure('quantity','Counted units')+figure('denomination','Denomination')+choose('priceCurrency','Price currency',list,'')+
  figure('issuingPrice','Issuing price')+figure('marketPrice','Market price')+
  `<label>Total<output name="total" aria-label="Total" data-open-securities-total>—</output></label></fieldset>`;
}

export function holderRegisterField(holders){
 const options=validHolders(holders).map(holder=>{
  const registerId=holder.customer_number?('Customer '+holder.customer_number):('User '+holder.user_id);
  return `<option value="${esc(holder.user_id)}" data-account-type="${esc(holder.account_type)}">${esc(holder.full_name)} · ${esc(registerId)} · ${esc(holder.account_type)}</option>`;
 }).join('');
 return `<label data-open-account-holder hidden>Account holder register<select name="holderUserId" aria-label="Account holder register" disabled required><option value="">Select existing account holder or register new…</option><option value="NEW">+ Register new account holder</option>${options}</select></label>`;
}

export function connectAccountHolderRegister(form,holders){
 const type=form.elements.namedItem('accountType');
 const holder=form.elements.namedItem('holderUserId');
 const name=form.elements.namedItem('fullName');
 const holderRow=form.querySelector('[data-open-account-holder]');
 const nameRow=form.querySelector('[data-open-account-name]');
 if(!type||!holder||!name||!holderRow||!nameRow)throw Error('OPEN_ACCOUNT_FORM_INCOMPLETE');
 const registered=validHolders(holders);
 // Securities belong to a registered holder: the choice is there for a Personal or Business account and an existing holder.
 const currency=form.elements.namedItem('currency'),securities=form.querySelector('[data-open-securities]');
 const securityChoice=currency?.querySelector?.(`option[value="${SECURITIES}"]`),newChoice=holder.querySelector('option[value="NEW"]');
 const sync=()=>{
  const isHolder=holderTypes.has(type.value);
  holderRow.hidden=!isHolder;
  holder.disabled=!isHolder;
  holder.required=isHolder;
  if(securityChoice){securityChoice.disabled=securityChoice.hidden=!isHolder;if(!isHolder&&currency.value===SECURITIES)currency.value='';}
  const isSecurities=currency?.value===SECURITIES;
  if(securities){securities.hidden=securities.disabled=!isSecurities;}
  if(newChoice){newChoice.disabled=newChoice.hidden=isSecurities;if(isSecurities&&holder.value==='NEW')holder.value='';}
  for(const option of holder.options){
   if(!option.dataset.accountType)continue;
   option.disabled=option.dataset.accountType!==type.value;
   option.hidden=option.disabled;
  }
  const selected=isHolder?registered.find(c=>String(c.user_id)===holder.value&&c.account_type===type.value):null;
  const newHolder=!isHolder||holder.value==='NEW';
  nameRow.hidden=isHolder&&!selected&&!newHolder;
  name.disabled=!newHolder;
  name.required=newHolder;
  name.readOnly=!!selected;
  if(selected)name.value=String(selected.full_name);
  pricing();
 };
 // The prices of bonds and CDs are % of the denomination; the total is worked out as the bank does (portfolio.mjs).
 function pricing(){
  if(!securities)return;
  const e=form.elements,percent=percentPriced.has(e.namedItem('quality').value);
  for(const [key,title] of [['issuingPrice','Issuing price'],['marketPrice','Market price']]){
   const input=e.namedItem(key),label=percent?title+' (%)':title;input.closest('label').firstChild.textContent=label;input.setAttribute('aria-label',label);
  }
  const total=securities.querySelector('[data-open-securities-total]'),plain=key=>plainNumber(e.namedItem(key).value)??'';
  try{total.value=european(portfolioValue(plain('quantity'),plain('denomination'),plain('marketPrice'),percent?'PERCENT':'UNIT',e.namedItem('priceCurrency').value))+' '+e.namedItem('priceCurrency').value;}
  catch{total.value='—';}
 }
 type.addEventListener('change',()=>{holder.value='';name.value='';sync();});
 holder.addEventListener('change',()=>{name.value='';sync();});
 currency?.addEventListener('change',sync);
 securities?.addEventListener('input',pricing);
 securities?.addEventListener('change',pricing);
 sync();
}

export function buildAccountOpeningRequest(formData,holders){
 const accountType=String(formData.get('accountType')||'');
 const currencies=[String(formData.get('currency')||'')];
 if(currencies[0]===SECURITIES){
  const holder=holderTypes.has(accountType)&&validHolders(holders).find(c=>String(c.user_id)===String(formData.get('holderUserId')||'')&&c.account_type===accountType);
  if(!holder)throw Error('Select a registered account holder for the securities.');
  const value=key=>String(formData.get(key)??'').trim();
  return {userId:String(holder.user_id),accountType,securities:{quality:value('quality'),description:value('description'),identifier:value('identifier'),
   isinCusip:value('isinCusip').toUpperCase(),quantity:value('quantity'),denomination:value('denomination'),currency:value('priceCurrency'),
   issuingPrice:value('issuingPrice'),marketPrice:value('marketPrice')}};
 }
 if(holderTypes.has(accountType)){
  const selected=String(formData.get('holderUserId')||'');
  if(!selected)throw Error('Select an account holder from the register.');
  if(selected!=='NEW'){
   const holder=validHolders(holders).find(c=>String(c.user_id)===selected&&c.account_type===accountType);
   if(!holder)throw Error('Select a valid registered account holder.');
   return {userId:String(holder.user_id),accountType,currencies};
  }
 }
 return {fullName:String(formData.get('fullName')||'').trim(),accountType,currencies};
}
