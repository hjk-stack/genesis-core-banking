import {showBankDialog} from './bank-dialog.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// "Only European form must be accepted in all the banking": 1.234.567,89.
const number=s=>{const[w,f='']=String(s??0).split('.');return w.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+f.replace(/0+$/,'').padEnd(2,'0');};
const date=s=>s?new Date(s).toLocaleString():'—';
const abiq=s=>/^TN\d{2}AVIP000\d{15}$/.test(s||'')?s.slice(0,14)+' '+s.slice(14):/^TN\d{2}AVIP\d{17}$/.test(s||'')?s.slice(0,11)+' '+s.slice(11):s;
export const accountTypes=[['PERSONAL','Personal'],['BUSINESS','Business'],['COMMON','Common Account'],['SUSPENSE','Suspense Account']];
const name=type=>accountTypes.find(t=>t[0]===type)?.[1]||type;
const backoffice=a=>['COMMON','SUSPENSE'].includes(a.account_type);
const accountIban=a=>a.abiq_iban||(/^(?:TN\d{2}AVIP(?:000\d{15}|\d{17})|AQ\d{2}[A-Z0-9]{4}\d{18})$/.test(a.account_reference||'')?a.account_reference:'');
const purpose=a=>({FUNDING:'Funding',CUSTODY:'Custody',MARGIN:'Margin'})[a.wallet_scope]||'';
const accountType=a=>name(a.account_type)+(!backoffice(a)&&['CUSTODY','MARGIN'].includes(a.wallet_scope)?' · '+purpose(a):'');
function accountRows(rows){
 return rows.map(r=>`<tr data-account-row="${esc(r.account_id)}" data-backoffice="${backoffice(r)}" tabindex="0"><td>${backoffice(r)?'<span>'+esc(r.display_name)+'</span><br>':''}<span class="account-number">${esc(abiq(accountIban(r)))}</span></td><td>${esc(accountType(r))}</td><td>${esc(r.currency_code)}${r.network?' · '+esc(r.network):''}</td><td>${esc(number(r.credit))}</td><td>${esc(number(r.debit))}</td><td>${esc(r.reference_id||'—')}</td><td>${esc(number(r.available_balance))}</td><td>${esc(number(r.locked_balance))}</td><td class="account-row-actions"><button type="button" data-movements-toggle aria-expanded="false" aria-label="Show movements for ${esc(accountIban(r))}">Movements</button><button type="button" data-open-account>${backoffice(r)?'View statement':'View details'}</button></td></tr><tr data-movements-for="${esc(r.account_id)}" hidden><td colspan="9"></td></tr>`).join('');
}
function groups(rows,isBackoffice){
 const grouped=new Map();for(const a of rows){const key=isBackoffice?a.account_type:String(a.user_id);if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(a);}
 return [...grouped.values()].map((accounts,i)=>{const a=accounts[0],title=isBackoffice?name(a.account_type):a.full_name;return `<details class="account-group" ${i===0?'open':''}><summary><span>${esc(title)}${isBackoffice?'':` · User ${esc(a.user_id)}`}</span><span>${accounts.length} accounts</span></summary><div class="table-wrap"><table><thead><tr><th>ABIQ IBAN</th><th>Type</th><th>Currency / asset</th><th>Credit</th><th>Debit</th><th>Reference</th><th>Available</th><th>Reserved</th><th></th></tr></thead><tbody>${accountRows(accounts)}</tbody></table></div></details>`;}).join('');
}
export function accountSummaryTable(rows,title='Account summary'){return `<section class="panel account-summary"><div class="panel-header"><h2>${esc(title)}</h2><span>${rows.length} accounts</span></div>${groups(rows,false)}</section>`;}
export function backofficeAccountTable(rows){return `<section class="panel account-summary"><div class="panel-header"><h2>AVISPay Core Institution</h2><span>${rows.length} accounts</span></div>${groups(rows,true)}${rows.length?'':'<p class="panel-empty">No accounts of this type yet.</p>'}</section>`;}
// The bank owner: "the account section must be edited into tiles forming". Each back-office group (Common, Suspense, NOSTRO)
// and each account holder is one tile, as on the Treasury page; a tap opens its accounts in a window of their own
// (createAccountGroups), with every tool they had on the page.
const plural=(n,one)=>n+' '+one+(n===1?'':'s');
const assets=rows=>[...new Set(rows.map(r=>r.currency_code))].join(' · ');
const tile=(attrs,label,kicker,title,value,meta)=>`<article class="treasury-tile"><button type="button" class="treasury-tile-open" ${attrs} aria-label="${esc(label)}"><span class="treasury-tile-kicker">${esc(kicker)}</span><strong>${esc(title)}</strong><span class="treasury-tile-value">${esc(value)}</span><span class="treasury-tile-meta">${esc(meta)}</span></button></article>`;
const tileGroup=(id,title,count,tiles,empty)=>`<section class="treasury-group" data-account-tiles="${id}"><div class="treasury-group-head"><h2>${esc(title)}</h2><span>${esc(count)}</span></div>${tiles.length?`<div class="treasury-tiles">${tiles.join('')}</div>`:`<p class="panel-empty">${esc(empty)}</p>`}</section>`;
export const accountGroupTitle=key=>key==='NOSTRO'?'NOSTRO':name(key);
// AVISPay PLC is the core institution and platform developer, not a frontend account holder. The institution user
// and the duplicate "AVISPay PLC" record are shown merged into one tile in the AVISPay Core Institution section,
// alongside the bank's own Common, Suspense and NOSTRO groups. Display only - no account, owner or balance is changed.
export const isInstitutionHolder=a=>a.account_role==='INSTITUTION'||a.full_name==='AVISPay PLC';
export function accountTiles({holders=[],backoffice=[],nostro=[],type='',after=''}){
 const office=[['COMMON',backoffice.filter(a=>a.account_type==='COMMON')],['SUSPENSE',backoffice.filter(a=>a.account_type==='SUSPENSE')],['NOSTRO',nostro]]
  .filter(([key])=>!type||type===key).map(([key,rows])=>tile(`data-account-group="${key}"`,'Open '+accountGroupTitle(key),'AVISPay Core',accountGroupTitle(key),plural(rows.length,'account'),assets(rows)));
 // The institution's own accounts, every AVISPay PLC record folded into one tile (only in the full, unfiltered view).
 const institution=holders.filter(isInstitutionHolder);
 const core=(!type&&institution.length?[tile('data-account-group="INSTITUTION"','Open AVISPay Core Institution accounts','AVISPay Core','AVISPay PLC',plural(institution.length,'account'),assets(institution))]:[]).concat(office);
 const byHolder=new Map();for(const a of holders){if(isInstitutionHolder(a))continue;const id=String(a.user_id);if(!byHolder.has(id))byHolder.set(id,[]);byHolder.get(id).push(a);}
 const people=[...byHolder].filter(([,rows])=>!type||rows[0].account_type===type).map(([id,rows])=>tile(`data-account-holder="${esc(id)}"`,'Open accounts of '+rows[0].full_name,
  name(rows[0].account_type)+' · User '+id,rows[0].full_name,plural(rows.length,'account'),assets(rows)));
 return (['','COMMON','SUSPENSE'].includes(type)?tileGroup('backoffice','AVISPay Core Institution',plural(core.length,'group'),core,'No accounts of this type yet.'):'')+
  after+(['','PERSONAL','BUSINESS'].includes(type)?tileGroup('holders','Account holders',plural(people.length,'holder'),people,'No account holders yet.'):'');
}
// A window moved by its heading, kept on the screen.
export function draggable(dialog){
 const handle=dialog.querySelector('.account-window-handle');handle.onpointerdown=e=>{
  if(e.button!==0||e.target.closest('button'))return;const r=dialog.getBoundingClientRect(),x=e.clientX,y=e.clientY;handle.setPointerCapture(e.pointerId);
  handle.onpointermove=m=>{if(!handle.hasPointerCapture(m.pointerId))return;dialog.style.margin='0';dialog.style.left=Math.max(0,Math.min(innerWidth-r.width,r.left+m.clientX-x))+'px';dialog.style.top=Math.max(0,Math.min(innerHeight-50,r.top+m.clientY-y))+'px';};
  handle.onpointerup=m=>{handle.releasePointerCapture(m.pointerId);handle.onpointermove=null;};
 };
}
// A tile's window: content(key) gives its title, subtitle and accounts as the page shows them, bind(root) their tools. A
// refresh (the page read again, after an action) paints the open window anew from what was read.
export function createAccountGroups({content,bind}){
 const dialog=document.createElement('dialog');dialog.className='account-group-dialog';document.body.append(dialog);
 let current=null;
 const close=()=>{current=null;dialog.close();dialog.replaceChildren();dialog.removeAttribute('style');};
 dialog.oncancel=e=>{e.preventDefault();close();};
 function paint(){
  const view=content(current);if(!view){close();return;}
  dialog.innerHTML=`<div class="dialog-heading account-window-handle"><div><h2>${esc(view.title)}</h2><p>${esc(view.subtitle)}</p></div><button class="close" type="button" aria-label="${esc('Close '+view.title)}">×</button></div><div class="account-group-content">${view.html}</div>`;
  dialog.querySelector('.close').onclick=close;draggable(dialog);bind(dialog.querySelector('.account-group-content'));
 }
 return {open(key){current=String(key);paint();if(current&&!dialog.open)showBankDialog(dialog);},refresh(){if(current&&dialog.open)paint();},close};
}
const entryRows=(accountId,rows)=>rows.map(e=>`<tr data-movement="${esc(e.entry_id)}" data-account="${esc(accountId)}" tabindex="0"><td>${esc(date(e.created_at))}</td><td>${esc(e.reference_id||'—')}</td><td>${e.direction==='CREDIT'?esc(number(e.amount)):''}</td><td>${e.direction==='DEBIT'?esc(number(e.amount)):''}</td><td>${esc(number(e.running_balance))}</td><td><button type="button">View movement</button></td></tr>`).join('');
const movementTable=(accountId,entries)=>`<div class="table-wrap"><table class="account-movements"><thead><tr><th>Date and time</th><th>Reference</th><th>Credit</th><th>Debit</th><th>Balance</th><th></th></tr></thead><tbody>${entryRows(accountId,entries)}</tbody></table></div>`;
const fields=values=>`<dl class="account-detail-fields">${values.filter(([,v])=>v!==null&&v!==undefined&&v!=='').map(([label,v])=>`<dt>${esc(label)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
const accountFields=a=>fields([['Account holder / name',a.display_name],['User',a.user_id],['Account type',name(a.account_type)],['Account purpose',purpose(a)],['ABIQ IBAN',abiq(accountIban(a))],['BIC',a.abiq_bic],['Currency / asset',a.currency_code],['Blockchain',a.network],['Status',a.status],['Address',a.postal_address?Object.values(a.postal_address).filter(Boolean).join(', '):null],['Available',number(a.available_balance)],['Reserved',number(a.locked_balance)]]);
export function createAccountStatements({api,assignNumber,canAssign=()=>false,refresh}){
 const dialog=document.createElement('dialog');dialog.className='account-statement-dialog';document.body.append(dialog);
 let generation=0;
 const close=()=>{generation++;dialog.close();dialog.replaceChildren();dialog.removeAttribute('style');};
 dialog.oncancel=e=>{e.preventDefault();close();};
 function heading(title,subtitle){return `<div class="dialog-heading account-window-handle"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div><button class="close" type="button" aria-label="Close account statement">×</button></div>`;}
 function show(){dialog.querySelector('.close').onclick=close;if(!dialog.open)showBankDialog(dialog);draggable(dialog);}
 function bindMovements(container){container.querySelectorAll('[data-movement]').forEach(row=>{
  const open=()=>movement(row.dataset.account,row.dataset.movement).catch(e=>showError(container,e));row.onclick=()=>void open();row.onkeydown=e=>{if(e.target===row&&e.key==='Enter'){e.preventDefault();void open();}};
 });}
 function showError(container,error){if(!container.isConnected)return;const el=container.querySelector('.form-error')||document.querySelector('#account-page-error');if(el)el.textContent=error.message;}
 function older(container,id,next,valid){
  const button=container.querySelector('[data-older]');button.hidden=!next;
  button.onclick=async()=>{if(!next||button.disabled)return;button.disabled=true;
   try{const page=await api('accounts/'+id+'?before='+encodeURIComponent(next));if(!valid())return;container.querySelector('.account-movements tbody').insertAdjacentHTML('beforeend',entryRows(id,page.entries));next=page.nextCursor;button.hidden=!next;bindMovements(container);}
   catch(e){if(valid())showError(container,e);}finally{button.disabled=false;}
  };
 }
 async function open(id,isBackoffice=false){
  const serial=++generation,r=await api(isBackoffice?'backoffice-accounts/'+id+'/statement':'accounts/'+id);if(serial!==generation)return;const a=r.account;
  dialog.innerHTML=heading(backoffice(a)?name(a.account_type)+' statement':'Account details',a.display_name+' · '+a.currency_code)+`<div class="account-statement-content">${accountFields(a)}<div class="metrics"><div class="metric"><p>Total credit</p><strong>${esc(number(r.totals.incoming))}</strong></div><div class="metric"><p>Total debit</p><strong>${esc(number(r.totals.outgoing))}</strong></div><div class="metric"><p>Balance</p><strong>${esc(number(a.available_balance))} ${esc(a.currency_code)}</strong></div></div><form class="account-correction" data-correction><div class="account-correction-row"><label>Book correction<input name="amount" inputmode="decimal" placeholder="Amount" required></label><label>Entry<select name="direction"><option value="CREDIT">Credit</option><option value="DEBIT">Debit</option></select></label><label>Reference<input name="reference" maxlength="140" placeholder="Reason"></label><button type="submit" class="primary">Book</button></div><p class="correction-error" role="alert"></p></form>${movementTable(id,r.entries)}${r.entries.length?'':'<p>No movements recorded for this account.</p>'}<button type="button" data-older>Load older entries</button><p class="form-error" role="alert"></p></div>`;
  if(assignNumber && canAssign() && a.abiq_iban && !a.network){
   const button=document.createElement('button');button.type='button';button.textContent='Assign ABIQ number';
   const info=dialog.querySelector('.account-detail-fields');info.after(button);
   for(const identifier of r.additionalNumbers||[]){const term=document.createElement('dt'),value=document.createElement('dd');
    term.textContent='Additional ABIQ IBAN';value.textContent=identifier.slice(0,14)+' '+identifier.slice(14);info.append(term,value);}
   button.onclick=()=>{close();assignNumber(a,()=>open(id,isBackoffice));};
  }
  older(dialog,id,r.nextCursor,()=>serial===generation);bindMovements(dialog);
  const correction=dialog.querySelector('[data-correction]');
  if(correction)correction.addEventListener('submit',async e=>{
   e.preventDefault();const err=correction.querySelector('.correction-error');err.textContent='';
   const button=correction.querySelector('button');button.disabled=true;
   let v=correction.amount.value.trim().replace(/\s/g,'');if(v.includes(','))v=v.replace(/\./g,'').replace(',','.');
   try{await api('accounts/correction',{accountId:id,amount:v,direction:correction.direction.value,reference:correction.reference.value.trim()},crypto.randomUUID());if(serial===generation)await open(id,isBackoffice);refresh&&refresh();}
   catch(error){if(serial===generation){err.textContent=error.message;button.disabled=false;}}
  });
  show();
 }
 async function movement(id,entryId){
  const serial=++generation,r=await api('accounts/'+id+'/movements/'+entryId);if(serial!==generation)return;const e=r.entry,a=r.account;
  dialog.innerHTML=heading('Movement details',e.reference_id||'Account movement')+`<div class="account-statement-content">${fields([['Date and time',date(e.created_at)],['Reference',e.reference_id],['Operation',e.event_type],['Credit',e.direction==='CREDIT'?number(e.amount)+' '+a.currency_code:'—'],['Debit',e.direction==='DEBIT'?number(e.amount)+' '+a.currency_code:'—'],['Balance after movement',number(e.running_balance)+' '+a.currency_code],['Movement ID',e.entry_id],['Journal reference',e.journal_id],['Reverses journal',e.reverses_journal_id]])}${accountFields(a)}<button type="button" data-back-account>Back to account</button><p class="form-error" role="alert"></p></div>`;
  dialog.querySelector('[data-back-account]').onclick=()=>open(id,backoffice(a)).catch(e=>showError(dialog,e));show();
 }
 function bind(container){container.querySelectorAll('[data-account-row]').forEach(row=>{
  const id=row.dataset.accountRow,isBackoffice=row.dataset.backoffice==='true';
  const view=()=>open(id,isBackoffice).catch(e=>showError(container,e));
  row.onclick=e=>{if(!e.target.closest('[data-movements-toggle]'))void view();};row.onkeydown=e=>{if(e.target===row&&e.key==='Enter'){e.preventDefault();void view();}};
  const toggle=row.querySelector('[data-movements-toggle]'),detail=row.nextElementSibling;
  toggle.onclick=async()=>{
   detail.hidden=!detail.hidden;toggle.setAttribute('aria-expanded',String(!detail.hidden));if(detail.hidden||detail.dataset.loaded)return;
   const box=detail.firstElementChild;box.innerHTML='<p>Loading movements…</p>';
   try{const r=await api('accounts/'+id);if(!detail.isConnected)return;box.innerHTML=movementTable(id,r.entries)+(r.entries.length?'':'<p>No movements recorded for this account.</p>')+'<button type="button" data-older>Load older entries</button><p class="form-error" role="alert"></p>';detail.dataset.loaded='true';older(box,id,r.nextCursor,()=>detail.isConnected);bindMovements(box);}
   catch(e){if(detail.isConnected)box.innerHTML=`<p class="form-error" role="alert">${esc(e.message)}</p>`;}
  };
 });}
 return {open,close,bind};
}
