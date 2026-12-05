import {showBankDialog} from './bank-dialog.mjs';
import {european,plainNumber,MONEY_FIELD} from './european-number.mjs';
import {draggable} from './accounts.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// The bank owner: "the frontend users registration are an extra tile containing all the users in a scroller as there will be
// thousands of users registered and each user must be connected to the Contact incubator and its Bio verification and the accounts
// what the user has and status (private, business, etc.) and the cards a user has issued and the shop data a user has (if any) and a
// restriction button (blocked- or for sending money in-out or review) or accepted without documents and special trucking tools for
// unbanked people with account limits selectable". The users are the bank's mapped copy of the old Quantum Banking at avis.land
// (src/frontend-users.mjs): fifty at a time while scrolling, found by any word of theirs; the copy is refreshed from avis.land.
export const RESTRICTIONS=[['OPEN','Open'],['REVIEW','Review'],['BLOCKED_MONEY','Blocked for money in and out'],['BLOCKED_FULL','Fully blocked']];
const STATUS={PRIVATE:'Private',BUSINESS:'Business',VIP:'VIP',GOLD:'Gold',INSTITUTE:'Institute'};
const BIO={operative:'Verified',review:'In review',screening:'Screening',incomplete:'Incomplete',rejected:'Rejected'};
const REFRESH_ERRORS={FRONTEND_USERS_SIGN_IN:'Sign in to the bank through AVIS again to read the users.',FRONTEND_USERS_UNAVAILABLE:'avis.land could not be reached. Try again.',FRONTEND_USERS_UNREADABLE:'avis.land answered in a form the bank cannot read.'};
const day=v=>v?new Date(v).toLocaleDateString():'';
const time=v=>v?new Date(v).toLocaleString():'';
const amount=v=>european(String(v??'0').replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'));
const money=(v,currency)=>{const plain=String(v??'0');const[w,f='']=plain.replace('-','').split('.');return (plain.startsWith('-')?'-':'')+european(w)+','+f.padEnd(2,'0').slice(0,2)+' '+currency;};
const plural=(n,one)=>european(String(n))+' '+one+(n===1?'':'s');
const fact=(label,value)=>`<dt>${esc(label)}</dt><dd>${value||'—'}</dd>`;
export function frontendUsersTile(status){
 const total=status?.total??null;
 return `<section class="treasury-group" data-account-tiles="frontend"><div class="treasury-group-head"><h2>Frontend users</h2><span>Old Quantum Banking</span></div><div class="treasury-tiles"><article class="treasury-tile"><button type="button" class="treasury-tile-open" data-frontend-users aria-label="Open Frontend users"><span class="treasury-tile-kicker">avis.land</span><strong>Frontend users</strong><span class="treasury-tile-value">${total===null?'—':esc(plural(total,'user'))}</span><span class="treasury-tile-meta">${status?.refreshedAt?esc('Refreshed '+time(status.refreshedAt)):'Not read yet'}</span></button></article></div></section>`;
}
// One user of the scroller: its copy from avis.land and the bank's own settings.
export function frontendUserRow(u){
 const c=u.contact,b=u.bio,controls=u.controls;
 const contact=c?[c.organization,[c.city,c.country].filter(Boolean).join(', '),...(c.phones||[]).slice(0,1),...(c.emails||[]).filter(e=>e!==u.email).slice(0,1)].filter(Boolean).map(esc).join(' · '):'';
 const bio=b?[esc(BIO[b.state]||b.state),b.documents?esc(plural(b.documents,'document')):'',b.screening==='hit'?'Sanctions list hit':''].filter(Boolean).join(' · '):'Not started';
 const accounts=u.accounts.map(a=>`<span>${esc(a.number)} · ${esc(a.typeLabel||a.type)} · ${esc(money(a.balance,a.currency))}${a.status!=='active'?' · '+esc(a.status):''}</span>`).join('');
 const cards=u.cards.map(k=>`<span>•••• ${esc(k.last4)} · ${esc(k.kindLabel||k.kind)} · ${esc(k.blocked||k.state)}</span>`).join('');
 const shops=u.shops.map(s=>`<span>${esc(s.name)}${s.number?' · '+esc(s.number):''}${s.buildingName?' · '+esc(s.buildingName):''}${s.plan?.name?' · '+esc(s.plan.name):''}</span>`).join('');
 return `<article class="fu-row" role="listitem" data-fu-user="${esc(u.key)}" data-restriction="${esc(controls.restriction)}">
 <div class="fu-head"><strong>${esc(u.name)}</strong><span class="fu-status">${esc(STATUS[u.status]||'No account')}</span></div>
 <p class="fu-meta">${esc([u.email,u.registeredAt?'Registered '+day(u.registeredAt):''].filter(Boolean).join(' · '))}</p>
 <dl class="fu-facts">${fact('Contact incubator',contact)}${fact('Bio verification',bio)}${fact('Accounts',accounts)}${fact('Cards',cards)}${fact('Shop',shops)}</dl>
 <div class="fu-controls"><label>Restriction<select data-fu-restriction aria-label="${esc('Restriction of '+u.name)}">${RESTRICTIONS.map(([v,t])=>`<option value="${v}" ${v===controls.restriction?'selected':''}>${t}</option>`).join('')}</select></label>
 <label class="fu-check"><input type="checkbox" data-fu-accepted ${controls.acceptedWithoutDocuments?'checked':''} aria-label="${esc('Accepted without documents: '+u.name)}">Accepted without documents</label>
 <button type="button" data-fu-limits aria-expanded="false">Limits · ${esc(controls.limitCurrency)}</button>${b?.documents?`<button type="button" data-fu-documents aria-expanded="false">Documents</button>`:''}</div>
 <form class="fu-limits" data-fu-limits-form hidden></form><div class="fu-documents" data-fu-documents-list hidden></div><p class="form-error" role="alert"></p></article>`;
}
function limitsForm(u,rates){
 const c=u.controls,currencies=['EUR',...rates.map(r=>r.currency_code).filter(v=>v!=='EUR')];
 const field=(name,title,value)=>`<label>${esc(title)}<input name="${name}" aria-label="${esc(title)}" required ${MONEY_FIELD} value="${esc(amount(value))}"></label>`;
 return `<label>Currency<select name="limitCurrency" aria-label="Limit currency">${currencies.map(v=>`<option value="${esc(v)}" ${v===c.limitCurrency?'selected':''}>${esc(v)}</option>`).join('')}</select></label>
 ${field('maxBalance','Maximum balance',c.maxBalance)}${field('maxTransfer','Maximum per transfer',c.maxTransfer)}${field('maxMonth','Maximum per month',c.maxMonth)}<button type="submit" class="primary">Save limits</button>`;
}
const scale=10n**18n,units=v=>{const[w,f='']=String(v).split('.');return BigInt(w)*scale+BigInt((f+'0'.repeat(18)).slice(0,18));};
const plainOf=n=>{const s=String(n/scale)+'.'+String(n%scale).padStart(18,'0');return s.replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');};
// "Each limit starts at 2.000 €, or the countervalue at the bank's published rate": another currency turns the limits into their
// countervalue at the bank's published reference rates (units of the currency per euro).
export function countervalue(value,from,to,rates){
 if(from===to)return value;
 const rate=c=>c==='EUR'?'1':rates.find(r=>r.currency_code===c)?.units_per_eur;
 const a=rate(from),b=rate(to);if(!a||!b||!/^\d+(\.\d+)?$/.test(a)||!/^\d+(\.\d+)?$/.test(b)||units(a)===0n)return value;
 const cents=(units(value)*units(b)/units(a)+scale/200n)/(scale/100n);return plainOf(cents*(scale/100n));
}
export function createFrontendUsers({api}){
 const dialog=document.createElement('dialog');dialog.className='frontend-users-dialog';document.body.append(dialog);
 let generation=0,listSerial=0,query='',next=null,loading=false,rows=new Map(),rates=null,poll=null;
 const close=()=>{generation++;clearTimeout(poll);dialog.close();dialog.replaceChildren();rows=new Map();};
 // The next fifty as the scroller nears its end: on every scroll of the window, and again once fifty more are in, so a scroll made
 // while they were coming, or a screen taller than fifty users, never leaves the list short.
 const more=()=>{if(dialog.open&&next&&!loading&&dialog.scrollTop+dialog.clientHeight>=dialog.scrollHeight-400)void load(false);};
 dialog.addEventListener('scroll',more,{passive:true});
 dialog.oncancel=e=>{e.preventDefault();close();};
 const $=s=>dialog.querySelector(s);
 const error=(message,target=$('.fu-error'))=>{if(target)target.textContent=message||'';};
 async function summary(){
  const serial=generation,status=await api('frontend-users/status');if(serial!==generation)return status;
  $('[data-fu-summary]').textContent=[plural(status.total,'user'),status.refreshedAt?'Refreshed '+time(status.refreshedAt):'Not read yet'].join(' · ');
  $('[data-fu-refresh]').disabled=status.running;$('[data-fu-refresh]').setAttribute('aria-busy',String(status.running));
  if(status.last?.error&&!status.running)error(REFRESH_ERRORS[status.last.error]||status.last.error);
  return status;
 }
 // While avis.land is read: the summary every two seconds, and the scroller anew once it is done.
 function watch(){clearTimeout(poll);const serial=generation;poll=setTimeout(async()=>{try{const s=await summary();if(serial!==generation)return;if(s.running)watch();else void load(true);}catch(e){error(e.message);}},2000);}
 async function refresh(){
  error('');
  try{await api('frontend-users/refresh',{});$('[data-fu-refresh]').disabled=true;watch();}catch(e){error(e.message);}
 }
 async function load(reset){
  if(loading&&!reset)return;
  const life=generation,serial=reset?++listSerial:listSerial,current=()=>life===generation&&serial===listSerial;loading=true;
  if(reset){next=null;rows=new Map();$('[data-fu-list]').replaceChildren();}
  try{
   const page=await api('frontend-users?q='+encodeURIComponent(query)+(next&&!reset?'&after='+encodeURIComponent(next):''));
   if(!current())return;
   next=page.next;
   const list=$('[data-fu-list]');
   for(const u of page.rows){rows.set(u.key,u);list.insertAdjacentHTML('beforeend',frontendUserRow(u));bindRow(list.lastElementChild);}
   $('[data-fu-count]').textContent=plural(page.total,'user');
   $('[data-fu-empty]').hidden=page.total>0;
  }catch(e){if(current())error(e.message);}
  finally{if(current()){loading=false;more();}}
 }
 function bindRow(row){
  const u=()=>rows.get(row.dataset.fuUser),rowError=row.querySelector('.form-error'),form=row.querySelector('[data-fu-limits-form]'),limits=row.querySelector('[data-fu-limits]');
  // The restriction and "Accepted without documents" are kept at once; the limits with their own Save.
  const save=async(changes)=>{
   rowError.textContent='';const user=u(),controls={...user.controls,...changes};
   try{await api('frontend-users/controls',{key:user.key,restriction:controls.restriction,acceptedWithoutDocuments:controls.acceptedWithoutDocuments,limitCurrency:controls.limitCurrency,maxBalance:controls.maxBalance,maxTransfer:controls.maxTransfer,maxMonth:controls.maxMonth});
    user.controls=controls;row.dataset.restriction=controls.restriction;limits.textContent='Limits · '+controls.limitCurrency;return true;}
   catch(e){rowError.textContent=e.message;row.querySelector('[data-fu-restriction]').value=user.controls.restriction;row.querySelector('[data-fu-accepted]').checked=user.controls.acceptedWithoutDocuments;return false;}
  };
  row.querySelector('[data-fu-restriction]').onchange=e=>void save({restriction:e.target.value});
  row.querySelector('[data-fu-accepted]').onchange=e=>void save({acceptedWithoutDocuments:e.target.checked});
  limits.onclick=async()=>{
   const open=form.hidden;form.hidden=!open;limits.setAttribute('aria-expanded',String(open));if(!open)return;
   try{rates??=(await api('views/fxrates')).rows||[];}catch{rates=[];}
   form.innerHTML=limitsForm(u(),rates);
   let currency=form.elements.limitCurrency.value;
   form.elements.limitCurrency.onchange=e=>{for(const name of ['maxBalance','maxTransfer','maxMonth']){const plain=plainNumber(form.elements[name].value);if(plain!==null)form.elements[name].value=amount(countervalue(plain,currency,e.target.value,rates));}currency=e.target.value;};
   form.onsubmit=async e=>{
    e.preventDefault();if(!form.reportValidity())return;
    const values=Object.fromEntries(['maxBalance','maxTransfer','maxMonth'].map(name=>[name,plainNumber(form.elements[name].value)]));
    if(await save({limitCurrency:form.elements.limitCurrency.value,...values})){form.hidden=true;limits.setAttribute('aria-expanded','false');}
   };
  };
  const documents=row.querySelector('[data-fu-documents]'),box=row.querySelector('[data-fu-documents-list]');
  if(documents)documents.onclick=async()=>{
   const open=box.hidden;box.hidden=!open;documents.setAttribute('aria-expanded',String(open));if(!open)return;
   try{
    const detail=await api('frontend-users/user?key='+encodeURIComponent(u().key));
    box.innerHTML=detail.documents.length?detail.documents.map(d=>`<button type="button" data-fu-document="${esc(d.kind)}:${esc(d.position)}">${esc(d.kind==='id'?'Identity document':'Proof of address')} · ${esc(d.file_name)}</button>`).join(''):'<p class="panel-empty">No documents copied yet.</p>';
    box.querySelectorAll('[data-fu-document]').forEach(b=>b.onclick=()=>void view(u().key,...b.dataset.fuDocument.split(':')).catch(e=>{rowError.textContent=e.message;}));
   }catch(e){rowError.textContent=e.message;}
  };
 }
 // A document in the bank's protected storage, shown in its own window; nothing of it is kept in the browser.
 const viewer=document.createElement('dialog');viewer.className='frontend-document-dialog';document.body.append(viewer);
 let shown=null;
 const closeViewer=()=>{viewer.close();viewer.replaceChildren();if(shown){URL.revokeObjectURL(shown);shown=null;}};
 viewer.oncancel=e=>{e.preventDefault();closeViewer();};
 async function view(key,kind,position){
  const response=await fetch('/api/frontend-users/document?key='+encodeURIComponent(key)+'&kind='+encodeURIComponent(kind)+'&position='+encodeURIComponent(position));
  if(!response.ok)throw Error('The document could not be opened.');
  const blob=await response.blob();if(shown)URL.revokeObjectURL(shown);shown=URL.createObjectURL(blob);
  const title=kind==='id'?'Identity document':'Proof of address';
  // Shown as the proof-of-payment viewer shows its PDF (public/checkout-ip.mjs): the bank page lets frames, not images, load from memory.
  viewer.innerHTML=`<div class="dialog-heading"><div><h2>${esc(title)}</h2></div><button class="close" type="button" aria-label="Close ${esc(title)}">×</button></div><iframe title="${esc(title)}" src="${shown}"></iframe>`;
  viewer.querySelector('.close').onclick=closeViewer;if(!viewer.open)showBankDialog(viewer);
 }
 async function open(){
  generation++;rows=new Map();query='';next=null;loading=false;
  dialog.innerHTML=`<div class="dialog-heading account-window-handle"><div><h2>Frontend users</h2><p data-fu-summary></p></div><button class="close" type="button" aria-label="Close Frontend users">×</button></div>
  <div class="frontend-users-content"><div class="fu-tools"><label class="fu-search">Search<input type="search" name="q" aria-label="Search users" autocomplete="off"></label><span data-fu-count></span><button type="button" data-fu-refresh aria-label="Refresh from avis.land">↻</button></div>
  <p class="form-error fu-error" role="alert"></p><div class="fu-list" data-fu-list role="list"></div><p class="panel-empty" data-fu-empty hidden>No users found.</p><div class="fu-more" data-fu-more></div></div>`;
  $('.close').onclick=close;if(!dialog.open)showBankDialog(dialog);draggable(dialog);
  let typing=null;$('input[name=q]').oninput=e=>{clearTimeout(typing);typing=setTimeout(()=>{query=e.target.value.trim();void load(true);},250);};
  $('[data-fu-refresh]').onclick=()=>void refresh();
  try{
   const status=await summary();
   await load(true);
   // Opened with a copy older than ten minutes, or none: refreshed from avis.land at once.
   if(!status.running&&(!status.refreshedAt||Date.now()-Date.parse(status.refreshedAt)>600000))void refresh();else if(status.running)watch();
  }catch(e){error(e.message);}
 }
 return {open,close:()=>{close();closeViewer();}};
}
