import {showBankDialog} from './bank-dialog.mjs';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():'—';
import {european} from './european-number.mjs';
const value=text=>esc(text??'—');
// "Only European form must be accepted in all the banking": amounts and percentages 1.234.567,89.
const figure=text=>text===null||text===undefined||text===''?'—':esc(european(String(text)));
const ipStateDescription=state=>state==='REQUESTED'?'Waiting for bank approval':state==='ACTIVE'?'Approved':'Closed';
export const ipState=row=>row.status==='REQUESTED'&&Date.parse(row.expiresAt)<=Date.now()?'CLOSED':row.status;
export const checkoutIpFingerprint=rows=>JSON.stringify(rows);
export const checkoutIpHandlerUrl=record=>'https://avis.land/admin/bank/quantum/direct-transfer/entry'+(record?.requestId?'?checkoutRequest='+encodeURIComponent(record.requestId):'');
const routeSelectors=['[data-ip-account]','[data-ip-nostro]','[data-ip-intermediary]'];
const controlSelectors=[...routeSelectors,'[data-ip-toggle]','[data-ip-handler]','[data-ip-proof]','[data-ip-completion-report]'];
const intermediaryLabel=record=>{
 const fields=[record.bankName,record.reference,record.bic,record.accountName,record.accountNumber,record.bankAddress,record.aba]
  .map(field=>String(field??'').trim()).filter(field=>field&&!/^(?:n\/?a|tba|tbd|none|not applicable|not available|not provided|not recorded|unknown|[-—–]+)$/i.test(field));
 return [...new Set(fields)].join(' · ')||String(record.intermediaryId);
};

export function checkoutIpAdminControls(){
 return '<section class="panel ip-admin-controls" data-ip-admin-controls aria-label="IP-to-IP administrator controls">'+
  '<div class="ip-admin-management"><div class="ip-admin-control-title"><h2>Manual IP-Handler</h2><div class="ip-admin-switch-state">'+
  '<button type="button" class="pos-liquid-switch ip-liquid-slider" role="switch" aria-label="Manual IP-Handler" aria-checked="false" data-ip-admin-receiver data-state="CLOSED"><span class="pos-liquid-knob" aria-hidden="true"></span></button></div></div>'+
  '<p class="form-error" role="alert" data-ip-admin-receiver-error></p></div></section>';
}

export function createCheckoutIpAdminControls({root=document,windowApi=root.defaultView}={}){
 let panel=null,managedSession=null,focusSelector=null;
 const managementOrigin=new URL(checkoutIpHandlerUrl(null)).origin;
 const error=(kind,message)=>{const slot=panel?.querySelector('[data-ip-admin-'+kind+'-error]');if(slot)slot.textContent=message;};
 const paint=(selector,state)=>{
  const button=panel?.querySelector('[data-ip-admin-'+selector+']');if(!button)return;
  button.dataset.state=state;button.setAttribute('aria-checked',String(state==='ACTIVE'));
  button.setAttribute('aria-description','Manual IP-Handler'+(state==='ACTIVE'?' open':' closed'));
 };
 function tabIsOpen(session=managedSession){try{return !!session&&!session.tab.closed;}catch{return false;}}
 function disposeSession(session){
  session.disposed=true;windowApi.clearInterval(session.timer);
  session.port?.close();for(const port of session.pendingPorts)port.close();session.pendingPorts.clear();
 }
 function finishSession(session){
  disposeSession(session);if(managedSession===session){managedSession=null;error(session.kind,'');syncManagement();}
 }
 function syncManagement(){
  if(managedSession&&!tabIsOpen())finishSession(managedSession);
  if(panel?.isConnected){
   const button=panel.querySelector('[data-ip-admin-receiver]');
   paint('receiver',managedSession?'ACTIVE':'CLOSED');
   button.disabled=Boolean(managedSession?.closing);
   button.setAttribute('aria-busy',String(button.disabled));
  }
 }
 function sendClose(session){
  if(session.port)try{session.port.postMessage({type:'avis-ip-management-close',token:session.token});}catch{}
 }
 function connectSession(session,{reconnect=false}={}){
  if(session.disposed||(session.port&&!reconnect)||session.attempts>=session.attemptLimit)return;
  const Channel=windowApi.MessageChannel||root.defaultView.MessageChannel;if(typeof Channel!=='function')return;
  const {port1,port2}=new Channel();session.attempts++;session.pendingPorts.add(port1);
  port1.onmessage=({data})=>{
   if(session.disposed||data?.token!==session.token)return;
   if(data.type==='avis-ip-management-disconnect'&&session.port===port1){
    session.port=null;port1.close();session.attempts=0;session.attemptLimit=20;return;
   }
   if(!session.pendingPorts.has(port1)||data.type!=='avis-ip-management-ready')return;
   session.port?.close();
   session.port=port1;session.pendingPorts.delete(port1);
   for(const pending of session.pendingPorts)pending.close();session.pendingPorts.clear();
   if(session.closing)sendClose(session);
  };
  port1.start();
  try{session.tab.postMessage({type:'avis-ip-management-init',token:session.token},managementOrigin,[port2]);}
  catch{session.pendingPorts.delete(port1);port1.close();port2.close();}
 }
 function pollSession(session){
  if(session.disposed)return;
  if(!tabIsOpen(session)){finishSession(session);return;}
  if(session.closing&&Date.now()>=session.closeDeadline){
   session.closing=false;
   if(managedSession===session)error(session.kind,'Could not close the manual IP-Handler. Close its browser tab.');
   else{disposeSession(session);return;}
  }else if(session.closing&&session.port){
   sendClose(session);
   // Navigation can discard pagehide messages. Renew a silent channel while
   // keeping the real tab open state until the browser confirms its closure.
   if(Date.now()>=session.reconnectAt)connectSession(session,{reconnect:true});
  }
  else connectSession(session);
  syncManagement();
 }
 function requestClose(session){
  if(!session||session.disposed)return;
  session.closing=true;session.closeDeadline=Date.now()+5000;session.reconnectAt=Date.now()+1000;session.attemptLimit=Math.max(session.attemptLimit,session.attempts+10);
  // Native close remains safe before navigation. The cross-origin handler closes
  // itself over its authenticated channel because its opener has been removed.
  try{if(session.tab.location.origin===root.defaultView.location.origin||session.tab.location.href==='about:blank')session.tab.close();}catch{}
  if(!tabIsOpen(session)){finishSession(session);return;}
  if(session.port)sendClose(session);else connectSession(session);
  if(!tabIsOpen(session))finishSession(session);
  syncManagement();
 }
 function toggleManagement(){
  const kind='receiver';
  error(kind,'');
  if(tabIsOpen()){
   if(!managedSession.closing)requestClose(managedSession);
   return;
  }
  let child;
  try{
   if(managedSession)finishSession(managedSession);
   const token=root.defaultView.crypto.randomUUID(),name='avis-ip-management-'+token;
   child=windowApi.open('about:blank',name);
   if(!child)throw Error('Allow this page to open the IP-IP management tab.');
   child.opener=null;if(child.opener!==null)throw Error('Could not open the IP-IP management tab securely.');
   const url=new URL(checkoutIpHandlerUrl(null));
   url.hash=new URLSearchParams({managementToken:token}).toString();child.location.replace(url.href);
   if(child.closed)throw Error('The IP-IP management tab closed before opening.');
   const session={kind,tab:child,token,port:null,pendingPorts:new Set(),attempts:0,attemptLimit:20,closing:false,disposed:false,timer:null};
   managedSession=session;session.timer=windowApi.setInterval(()=>pollSession(session),500);syncManagement();
  }catch(reason){try{child?.close();}catch{}if(managedSession)disposeSession(managedSession);managedSession=null;syncManagement();error(kind,reason.message||'Could not open the IP-IP management tab. Try again.');}
 }
 function bind(container=root){
  const next=container.matches?.('[data-ip-admin-controls]')?container:container.querySelector('[data-ip-admin-controls]');if(!next)return;
  const mounted=next!==panel;panel=next;
  panel.querySelector('[data-ip-admin-receiver]').onclick=toggleManagement;
  if(mounted){
   panel.addEventListener('focusin',event=>{focusSelector=event.target.matches('[data-ip-admin-receiver]')?'[data-ip-admin-receiver]':null;});
   panel.addEventListener('focusout',event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))focusSelector=null;});
  }
  syncManagement();
  if(focusSelector&&(!root.activeElement||root.activeElement===root.body))panel.querySelector(focusSelector)?.focus({preventScroll:true});
 }
 function close(){
  focusSelector=null;
  const previous=managedSession;managedSession=null;requestClose(previous);
  syncManagement();error('receiver','');
 }
 return {bind,close};
}

export function expireCheckoutIpControls(root=document,now=Date.now()){
 const panel=root.querySelector('[data-checkout-ip-register]');if(!panel)return;
 for(const button of panel.querySelectorAll('[data-ip-deadline]')){
  if(Number(button.dataset.ipDeadline)>now)continue;
  const row=button.closest('[data-checkout-ip]');row.dataset.ipState='CLOSED';
  button.dataset.state='CLOSED';button.setAttribute('aria-checked','false');button.removeAttribute('aria-disabled');
  button.setAttribute('aria-label','IP-to-IP CLOSED '+row.dataset.checkoutIp);button.removeAttribute('data-ip-deadline');
  button.setAttribute('aria-description',ipStateDescription('CLOSED'));
 }
 panel.querySelector('[data-ip-pending]').textContent=panel.querySelectorAll('[data-ip-state="REQUESTED"]').length+' awaiting activation';
}

export function checkoutIpRegister(rows=[],accounts=[],nostros=[]){
 const waiting=rows.filter(r=>ipState(r)==='REQUESTED').length;
 return '<section class="panel" data-checkout-ip-register>'+
 '<div class="panel-header ip-register-heading"><h2>Checkout IP-to-IP requests · Payment Server</h2><div class="ip-register-actions"><span data-ip-pending>'+waiting+' awaiting activation</span>'+
 '</div></div>'+
 '<div class="table-wrap" tabindex="0" role="region" aria-label="IP-to-IP payment processing register"><table class="checkout-ip-table"><thead><tr>'+
 ['Checkout / Request','Sender / Bank','Sender Account','Payment','Currency','NOSTRO','Amount Cleared','Beneficiary name','Beneficiary Account','Franchise Payment','Operation Completed','Proof of Payment'].map(label=>'<th scope="col">'+label+'</th>').join('')+
 '</tr></thead><tbody>'+rows.map(r=>{
  const state=ipState(r),id=esc(r.requestId),processing=r.processing||{},eligible=accounts.filter(a=>a.currency_code===r.currency);
  const banks=nostros.filter(n=>n.currency_code===r.currency);
  const deadline=Number.isFinite(Date.parse(r.expiresAt))?Date.parse(r.expiresAt):0;
  const recipientOptions=eligible.map(a=>'<option value="'+esc(a.account_id)+'" '+(a.account_id===r.receivingAccountId?'selected':'')+'>'+
   esc(a.owner_type?.startsWith('COMMON')?'Common':'Suspense')+' · '+esc(a.abiq_iban)+' · '+esc(a.currency_code)+'</option>').join('');
  const bankOptions=banks.map(n=>'<option value="'+esc(n.cash_account_id)+'" '+(n.is_active?'':'disabled ')+(n.cash_account_id===r.nostroCashAccountId?'selected':'')+'>'+
   esc(n.currency_code)+' · '+esc(n.institution_name)+' · '+esc(n.iban_or_account_no)+'</option>').join('');
  const selectedBank=banks.find(b=>b.cash_account_id===r.nostroCashAccountId);
  const intermediateRows=Array.isArray(selectedBank?.intermediaries)?selectedBank.intermediaries:[];
  const intermediateOptions=intermediateRows.map(i=>'<option value="'+esc(i.intermediaryId)+'" '+(i.intermediaryId===r.intermediaryId?'selected':'')+'>'+esc(intermediaryLabel(i))+'</option>').join('');
  return '<tr data-checkout-ip="'+id+'" data-ip-state="'+esc(state)+'">'+
   '<td class="ip-request-cell"><strong>'+esc(r.checkoutReference)+'</strong><small>'+esc(r.title)+'</small><small>Request '+id+
   '</small><div class="ip-request-controls"><button type="button" role="switch" aria-checked="'+(state==='ACTIVE')+'" aria-label="IP-to-IP '+esc(state)+' '+id+
   '" aria-description="'+ipStateDescription(state)+'" class="pos-liquid-switch ip-liquid-slider" data-ip-toggle data-state="'+esc(state)+'" '+(state==='REQUESTED'?'data-ip-deadline="'+deadline+'"':'')+'>'+
   '<span class="pos-liquid-knob" aria-hidden="true"></span></button></div>'+
   '<button type="button" data-ip-handler>Open handler</button><small>Requested '+esc(date(r.requestedAt))+'</small><small>Approval deadline '+esc(date(r.expiresAt))+'</small>'+
   '<small>Approved '+esc(date(r.approvedAt))+'</small><small class="form-error" data-ip-error role="alert"></small></td>'+
   '<td>'+value(processing.bankName||r.senderBankName)+'<small>IP '+esc(r.senderIp)+'</small><small>'+esc(r.authorizedPerson)+'</small></td>'+
   '<td class="account-number">'+value(r.senderAccount)+'<small>'+esc(r.senderAccountName)+'</small></td>'+
   '<td data-ip-payment>'+figure(processing.bankServerSentAmount)+'<small>Amount Server Sent</small><small>Requested '+figure(r.amount)+'</small><small>'+esc(r.source)+'</small></td>'+
   '<td>'+esc(r.currency)+'</td>'+
   '<td><label class="ip-row-label">NOSTRO bank<select data-ip-nostro data-saved-bank="'+esc(r.nostroCashAccountId||'')+'" '+(processing.operationCompleted||processing.handlerStatus==='SETTLED'?'disabled':'')+'>'+
   '<option value="">No NOSTRO specified</option>'+bankOptions+'</select></label>'+
   '<label class="ip-row-label">Incoming intermediary<select data-ip-intermediary '+(state==='ACTIVE'?'disabled':'')+'>'+
   '<option value="">No intermediary</option>'+intermediateOptions+'</select></label><small data-ip-nostro-iban>IBAN '+value(selectedBank?.iban_or_account_no||(processing.operationCompleted?processing.nostroIban:null))+'</small></td>'+
   '<td>'+figure(processing.amountCleared)+'<small>IBAN '+value(processing.receivingAbiqIban||eligible.find(a=>a.account_id===r.receivingAccountId)?.abiq_iban)+'</small>'+
   '<label class="ip-row-label">ABIQ Common / Suspense<select data-ip-account '+(state==='ACTIVE'?'disabled':'')+'>'+
   '<option value="">Select receiving account</option>'+recipientOptions+'</select></label></td>'+
   '<td>'+value(processing.beneficiaryName)+'</td><td class="account-number">'+value(processing.beneficiaryAccount)+'</td>'+
   '<td>'+figure(processing.franchiseAllocatedPercent)+(processing.franchiseAllocatedPercent!=null?' %':'')+'<small>Allocated amount %</small></td>'+
   '<td class="ip-operation-cell">'+(processing.operationCompleted?'Completed':'—')+(processing.manualReport100Digits?
   '<label class="ip-row-label">Manual report · 100 digits<textarea data-ip-completion-report readonly rows="4">'+esc(processing.manualReport100Digits)+'</textarea></label>':'')+
   (processing.transactionReference?'<small>Reference '+esc(processing.transactionReference)+'</small>':'')+'</td>'+
   '<td>'+(processing.proof?.available?'<button type="button" data-ip-proof>View proof PDF</button><small>'+esc(processing.proof.fileName)+'</small>':'—')+'</td></tr>';
 }).join('')+'</tbody></table></div>'+
 (!rows.length?'<p class="panel-empty">Checkout IP-to-IP registrations will appear here when customers request activation.</p>':'')+'</section>';
}

// Refresh handler reports without losing a pending routing selection or keyboard focus.
export function replaceCheckoutIpRegister(panel,rows,accounts=[],nostros=[]){
 const selectors=routeSelectors,doc=panel.ownerDocument;
 const selections=new Map([...panel.querySelectorAll('[data-checkout-ip]:not([data-ip-state="ACTIVE"])')].map(row=>[
  row.dataset.checkoutIp,[...selectors.map(selector=>row.querySelector(selector)?.value),row.querySelector('[data-ip-nostro]')?.dataset.savedBank]]));
 const focused=doc.activeElement,focusRequest=focused?.closest('[data-checkout-ip]')?.dataset.checkoutIp;
 const focusSelector=controlSelectors.find(selector=>focused?.matches(selector));
 const scroll=panel.querySelector('.table-wrap').scrollLeft;
 const displayRows=rows.map(row=>{
  const selection=selections.get(row.requestId);if(!selection||ipState(row)==='ACTIVE')return row;
  if((row.nostroCashAccountId||'')!==selection[3])return {...row,receivingAccountId:selection[0]};
  return {...row,receivingAccountId:selection[0],nostroCashAccountId:selection[1],intermediaryId:selection[2]};
 });
 const holder=doc.createElement('div');holder.innerHTML=checkoutIpRegister(displayRows,accounts,nostros);
 const replacement=holder.firstElementChild;panel.replaceWith(replacement);
 replacement.querySelector('.table-wrap').scrollLeft=scroll;
 if(focusSelector){const row=[...replacement.querySelectorAll('[data-checkout-ip]')].find(row=>row.dataset.checkoutIp===focusRequest),field=row?.querySelector(focusSelector);if(field&&!field.disabled)field.focus({preventScroll:true});}
 return replacement;
}

export function bindCheckoutIp({root=document,requests=[],nostros=[],activate,selectNostro,onChange,openHandler,openProof}){
 const panel=root.querySelector('[data-checkout-ip-register]');if(!panel)return;
 for(const row of panel.querySelectorAll('[data-checkout-ip]')){
  const record=requests.find(r=>r.requestId===row.dataset.checkoutIp),bank=row.querySelector('[data-ip-nostro]');
  if(!record)continue;
  const intermediary=row.querySelector('[data-ip-intermediary]'),Option=row.ownerDocument.defaultView.Option;
  const changeOptions=()=>{
   const n=nostros.find(x=>x.cash_account_id===bank.value);
   row.querySelector('[data-ip-nostro-iban]').textContent='IBAN '+(n?.iban_or_account_no||'—');
   intermediary.replaceChildren(new Option('No intermediary',''),...(n?.intermediaries||[]).map(i=>new Option(intermediaryLabel(i),i.intermediaryId)));
  };
  bank.onchange=async()=>{
   const previous=record.nostroCashAccountId||null,selected=bank.value||null,previousIntermediary=intermediary.value;
   changeOptions();
   if(!selectNostro||selected===previous)return;
   const error=row.querySelector('[data-ip-error]'),toggle=row.querySelector('[data-ip-toggle]'),open=row.querySelector('[data-ip-handler]');
   error.textContent='';bank.disabled=toggle.disabled=open.disabled=true;
   try{
    const saved=await selectNostro({requestId:record.requestId,nostroCashAccountId:selected,expectedNostroCashAccountId:previous});
    record.nostroCashAccountId=saved.nostroCashAccountId;record.intermediaryId=saved.intermediaryId;
    bank.dataset.savedBank=saved.nostroCashAccountId||'';
   }catch(e){
    bank.value=previous||'';changeOptions();intermediary.value=previousIntermediary;error.textContent=e.message;
   }finally{bank.disabled=toggle.disabled=open.disabled=false;}
  };
  row.querySelector('[data-ip-toggle]').onclick=async e=>{
   const button=e.currentTarget,state=ipState(record),active=state!=='ACTIVE';
   if(button.disabled)return;
   if(state==='CLOSED'&&(record.processing?.operationCompleted||record.processing?.handlerStatus==='SETTLED')){
    openHandler(record);return;
   }
   const receiving=row.querySelector('[data-ip-account]'),error=row.querySelector('[data-ip-error]');
   error.textContent='';
   if(active&&!receiving.value){error.textContent='Select a receiving Common or Suspense account.';receiving.focus();return;}
   button.disabled=true;
   try{
    const result=await activate({requestId:record.requestId,active,...(state==='CLOSED'?{retryClosedAt:record.closedAt||record.expiresAt}:{}),receivingAccountId:receiving.value,
     nostroCashAccountId:bank.value||null,...(selectNostro?{expectedNostroCashAccountId:record.nostroCashAccountId||null}:{}),intermediaryId:intermediary.value||null});
    onChange(result);
   }catch(e){error.textContent=e.message;}
   finally{button.disabled=false;}
  };
  row.querySelector('[data-ip-handler]').onclick=()=>openHandler(record);
  const proof=row.querySelector('[data-ip-proof]');if(proof)proof.onclick=()=>openProof?.(record);
 }
}

// One original PDF at a time; closing or changing workspace destroys its bytes and preview.
export function createCheckoutIpProof({root=document,fetcher=(...args)=>fetch(...args),urlApi=URL,onUnauthorized=()=>{}}={}){
 let documentTask=null,dialog=null,objectUrl=null,controller=null,generation=0,returnFocus=null,returnRequest=null,returnSelector=null;
 const close=()=>{
  generation++;if(documentTask){void documentTask.destroy().catch(()=>{});documentTask=null;}controller?.abort();controller=null;
  if(dialog){dialog.close();dialog.remove();dialog=null;}
  if(objectUrl){urlApi.revokeObjectURL(objectUrl);objectUrl=null;}
  const replacement=returnRequest&&returnSelector?[...root.querySelectorAll('[data-checkout-ip]')].find(row=>row.dataset.checkoutIp===returnRequest)?.querySelector(returnSelector):null;
  const target=returnFocus?.isConnected?returnFocus:replacement;target?.focus({preventScroll:true});
  returnFocus=null;returnRequest=null;returnSelector=null;
 };
 async function open(record,draftNumber=''){
  close();if(!draftNumber&&!record?.processing?.proof?.available)return;
  const serial=++generation;returnFocus=root.activeElement;returnRequest=returnFocus?.closest('[data-checkout-ip]')?.dataset.checkoutIp;
  returnSelector=controlSelectors.find(selector=>returnFocus?.matches(selector));controller=new AbortController();
  const own=root.createElement('dialog');dialog=own;own.className='ip-proof-dialog';own.setAttribute('aria-labelledby','ip-proof-title');own.dataset.ipProofDialog='';
  if(draftNumber)own.classList.add('ip-draft-reader');
  own.innerHTML=draftNumber?'<div class="dialog-heading ip-proof-handle"><h2 id="ip-proof-title">'+esc(draftNumber)+'</h2><button type="button" class="close" aria-label="Close draft PDF">×</button></div><p data-ip-proof-loading>Opening PDF…</p><p class="form-error" data-ip-proof-error role="alert"></p><div class="ip-draft-pages"></div>':'<div class="dialog-heading ip-proof-handle"><div><h2 id="ip-proof-title">Proof of Payment</h2><p>'+esc(record.checkoutReference)+' · '+esc(record.processing.transactionReference)+'</p></div>'+
   '<button type="button" class="close" aria-label="Close proof of payment">×</button></div><div class="ip-proof-toolbar">'+
   '<button type="button" data-ip-print disabled>Print</button><a data-ip-download hidden>Download PDF</a></div>'+
   '<p data-ip-proof-loading>Loading payment proof…</p><p class="form-error" data-ip-proof-error role="alert"></p><iframe title="Original proof of payment PDF" hidden></iframe>';
  root.body.append(own);own.oncancel=e=>{e.preventDefault();close();};own.querySelector('.close').onclick=close;showBankDialog(own);
  const handle=own.querySelector('.ip-proof-handle'),win=root.defaultView;
  handle.onpointerdown=e=>{
   if(e.button!==0||e.target.closest('button'))return;
   const box=own.getBoundingClientRect(),x=e.clientX,y=e.clientY;handle.setPointerCapture(e.pointerId);
   handle.onpointermove=m=>{if(!handle.hasPointerCapture(m.pointerId))return;own.style.margin='0';own.style.left=Math.max(0,Math.min(win.innerWidth-box.width,box.left+m.clientX-x))+'px';own.style.top=Math.max(0,Math.min(win.innerHeight-box.height,box.top+m.clientY-y))+'px';};
   const release=m=>{if(handle.hasPointerCapture(m.pointerId))handle.releasePointerCapture(m.pointerId);handle.onpointermove=null;};
   handle.onpointerup=release;handle.onpointercancel=release;
  };
  const frame=own.querySelector('iframe'),print=own.querySelector('[data-ip-print]'),error=own.querySelector('[data-ip-proof-error]');
  if(print)print.onclick=()=>{try{frame.contentWindow.focus();frame.contentWindow.print();}catch{error.textContent='Download the PDF to print it with your PDF reader.';}};
  try{
   const response=await fetcher(draftNumber?'/api/ip-handler-drafts/'+encodeURIComponent(record.requestId)+'/copy.pdf':'/api/checkout-ip/'+encodeURIComponent(record.requestId)+'/proof.pdf',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
   if(serial!==generation)return;
   if(response.status===401){onUnauthorized();throw Error('Sign in to view this payment proof.');}
   if(!response.ok){let detail;try{detail=await response.json();}catch{}throw Error(detail?.message||'Could not load this payment proof. Try opening it again.');}
   if(response.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf')throw Error('The payment proof response is not a PDF.');
   const blob=await response.blob();if(serial!==generation)return;
   if(draftNumber){
    const [pdfjs,bytes]=await Promise.all([import('/pdf.min.mjs'),blob.arrayBuffer()]);
    if(serial!==generation)return;
    pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.min.mjs';
    documentTask=pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false});
    const pdf=await documentTask.promise,pages=own.querySelector('.ip-draft-pages');
    for(let i=1;i<=pdf.numPages;i++){
     if(serial!==generation)return;
     const page=await pdf.getPage(i);if(serial!==generation)return;
     const viewport=page.getViewport({scale:1.5}),canvas=root.createElement('canvas');
     canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);canvas.setAttribute('aria-label','Page '+i);
     pages.append(canvas);await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
     own.querySelector('[data-ip-proof-loading]').hidden=true;
    }
    return;
   }
   objectUrl=urlApi.createObjectURL(blob);
   const download=own.querySelector('[data-ip-download]');download.href=objectUrl;download.download=record.processing.proof.fileName||'payment-proof.pdf';download.hidden=false;
   frame.onload=()=>{if(serial===generation)print.disabled=false;};frame.src=objectUrl;frame.hidden=false;
   own.querySelector('[data-ip-proof-loading]').hidden=true;
  }catch(e){if(serial===generation&&e.name!=='AbortError'){own.querySelector('[data-ip-proof-loading]').hidden=true;error.textContent=e.message;}}
 }
 return {open,close,openDraft:(id,number)=>open({requestId:id},number)};
}
