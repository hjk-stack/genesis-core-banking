import {showBankDialog} from './bank-dialog.mjs';
import {mountSecurityOptic} from './security-optic.mjs';
import {european} from './european-number.mjs';
// Mount the canonical AVIS converter in the bank administration row.
// The isolated frame never receives the bank session, CSRF token or service key.
const SITE='https://avis.land';
const BANK='https://bank.avispay.online';
const RECORD='AVRT-\\d{8}-[0-9A-F]{6}';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isRollingConverterHost(doc){return doc?.defaultView?.location.origin===BANK;}
export function allowedConverterMessage(path,body){
 if(typeof path!=='string')return false;
 if(body===undefined)return path==='/assets'||path==='/receiver'||/^\/wallet\/portfolio:[0-9a-f]{64}$/.test(path)||new RegExp('^/records/'+RECORD+'/nautilus\\.json$').test(path);
 if(!body||typeof body!=='object'||Array.isArray(body))return false;
 if(path==='/receiver')return Object.keys(body).length===1&&typeof body.address==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.address);
 const keys=path==='/records'?['asset','revision','haircut']:new RegExp('^/records/'+RECORD+'/loop$').test(path)?['legs','channels','legValue']:null;
 return !!keys&&Object.keys(body).every(k=>keys.includes(k)&&['string','number'].includes(typeof body[k])&&String(body[k]).length<=256)&&
 (path!=='/records'||typeof body.asset==='string'&&/^portfolio:[0-9a-f]{64}$/.test(body.asset)&&typeof body.revision==='string'&&/^[0-9a-f]{64}$/.test(body.revision));
}
// The converter's Convert for the holding selected in it. The haircut typed on the converter's left side ("The haircut is to
// be registered in the left side of the converter") travels with this one conversion.
export function conversionRequest(message,selectedAsset){
 if(message?.type!=='avis-rolling-convert'||message.asset!==selectedAsset||!/^portfolio:[0-9a-f]{64}$/.test(message.asset)||!/^[0-9a-f]{64}$/.test(message.revision))return null;
 if(message.haircut!==undefined&&!(typeof message.haircut==='string'&&/^\d{1,2}(?:[.,]\d{1,2})?$/.test(message.haircut)))return null;
 return {asset:message.asset,revision:message.revision,...(message.haircut===undefined?{}:{haircut:message.haircut})};
}
export function mountRollingConverterAdmin({host,api,isCurrent,onWalletAction}){
 if(!host||!isRollingConverterHost(host.ownerDocument)||!isCurrent())return {close(){}};
 const doc=host.ownerDocument,win=doc.defaultView,frame=doc.createElement('iframe');
 frame.title='Rolling-token converter';
 frame.className='crypto-rolling-frame';frame.height='850';
 frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-downloads');
 frame.setAttribute('referrerpolicy','origin');
 let closed=false,bookingDialog=null,selectedAsset=null;
 function reportStage(asset,state){
  if(current()&&asset)frame.contentWindow.postMessage({type:'avis-security-conversion-stage',asset,state},SITE);
 }
 function dialogOptic(dialog){
  const host=doc.createElement('div');host.className='booking-conversion-optic';host.hidden=true;
  host.innerHTML='<canvas width="560" height="480" tabindex="0" title="Drag to rotate" aria-label="Conversion optic"></canvas><span data-optic-status role="status" hidden></span><button type="button" data-optic-pause aria-pressed="false">Pause motion</button>';
  dialog.querySelector('header').after(host);
  let stop;
  dialog.addEventListener('close',()=>stop?.(),{once:true});
  return state=>{
   host.hidden=!['submitting','finalizing','booked'].includes(state);
   if(!host.hidden&&!stop)stop=mountSecurityOptic(host.firstChild);
   host.firstChild.dispatchEvent(new win.CustomEvent('security-optic-state',{detail:{state}}));
  };
 }
 // A Token-2022 issuance first finalizes its setup (the mint and its fields), then its supply.
 const receiptStage=status=>({SETUP:'finalizing',SIGNED:'finalizing',BOOKED:'booked',FAILED:'failed'})[status]||'idle';
 function openBooking(id,asset){
  if(bookingDialog?.open)return;
  const dialog=doc.createElement('dialog');
  bookingDialog=dialog;dialog.className='abiq-generator';dialog.setAttribute('aria-label','Solana wallet booking');
  dialog.innerHTML='<header><h2>Solana wallet booking</h2><button type="button" data-close aria-label="Close">×</button></header><p data-terms></p><div data-receiver hidden>Solana receiving wallet<br><code></code></div><p data-booking-status role="status"></p><button type="button" data-action disabled>Loading…</button>';
  const status=dialog.querySelector('[data-booking-status]'),action=dialog.querySelector('[data-action]'),receiver=dialog.querySelector('[data-receiver]');
  const path='crypto/rolling-converter/solana/'+id;
  const optic=dialogOptic(dialog);
  let preview,timer;
  function active(){return current()&&dialog.open;}
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>{clearTimeout(timer);dialog.remove();if(bookingDialog===dialog)bookingDialog=null;};
  doc.body.append(dialog);showBankDialog(dialog);
  async function update(body){
   if(!active())return;
   clearTimeout(timer);action.disabled=true;
   try{
    if(body?.action==='issue'){optic('submitting');reportStage(asset,'submitting');}
    const result=await api(path,body);if(!current())return;
    reportStage(asset,receiptStage(result.status));if(!active())return;optic(receiptStage(result.status));
    preview=result;
    receiver.hidden=result.status!=='PREPARED';
    dialog.querySelector('[data-terms]').textContent=result.status==='PREPARED'
     ?id+' · '+result.name+' · '+result.volume+' token on Solana mainnet · Treasury collateral: '+result.sourceQuantity+' '+result.sourceName:id;
    if(result.status==='PREPARED'){
     receiver.querySelector('code').textContent=result.receiver||result.wallets[0]?.address||'—';
     status.textContent=result.wallets.length?'The bank’s institutional wallet signs and pays the network fee in SOL.':'No signing wallet is registered for this holding on Solana.';
     action.textContent='Sign and issue to wallet';action.disabled=!result.wallets.length;
    }else if(result.status==='BOOKED'){
     status.textContent='Booked to '+result.wallet+' · Mint '+result.mint+' · Signature '+result.signature+' · Journal '+result.journalId;
     action.textContent='Refresh receipt';action.disabled=false;
     frame.contentWindow.postMessage({type:'avis-rolling-wallet-booked'},SITE);
    }else if(['SETUP','SIGNED'].includes(result.status)){
     status.textContent='Awaiting finalization · '+result.signature;action.textContent='Check transaction';action.disabled=false;
     timer=win.setTimeout(()=>update({action:'refresh'}),5000);
    }else{
     status.textContent='The issuance did not settle. The Treasury reservation was released.';
     action.textContent='Review booking';action.disabled=false;
    }
   }catch(error){if(active()){if(preview?.status!=='SIGNED'){optic('idle');reportStage(asset,'idle');}status.textContent=error.message;preview=null;action.textContent='Refresh booking';action.disabled=false;}}
  }
  action.onclick=()=>update(preview?.status==='PREPARED'?{action:'issue',addressId:preview.wallets[0].id,revision:preview.revision,...(preview.receiver?{receiver:preview.receiver}:{})}:
   preview&&['SETUP','SIGNED','BOOKED'].includes(preview.status)?{action:'refresh'}:undefined);
  void update();
 }
 async function confirmConversion(asset,revision,haircut){
  if(bookingDialog?.open)return;
  const dialog=doc.createElement('dialog');bookingDialog=dialog;dialog.className='abiq-generator';
  dialog.setAttribute('aria-label','Confirm Solana conversion');
  dialog.innerHTML='<header><h2>Convert and book on Solana</h2><button type="button" data-close aria-label="Close">×</button></header><p data-security></p><p>Solana receiving wallet<br><code></code></p><p data-booking-status role="status">Reading registered holding…</p><button type="button" data-confirm disabled>Convert and book</button>';
  dialog.onclose=()=>{dialog.remove();if(bookingDialog===dialog)bookingDialog=null;};
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  doc.body.append(dialog);showBankDialog(dialog);
  const optic=dialogOptic(dialog);
  const status=dialog.querySelector('[data-booking-status]'),button=dialog.querySelector('[data-confirm]');
  const notify=()=>{if(current())frame.contentWindow.postMessage({type:'avis-portfolio-wallet-updated'},SITE);};
  try{
   const [portfolio,wallet]=await Promise.all([api('crypto/rolling-converter/assets'),api('crypto/rolling-converter/wallet/'+asset)]);
   if(!dialog.open||!current())return;
   const holding=portfolio.assets.find(a=>a.key===asset&&a.revision===revision);
   if(!holding||asset!==selectedAsset)throw Error('The selected holding changed. Refresh the portfolio.');
   const address=wallet.receiver||wallet.wallets?.[0]?.address;
   if(!address)throw Error('Register the institutional Solana receiving wallet for this holding.');
   if(wallet.receiverKind==='METAMASK')dialog.querySelector('code').previousSibling.previousSibling.textContent='Solana receiving wallet (MetaMask)';
   const tq=holding.tokenDenomination?String(Number(holding.availableQuantity)*Number(holding.denomination)/Number(holding.tokenDenomination)):holding.availableQuantity;
   dialog.querySelector('[data-security]').textContent=holding.name+(holding.series?' · Series '+holding.series:'')+' · '+european(tq)+' units'+(haircut===undefined?'':' · haircut '+european(haircut)+' %');
   dialog.querySelector('code').textContent=address;status.textContent='Issue '+european(tq)+' security token'+(Number(tq)===1?'':'s')+' into the receiving wallet. The bank\u2019s institutional wallet pays the Solana network fee.';
   button.disabled=false;
   button.onclick=async()=>{
    if(button.disabled||!current()||asset!==selectedAsset)return;
    button.disabled=true;status.textContent='Submitting conversion…';optic('submitting');reportStage(asset,'submitting');
    try{
     const booked=await api('crypto/rolling-converter/convert',{asset,revision,address,...(haircut===undefined?{}:{haircut})});
     reportStage(asset,receiptStage(booked.status));notify();
     if(!current()||!dialog.open)return;
     dialog.close();openBooking(booked.id,asset);
    }catch(error){reportStage(asset,'idle');notify();if(dialog.open){optic('idle');status.textContent=error.message;button.disabled=false;}}
   };
  }catch(error){if(dialog.open)status.textContent=error.message;}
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
  if(message.type==='avis-portfolio-wallet-action'&&onWalletAction&&/^portfolio:[0-9a-f]{64}$/.test(message.asset)&&['edit','allowance','send','create','receive','buy','hide','restore'].includes(message.action)){
   if(pending.has('wallet-action'))return;
   pending.add('wallet-action');
   try{
    // A holding issued in sub-series has a token for each: a card's tool names its token's record.
    const token=message.action!=='edit'&&typeof message.record==='string'&&new RegExp('^'+RECORD+'$').test(message.record)?'/'+message.record:'';
    const wallet=await api('crypto/rolling-converter/'+(message.action==='edit'?'position/':'wallet/')+message.asset+token);
    if(current()&&(!selectedAsset||selectedAsset===message.asset))await onWalletAction(message.action,wallet,()=>{if(current())frame.contentWindow.postMessage({type:'avis-portfolio-wallet-updated'},SITE);});
   }catch(e){if(current())frame.contentWindow.postMessage({type:'avis-portfolio-wallet-error',asset:message.asset,error:String(e.message).slice(0,300)},SITE);}
   finally{pending.delete('wallet-action');}
   return;
  }
  const conversion=conversionRequest(message,selectedAsset);
  if(conversion){void confirmConversion(conversion.asset,conversion.revision,conversion.haircut);return;}
  if(message.type==='avis-rolling-wallet-booking'&&new RegExp('^'+RECORD+'$').test(message.record)){openBooking(message.record,selectedAsset);return;}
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
