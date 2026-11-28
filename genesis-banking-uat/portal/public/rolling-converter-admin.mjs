// Mount the canonical AVIS converter in the bank administration row.
// The isolated frame never receives the bank session, CSRF token or service key.
const SITE='https://avis.land';
const BANK='https://bank.avispay.online';
const RECORD='AVRT-\\d{8}-[0-9A-F]{6}';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isRollingConverterHost(doc){return doc?.defaultView?.location.origin===BANK;}
export function allowedConverterMessage(path,body){
 if(typeof path!=='string')return false;
 if(body===undefined)return path==='/assets'||/^\/wallet\/portfolio:[0-9a-f]{64}$/.test(path)||new RegExp('^/records/'+RECORD+'/nautilus\\.json$').test(path);
 if(!body||typeof body!=='object'||Array.isArray(body))return false;
 const keys=path==='/records'?['asset','revision']:new RegExp('^/records/'+RECORD+'/loop$').test(path)?['legs','channels','legValue']:null;
 return !!keys&&Object.keys(body).every(k=>keys.includes(k)&&['string','number'].includes(typeof body[k])&&String(body[k]).length<=256)&&
 (path!=='/records'||typeof body.asset==='string'&&/^portfolio:[0-9a-f]{64}$/.test(body.asset)&&typeof body.revision==='string'&&/^[0-9a-f]{64}$/.test(body.revision));
}
export function mountRollingConverterAdmin({host,api,isCurrent,onWalletAction}){
 if(!host||!isRollingConverterHost(host.ownerDocument)||!isCurrent())return {close(){}};
 const doc=host.ownerDocument,win=doc.defaultView,frame=doc.createElement('iframe');
 frame.title='Rolling-token converter';
 frame.className='crypto-rolling-frame';frame.height='850';
 frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-downloads');
 frame.setAttribute('referrerpolicy','origin');
 let closed=false,bookingDialog=null,selectedAsset=null;
 function openBooking(id){
  if(bookingDialog?.open)return;
  const dialog=doc.createElement('dialog');
  bookingDialog=dialog;dialog.className='abiq-generator';dialog.setAttribute('aria-label','Solana wallet booking');
  dialog.innerHTML='<header><h2>Solana wallet booking</h2><button type="button" data-close aria-label="Close">×</button></header><p data-terms></p><div data-receiver hidden>Solana receiving wallet<br><code></code></div><p role="status"></p><button type="button" data-action disabled>Loading…</button>';
  const status=dialog.querySelector('[role=status]'),action=dialog.querySelector('[data-action]'),receiver=dialog.querySelector('[data-receiver]');
  const path='crypto/rolling-converter/solana/'+id;
  let preview,timer;
  function active(){return current()&&dialog.open;}
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>{clearTimeout(timer);dialog.remove();if(bookingDialog===dialog)bookingDialog=null;};
  doc.body.append(dialog);dialog.showModal();
  async function update(body){
   if(!active())return;
   clearTimeout(timer);action.disabled=true;
   try{
    const result=await api(path,body);if(!active())return;
    preview=result;
    receiver.hidden=result.status!=='PREPARED';
    dialog.querySelector('[data-terms]').textContent=result.status==='PREPARED'
     ?id+' · '+result.name+' · '+result.volume+' token on Solana mainnet · Treasury collateral: '+result.sourceQuantity+' '+result.sourceName:id;
    if(result.status==='PREPARED'){
     receiver.querySelector('code').textContent=result.wallets[0]?.address||'—';
     status.textContent=result.wallets.length?'The selected wallet pays the network fee and account rent in SOL.':'No signing wallet is registered for this holding on Solana.';
     action.textContent='Sign and issue to wallet';action.disabled=!result.wallets.length;
    }else if(result.status==='BOOKED'){
     status.textContent='Booked to '+result.wallet+' · Mint '+result.mint+' · Signature '+result.signature+' · Journal '+result.journalId;
     action.textContent='Refresh receipt';action.disabled=false;
     frame.contentWindow.postMessage({type:'avis-rolling-wallet-booked'},SITE);
    }else if(result.status==='SIGNED'){
     status.textContent='Awaiting finalization · '+result.signature;action.textContent='Check transaction';action.disabled=false;
     timer=win.setTimeout(()=>update({action:'refresh'}),5000);
    }else{
     status.textContent='The issuance did not settle. The Treasury reservation was released.';
     action.textContent='Review booking';action.disabled=false;
    }
   }catch(error){if(active()){status.textContent=error.message;preview=null;action.textContent='Refresh booking';action.disabled=false;}}
  }
  action.onclick=()=>update(preview?.status==='PREPARED'?{action:'issue',addressId:preview.wallets[0].id,revision:preview.revision}:
   preview&&['SIGNED','BOOKED'].includes(preview.status)?{action:'refresh'}:undefined);
  void update();
 }
 const seen=new Set(),pending=new Set();
 const current=()=>!closed&&frame.isConnected&&isCurrent();
 async function receive(event){
  if(!current()||event.origin!==SITE||event.source!==frame.contentWindow)return;
  const message=event.data;
  if(!message||typeof message!=='object')return;
  if(message.type==='avis-portfolio-selection'){
   selectedAsset=/^portfolio:[0-9a-f]{64}$/.test(message.asset)?message.asset:null;return;
  }
  if(message.type==='avis-portfolio-wallet-action'&&onWalletAction&&/^portfolio:[0-9a-f]{64}$/.test(message.asset)&&['edit','allowance','send','create'].includes(message.action)){
   if(pending.has('wallet-action'))return;
   pending.add('wallet-action');
   try{
    const wallet=await api('crypto/rolling-converter/'+(message.action==='edit'?'position/':'wallet/')+message.asset);
    if(current()&&(!selectedAsset||selectedAsset===message.asset))await onWalletAction(message.action,wallet,()=>{if(current())frame.contentWindow.postMessage({type:'avis-portfolio-wallet-updated'},SITE);});
   }catch(e){if(current())frame.contentWindow.postMessage({type:'avis-portfolio-wallet-error',asset:message.asset,error:String(e.message).slice(0,300)},SITE);}
   finally{pending.delete('wallet-action');}
   return;
  }
  if(message.type==='avis-rolling-wallet-booking'&&new RegExp('^'+RECORD+'$').test(message.record)){openBooking(message.record);return;}
  if(message.type==='avis-rolling-converter-resize'){
   if(Number.isFinite(message.height))frame.height=String(Math.min(18000,Math.max(300,Math.ceil(message.height))));
   return;
  }
  if(message.type!=='avis-rolling-converter-request'||!UUID.test(message.id)||!allowedConverterMessage(message.path,message.body)||seen.has(message.id))return;
  const reply=payload=>{if(current())frame.contentWindow.postMessage({type:'avis-rolling-converter-response',id:message.id,...payload},SITE);};
  if(pending.size>=8){reply({error:'Wallet requests are still loading. Refresh this selection.'});return;}
  if(seen.size>=2000)seen.delete(seen.values().next().value);
  seen.add(message.id);pending.add(message.id);
  try{
   const data=await api('crypto/rolling-converter'+message.path,message.body,message.id);
   reply({data});
  }catch(error){reply({error:String(error?.message||'The converter request could not be completed.').slice(0,300)});}
  finally{pending.delete(message.id);}
 }
 win.addEventListener('message',receive);
 const source=new URL(win.location.href).searchParams.get('portfolioHolding');
 host.append(frame);frame.src=SITE+'/exchange/converter/admin-embed'+(/^portfolio:[0-9a-f]{64}$/.test(source||'')?'?holding='+encodeURIComponent(source):'');
 return {close(){closed=true;bookingDialog?.close();win.removeEventListener('message',receive);frame.remove();seen.clear();pending.clear();}};
}
