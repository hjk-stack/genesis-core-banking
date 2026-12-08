import {showBankDialog} from './bank-dialog.mjs';
import {mountRollingConverterAdmin,isRollingConverterHost} from './rolling-converter-admin.mjs';
import {mountTradingPanel} from './trading-panel.mjs';
import {mountWalletTradingScroller} from './wallet-trading-scroller.mjs';
import {openTreasurySource} from './treasury-source.mjs';
import {european,plainNumber,figureValue,EUROPEAN_PATTERN,FIGURE_FIELD} from './european-number.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// "Only European form must be accepted in all the banking": 1.234.567,89.
const fmt=v=>{if(v===null||v===undefined)return '—';const value=String(v),decimal=/^([+-]?\d+)(?:\.(\d*))?$/.exec(value);if(!decimal)return value;const whole=decimal[1].replace(/\B(?=(\d{3})+(?!\d))/g,'.'),fraction=(decimal[2]||'').replace(/0+$/,'');return whole+(fraction?','+fraction:'');};
const marketChange=v=>{if(!['number','string'].includes(typeof v)||String(v).trim()==='')return null;const n=Number(v);return Number.isFinite(n)?n:null;};
const canSend=w=>w.wallet_scope==='FUNDING'||w.wallet_scope==='CUSTODY'&&(w.network==='ETHEREUM'||w.network==='SOLANA'&&w.asset_source==='SECURITY'&&w.asset_id==='rolling:'+w.currency_code);
const field=(name,title,type='text',extra='')=>`<label>${esc(title)}<input name="${name}" type="${type}" aria-label="${esc(title)}" ${extra}></label>`;
const select=(name,title,rows,extra='')=>`<label>${esc(title)}<select name="${name}" aria-label="${esc(title)}" ${extra}><option value="">Select…</option>${rows.map(([v,t])=>`<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></label>`;
const brandIcons=Object.freeze({AG:'/crypto-icons/ag.png',AGI:'/crypto-icons/agi.png'});
const icon=a=>{const symbol=String(a.currency_code||a.symbol||'').toUpperCase(),src=brandIcons[symbol]||(a.icon_url&&/^https:\/\/(assets|coin-images)\.coingecko\.com\//.test(a.icon_url)?a.icon_url:'');return src?`<img class="coin-icon" src="${esc(src)}" alt="${esc(a.name||a.currency_code||a.symbol)}" loading="lazy">`:`<span class="coin-icon coin-monogram">${esc(a.currency_code||a.symbol||'AVIS')}</span>`;};
const details=rows=>`<dl class="crypto-details">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v??'—')}</dd>`).join('')}</dl>`;
import {mountSecurityOptic} from './security-optic.mjs';
import {basketPolicyFields,mountBasketPolicy} from './crypto-basket.mjs';
// The Purchase window's ways to pay (the bank's purchase methods, src/crypto-basket.mjs) and the action each one ends in.
const purchaseMethods=[['ACCOUNT','AVISPay account'],['CARD','Credit or debit card'],['CRYPTO','Crypto wallet'],['WIRE','Wire transfer'],['INTERBANK','Interbank direct payment']];
const purchasePay={ACCOUNT:'Authorize AVISPay payment',CRYPTO:'Authorize wallet payment',CARD:'Pay by card',WIRE:'Get transfer instructions',INTERBANK:'Get transfer instructions'};
export function createCryptoWorkspace({api,identity,registerOffer,sell,notice}){
 let allowanceScroller=null,rollingConverter=null,stopOptic=null,securityRead=0,issuancePoll;
 const legacyInactive=()=>isRollingConverterHost(root?.ownerDocument);
 let purchaseAsked=false;
 let root,epoch=0,data={},selected=null,dialog=null,delegation=null,advancedExpanded=false,receiveState=null,lifecycle=0,actorKey=null,walletRead=0,walletApplied=0,catalogueRead=0,catalogueApplied=0;
 let walletListFailed=false,assetOptionError=null;
 const selectedNetworks=new Map(),activationJobs=new Map(),walletIssues=new Map(),selectionVersions=new Map();
 const q=s=>root?.querySelector(s),isAdmin=()=>identity().admin;
 const actor=()=>JSON.stringify([!!identity().admin,String(identity().customerUserId??'')]);
 const currentContext=(version,key)=>!!root&&version===lifecycle&&key===actorKey&&key===actor();
 // Card display, Receive and Send must all resolve the same booked account.
 const holdingAt=(group,network)=>{const rows=group.rows.filter(w=>w.network===network);return rows.find(w=>/[1-9]/.test(String(w.available_balance)+String(w.locked_balance)))||rows[0];};
 // Stored converter slots remain available until the owner selects a real source.
 function securityCards(){
  const stored=data.cryptosecurities.filter(s=>s.mode==='REAL'||s.symbol==='aAVISP'||isAdmin()&&s.mode==='DEMO');
  const mapped=new Set(),positions=new Map((data.securitypositions||[]).map(p=>[p.position_id,p]));
  // The bank owner: "Let's make 50 sub 003a …b serials each 100mln": each sub-series of a holding is a token with a wallet
  // card of its own, a holding's cards side by side in the order its sub-series were issued.
  const routes=data.portfoliosecuritywallets||[],first=new Map(routes.map((r,i)=>[r.position_id,i]).reverse());
  const holdings=routes.slice().sort((a,b)=>first.get(a.position_id)-first.get(b.position_id)||String(a.issued||'').localeCompare(String(b.issued||''))).flatMap(route=>{
   const p=positions.get(route.position_id);if(!p)return [];
   const legacy=stored.find(s=>s.card_id===route.legacy_card_id);
   if(!legacy&&!route.status&&!route.mint&&!route.address)return [];
   if(legacy)mapped.add(legacy.card_id);
   const record=route.recordId,terms=p.register_terms||{},sourceHolding={positionId:p.position_id,securityId:p.security_id,bookingId:p.treasury_booking_id,userId:p.user_id,
    name:p.name,quantity:p.quantity,currency:p.currency_code,isin:p.isin,cusip:p.cusip,assetType:p.kind==='share'?'STOCK':p.kind?.toUpperCase(),
    assetValue:p.portfolio_value,price:p.market_price,reference:p.treasury_source_reference||terms.sourceReference,source:'Portfolio Management'};
   return [{...legacy,portfolioCard:true,legacyCardId:legacy?.card_id,card_id:'position:'+p.position_id+(record?':'+record:''),position_id:p.position_id,user_id:p.user_id,
    name:route.tokenName||p.name,symbol:record||p.short_name,mode:'PORTFOLIO',state:route.status||'REGISTERED',network:'SOLANA',contract_address:route.mint,journal_id:route.journal_id,
    issuanceStatus:route.status,artId:route.artId,sourceHolding,solanaWallets:route.address?[route]:[],token_quantity:route.status==='BOOKED'?'1':null,
    dossier:{...legacy?.dossier,assetType:sourceHolding.assetType,...(terms.haircut!=null?{marginHaircutBps:Math.round(Number(terms.haircut)*100)}:{})}}];
  });
  return [...holdings,...stored.filter(s=>!mapped.has(s.card_id))];
 }
 const securitySlot=s=>s.mode==='DEMO'&&/^DEMO\d+$/i.test(s.symbol)&&!s.position_id&&!s.security_id;
 const securityTitle=s=>securitySlot(s)?'Security wallet '+String(s.sort_order||Math.max(1,securityCards().findIndex(row=>row.card_id===s.card_id)+1)).padStart(2,'0'):s.name;
 const securitySource=s=>{
  if(s.sourceHolding)return s.sourceHolding;
  const positions=(data.securitypositions||[]).filter(p=>p.position_id===s.position_id&&(!s.user_id||String(p.user_id)===String(s.user_id)));
  if(positions.length===1)return {quantity:positions[0].quantity,userId:positions[0].user_id,name:positions[0].name,deliveryTerms:positions[0].register_terms?.deliveryTerms,sellingTerms:positions[0].register_terms?.sellingTerms};
  if(s.symbol==='aAVISP'){
   const sources=(data.treasurypositions||[]).filter(p=>!p.register_removed&&p.asset_code==='AVISPAY-PLC-SHARES'&&(!s.user_id||String(p.owner_user_id)===String(s.user_id)));
   if(sources.length===1)return {quantity:sources[0].quantity,userId:sources[0].owner_user_id,name:sources[0].asset_name};
  }
  return null;
 };
 // The bank owner: "NO block on same security is autorized as long there is from same security still amounts available. That
 // means we must have a down counter": what is left of the card's holding to issue, and how many of its sub-series are out.
 const holdingCounter=s=>{
  const p=(data.securitypositions||[]).find(x=>x.position_id===(s.sourceHolding?.positionId||s.position_id));
  const held=allocationUnits(p?.quantity),taken=allocationUnits(p?.issued_quantity??'0'),face=allocationUnits(p?.denomination),token=allocationUnits(p?.token_denomination||'1');
  if(!p||held===null||taken===null||face===null||!token||held<taken)return '';
  const terms=p.register_terms||{},count=/^[1-9]\d{0,2}$/.test(terms.subSeries||'')?' of '+terms.subSeries:'';
  return (terms.series?`<dt>Sub-series ${esc(terms.series)}</dt><dd>${Number(p.issued_series)||0}${count} issued</dd>`:'')+`<dt>Left to issue</dt><dd>${fmt(unitsText((held-taken)*face/token))}</dd>`;
 };
 const securityAccount=s=>{
  if(s.mode!=='REAL'||s.state!=='BOOKED'){
   const receipt=s.solanaWallets?.find(w=>w.recordId&&w.mint&&(!w.status||w.status==='BOOKED'));
   if(!receipt)return null;
   const rows=(data.cryptowallets||[]).filter(w=>w.account_id&&w.wallet_scope==='CUSTODY'&&w.network==='SOLANA'&&
    String(w.user_id)===receipt.userId&&w.currency_code===receipt.recordId&&String(w.address_id)===receipt.id&&w.public_address===receipt.address&&w.contract_address===receipt.mint);
   return rows.length===1?rows[0]:null;
  }
  if(!s.user_id||!s.network||!s.wallet_address_id||!s.wallet_public_address)return null;
  const matches=(data.cryptowallets||[]).filter(w=>w.account_id&&w.wallet_scope==='CUSTODY'&&String(w.user_id)===String(s.user_id)&&w.network===s.network&&
   String(w.currency_code).toUpperCase()===String(s.symbol).toUpperCase()&&String(w.address_id)===String(s.wallet_address_id)&&
   String(w.public_address).toLowerCase()===String(s.wallet_public_address).toLowerCase());
  return matches.length===1?matches[0]:null;
 };
 function walletStandards(account,source,network){
  const standard=account?.network==='SOLANA'?'Solana SPL':network&&network!=='SOLANA'?networkName(network)+' ERC-20':'';
  return details([['Delivery standard',source?.deliveryTerms||account?.delivery_terms||standard||'—'],
   ['Selling terms',source?.sellingTerms||account?.selling_terms||'—']]);
 }
 function tradeAllowance(wallet){
  if(wallet?.locked_balance==null)return '—';
  const total=(data.walletdelegations||[]).filter(d=>d.account_id===wallet.account_id&&d.state==='ACTIVE')
   .reduce((sum,d)=>sum+(allocationUnits(d.quantity)||0n),0n);
  return fmt(unitsText(total))+' '+esc(wallet.currency_code);
 }
 function renderSecurityWallets(){
  const host=q('[data-security-wallets]');if(!host)return;
  host.innerHTML=securityCards().map(s=>{
   const title=securityTitle(s),slot=securitySlot(s),account=securityAccount(s),source=securitySource(s),available=allocationUnits(account?.available_balance),reserved=allocationUnits(account?.locked_balance);
   const solana=s.network==='SOLANA'||s.state!=='BOOKED'&&(!s.network||s.symbol==='aAVISP'||(!slot&&source));
   if(solana){
    if(account?.wallet_visible===false)return '';
    const tool=(action,label,glyph,enabled=true)=>`<button type="button" data-security-${action} aria-label="${esc(label+' · '+title)}" title="${esc(label)}" ${enabled?'':'disabled'}>${glyph}</button>`;
    const art=/^[a-f0-9]{64}$/.test(s.artId||'')?`<img class="coin-icon" alt="" src="https://avis.land/exchange/converter/art/${s.artId}.png?w=64">`:'<span class="security-symbol" aria-hidden="true">◈</span>';
    return `<article class="crypto-wallet security-wallet solana-card ${selected===s.card_id?'selected':''}" role="listitem" tabindex="0" data-security="${esc(s.card_id)}" aria-label="${esc(title)} wallet">
     <button type="button" class="crypto-wallet-title security-holding-title" data-security-details aria-label="Select ${esc(title)}">${art}<strong>${esc(title)}</strong></button>
     <span>Solana · SPL</span>
     <dl><dt>Available</dt><dd>${available!==null&&reserved!==null?fmt(unitsText(available-reserved)):'—'}</dd><dt>Reserved</dt><dd>${reserved===null?'—':fmt(unitsText(reserved))}</dd>${source?.quantity!=null?`<dt>Source holding</dt><dd>${fmt(source.quantity)} units</dd>`:''}${holdingCounter(s)}</dl>
     <p class="wallet-robot-frozen">Trade allowance: ${tradeAllowance(account)}</p>
     <div class="crypto-wallet-actions">${tool('delegate','Trade allowance','◈',!!account)}${tool('buy','Buy','⇄',!!account)}${tool('solana-receive','Receive','▦')}${isAdmin()?tool('hide','Remove wallet card','×',!!account):''}${tool('send','Send','↗',!!account&&canSend(account))}</div>
     <p class="form-error" role="alert" data-security-wallet-error></p></article>`;
   }
   const holder=(data.customers||[]).find(u=>String(u.user_id)===String(s.user_id||source?.userId));
   return `<article class="crypto-wallet security-wallet ${selected===s.card_id?'selected':''}" role="listitem" tabindex="0" data-security="${esc(s.card_id)}" aria-label="${esc(title)} wallet" ${selected===s.card_id?'aria-current="true"':''}>
    <div class="security-wallet-top">${/^[a-f0-9]{64}$/.test(s.artId||'')?`<img width="44" height="44" alt="" src="https://avis.land/exchange/converter/art/${s.artId}.png?w=64">`:s.symbol==='aAVISP'?'<img class="security-brand-logo" src="/crypto-icons/avispay.webp" alt="AVISPay">':'<span class="security-symbol" aria-hidden="true">◈</span>'}<span class="crypto-badge">${esc(s.network||'')}</span></div>
    <strong>${esc(title)}</strong><span>${slot?'Security wallet':esc(s.symbol)+' · '+esc(s.dossier?.assetType||'Security')}</span>${holder?`<p class="crypto-holder">${esc(holder.full_name)}</p>`:''}
    <dl><dt>Available</dt><dd>${available!==null&&reserved!==null?fmt(unitsText(available-reserved)):'—'}</dd><dt>Reserved</dt><dd>${reserved===null?'—':fmt(unitsText(reserved))}</dd>${source?.quantity!=null?`<dt>Source holding</dt><dd>${fmt(source.quantity)} units</dd>`:''}${holdingCounter(s)}</dl>
    <p class="wallet-robot-frozen">Trade allowance: ${tradeAllowance(account)}</p>
    ${!slot?walletStandards(account,{deliveryTerms:source?.deliveryTerms||s.delivery_terms,sellingTerms:source?.sellingTerms||s.selling_terms},s.contract_address?s.network:null):''}
    <div class="security-wallet-receiving"><span>Receiving wallet</span><code class="security-wallet-address">${esc(s.wallet_public_address||(s.solanaWallets?.length===1?s.solanaWallets[0].address:null)||s.institutional_address||'—')}</code></div>
    <div class="security-wallet-tools"><button type="button" data-security-details aria-label="Details for ${esc(title)}" aria-pressed="${selected===s.card_id}">Details</button>${s.wallet_address_id?`<button type="button" data-security-receive aria-label="Receive ${esc(title)}">Receive</button>`:isAdmin()&&!legacyInactive()?'<button type="button" data-security-create>Create receiving wallet</button>':''}${account?`<button type="button" data-security-delegate aria-label="Allocate ${esc(account.currency_code)} for robot trading">Trade allowance</button>`:''}${account&&canSend(account)?`<button type="button" data-security-send aria-label="Send ${esc(s.symbol)}">Send</button>`:''}</div>
    <p class="form-error" role="alert" data-security-wallet-error></p></article>`;
  }).join('');
  host.querySelectorAll('[data-security]').forEach(card=>{
   const get=()=>securityCards().find(s=>s.card_id===card.dataset.security);
   card.onclick=e=>{if(!e.target.closest('button,a,select,input'))void showSecurity(card.dataset.security);};
   card.onkeydown=e=>{if(e.target===card&&['Enter',' '].includes(e.key)){e.preventDefault();void showSecurity(card.dataset.security);}};
   card.querySelector('[data-security-details]').onclick=()=>showSecurity(card.dataset.security);
   const receive=card.querySelector('[data-security-receive]');if(receive)receive.onclick=()=>receiveSecurityWallet(get());
   const receiveSolana=card.querySelector('[data-security-solana-receive]');
   if(receiveSolana)receiveSolana.onclick=async()=>{
    const s=get(),account=securityAccount(s),group=account&&walletGroups().find(g=>g.rows.some(r=>r.account_id===account.account_id));
    if(group)return receive(group.key);
    const version=lifecycle,who=actorKey;
    receiveSolana.disabled=true;
    try{
     const detail=s.portfolioCard?s:await api('crypto/securities/'+s.card_id);
     if(!currentContext(version,who)||!card.isConnected||detail.card_id!==s.card_id)return;
     const target=detail.solanaWallets?.length===1?detail.solanaWallets[0]:null;
     if(!target){
      if(!securitySlot(s))throw Error('Register the Solana receiving wallet for this holding.');
      const institution=await api('crypto/institutional-solana-wallet');
      if(!currentContext(version,who)||!card.isConnected)return;
      if(!institution?.address)throw Error('Register the institutional Solana receiving wallet.');
      const el=modal('Receive · '+institution.institution,'<div class="crypto-receive"><code></code><button type="button" data-copy>Copy address</button><span role="status"></span></div>');
      el.querySelector('code').textContent=institution.address;
      el.querySelector('[data-copy]').onclick=async()=>{try{await navigator.clipboard.writeText(institution.address);el.querySelector('[role=status]').textContent='Address copied.';}catch(e){error(e,el.querySelector('[role=status]'));}};
      return;
     }
     await receiveSecurityWallet({name:securityTitle(s),user_id:target.userId,network:'SOLANA',wallet_address_id:target.id,wallet_public_address:target.address});
    }catch(err){if(card.isConnected)error(err,card.querySelector('[data-security-wallet-error]'));}
    finally{if(card.isConnected)receiveSolana.disabled=false;}
   };
   const purchase=card.querySelector('[data-security-buy]');if(purchase)purchase.onclick=()=>{const account=securityAccount(get());if(account)buy(account);};
   const hide=card.querySelector('[data-security-hide]');if(hide)hide.onclick=()=>{const account=securityAccount(get());if(account)changeWalletVisibility(account.account_id,false,hide);};
   const create=card.querySelector('[data-security-create]');if(create)create.onclick=()=>createSecurityReceivingWallet(get());
   const allocate=card.querySelector('[data-security-delegate]');
   if(allocate)allocate.onclick=()=>openTradingDelegation(card,securityAccount(get()));
   const sendButton=card.querySelector('[data-security-send]');if(sendButton)sendButton.onclick=()=>{const account=securityAccount(get());if(account&&canSend(account))send(account);};
  });
 }
 async function receiveSecurityWallet(s){
  if(!s?.wallet_address_id)return;
  const context=lifecycle,who=actorKey,title=securityTitle(s),el=modal('Receive '+title,'<div class="crypto-receive"><div class="crypto-receive-content" data-security-receive-content><p role="status">Loading receiving address…</p></div></div>');
  const current=()=>currentContext(context,who)&&dialog===el&&el.isConnected,content=el.querySelector('[data-security-receive-content]');
  try{
   const wallet=await api('crypto/wallet',{addressId:s.wallet_address_id});if(!current())return;
   if(String(wallet.address_id)!==String(s.wallet_address_id)||String(wallet.user_id)!==String(s.user_id)||wallet.network!==s.network||
    !wallet.public_address||s.wallet_public_address&&(wallet.network==='SOLANA'?wallet.public_address!==s.wallet_public_address:wallet.public_address.toLowerCase()!==s.wallet_public_address.toLowerCase())||!wallet.qr?.startsWith('data:image/png;base64,'))
    throw new Error('The receiving address does not match this security wallet.');
   content.innerHTML=`<p>${esc(title)} · ${esc(networkName(wallet.network))}</p><img class="crypto-qr" src="${esc(wallet.qr)}" alt="Receiving address QR code"><code>${esc(wallet.public_address)}</code>${wallet.destination_tag!=null?`<p>Destination tag: ${esc(wallet.destination_tag)}</p>`:''}<div class="crypto-inline-actions"><button type="button" data-security-copy>Copy address</button><button type="button" data-security-share>Share</button></div><p role="status" data-security-receive-status></p><p class="form-error" role="alert" data-security-receive-error></p>`;
   const issue=content.querySelector('[data-security-receive-error]'),status=content.querySelector('[data-security-receive-status]');
   content.querySelector('[data-security-copy]').onclick=async()=>{if(!current())return;try{await navigator.clipboard.writeText(wallet.public_address);if(current())status.textContent='Address copied.';}catch(e){if(current())error(e,issue);}};
   content.querySelector('[data-security-share]').onclick=async()=>{if(!current())return;try{const text=title+' · '+wallet.network+'\n'+wallet.public_address+(wallet.destination_tag!=null?'\nTag: '+wallet.destination_tag:'');if(navigator.share)await navigator.share({title:'AVISPay security receiving wallet',text});else{await navigator.clipboard.writeText(text);if(current())status.textContent='Wallet details copied for sharing.';}}catch(e){if(current()&&e.name!=='AbortError')error(e,issue);}};
  }catch(e){if(current()){content.innerHTML='<p class="form-error" role="alert" data-security-receive-error></p>';error(e,content.querySelector('[data-security-receive-error]'));}}
 }
 async function createSecurityReceivingWallet(s){
  if(!s||!isAdmin()||legacyInactive())return;if(s.wallet_address_id)return receiveSecurityWallet(s);
  const context=lifecycle,who=actorKey,source=securitySource(s),owner=s.user_id||source?.userId;
  const users=(data.customers||[]).filter(u=>u.account_role==='INSTITUTION'&&(!owner||String(u.user_id)===String(owner)));
  const networks=data.cryptonetworks.filter(n=>n.kind==='EVM'&&(!s.network||n.code===s.network));
  const el=modal('Create receiving wallet · '+securityTitle(s),`<form><div class="crypto-form-grid">${select('userId','Portfolio holder',users.map(u=>[u.user_id,u.full_name]),'required')}${select('network','Blockchain',networks.map(n=>[n.code,n.name]),'required')}</div><p class="form-error" role="alert"></p><div class="dialog-actions"><button type="button" data-cancel>Cancel</button><button class="primary" type="submit">Create receiving wallet</button></div></form>`),f=el.querySelector('form');
  if(owner)f.elements.userId.value=String(owner);if(s.network)f.elements.network.value=s.network;
  const current=()=>currentContext(context,who)&&dialog===el&&el.isConnected;let busy=false,lastInput='',lastKey='';
  el.querySelector('[data-cancel]').onclick=()=>el.close();
  f.onsubmit=async event=>{
   event.preventDefault();if(!current()||busy||!f.reportValidity())return;
   const input={...Object.fromEntries(new FormData(f)),cardId:s.card_id},serialized=JSON.stringify(input);if(serialized!==lastInput){lastInput=serialized;lastKey=crypto.randomUUID();}
   const button=f.querySelector('[type=submit]');busy=true;button.disabled=true;f.querySelector('.form-error').textContent='';
   try{
    const wallet=await api('crypto/securities/wallet',input,lastKey);if(!current())return;
    if(!wallet.address_id||!wallet.public_address||String(wallet.user_id)!==input.userId||wallet.network!==input.network)throw new Error('The created wallet did not match the selected institution and blockchain.');
    el.close();if(currentContext(context,who))await mount(root);
   }catch(e){if(current())error(e,f.querySelector('.form-error'));}finally{busy=false;if(current())button.disabled=false;}
  };
 }
 function close(){clearTimeout(issuancePoll);stopOptic?.();stopOptic=null;rollingConverter?.close();rollingConverter=null;allowanceScroller?.close();allowanceScroller=null;epoch++;lifecycle++;receiveState=null;delegation?.remove();delegation=null;dialog?.close();dialog?.remove();dialog=null;root=null;actorKey=null;selectedNetworks.clear();activationJobs.clear();walletIssues.clear();selectionVersions.clear();}
 function error(e,element){if(element)element.textContent=e.message||'Please retry this action.';}
 function modal(title,body){receiveState=null;dialog?.remove();dialog=document.createElement('dialog');dialog.className='crypto-dialog';dialog.innerHTML=`<div class="dialog-heading"><h2>${esc(title)}</h2><button type="button" class="close" aria-label="Close">×</button></div>${body}`;document.body.append(dialog);const ownDialog=dialog;ownDialog.querySelector('.close').onclick=()=>ownDialog.close();ownDialog.addEventListener('close',()=>{ownDialog.remove();if(dialog===ownDialog){dialog=null;receiveState=null;renderWallets();}},{once:true});showBankDialog(dialog,{modal:true});renderWallets();return dialog;}
 function eligibleNetworks(asset){const supported=new Set((data.cryptonetworks||[]).map(n=>n.code));return (asset?.networks||[]).filter(n=>n.approved&&n.verifiedAt&&supported.has(n.network));}
 const networkName=code=>(data.cryptonetworks||[]).find(n=>n.code===code)?.name||code;
 function walletGroups(rows=data.cryptowallets){
  const groups=new Map(),who=identity();
  for(const w of rows||[]){
   if(w.wallet_visible===false)continue;
   if(!who.admin&&String(w.user_id)!==String(who.customerUserId))continue;
   const asset=(data.cryptocatalogue||[]).find(a=>w.asset_id?a.asset_id===w.asset_id:a.currency_code===w.currency_code),assetId=w.asset_id||asset?.asset_id||w.currency_code,scope=w.wallet_scope||'FUNDING',key=JSON.stringify([String(w.user_id),assetId,scope]);
   if(!groups.has(key))groups.set(key,{key,userId:String(w.user_id),assetId,scope,asset,rows:[],currency:w.currency_code,name:w.name||asset?.name||w.currency_code,icon:w,holder:w.full_name});
   groups.get(key).rows.push(w);
  }
  return [...groups.values()].map(group=>{
   group.networks=[...new Set([...group.rows.map(w=>w.network),...(group.scope==='FUNDING'?eligibleNetworks(group.asset).map(n=>n.network):[])])];
   if(!group.networks.includes(selectedNetworks.get(group.key)))selectedNetworks.set(group.key,group.rows[0].network);
   group.network=selectedNetworks.get(group.key);group.holding=holdingAt(group,group.network);return group;
  });
 }
 const walletGroup=key=>walletGroups().find(group=>group.key===key);
 const networkOptions=group=>group.networks.map(network=>`<option value="${esc(network)}">${esc(networkName(network))}</option>`).join('');
 const receivingBusy=group=>receiveState?.key===group.key&&receiveState.network===group.network&&receiveState.loading;
 function syncReceiveOptions(){const state=receiveState,group=state&&walletGroup(state.key);if(!group||dialog!==state.el||!state.el.isConnected)return;if(state.network!==group.network){void loadReceive(state);return;}const chooser=state.el.querySelector('[data-receive-network]');chooser.innerHTML=networkOptions(group);chooser.value=group.network;}
 const allocationUnits=value=>{const text=String(value??'').trim();if(!/^\d{1,36}(?:\.\d{1,18})?$/.test(text))return null;const [whole,fraction='']=text.split('.');return BigInt(whole)*10n**18n+BigInt(fraction.padEnd(18,'0'));};
 const unitsText=n=>{const str=String(n/10n**18n),f=(n%10n**18n).toString().padStart(18,'0').replace(/0+$/,'');return str+(f?'.'+f:'');};
 function openTradingDelegation(card,wallet,onUpdated){
  delegation?.remove();delegation=null;if(!wallet?.account_id||!['FUNDING','CUSTODY','SUSPENSE'].includes(wallet.wallet_scope))return;
  const whole=allocationUnits(wallet.available_balance),locked=allocationUnits(wallet.locked_balance),free=whole!==null&&locked!==null?whole-locked:0n;
  const popup=document.createElement('section');popup.className='wallet-trading-popup';popup.setAttribute('role','dialog');popup.setAttribute('aria-label','Allocate '+wallet.currency_code+' to algorithmic trading');
  const activeAllocations=(data.walletdelegations||[]).filter(d=>d.account_id===wallet.account_id&&d.state==='ACTIVE');
  const releaseList=activeAllocations.length?'<details class="wallet-delegation-active" open><summary>Frozen allocations · '+activeAllocations.length+'</summary>'+activeAllocations.map(d=>'<div><span>'+esc(fmt(d.quantity))+' '+esc(wallet.currency_code)+'</span><button type="button" data-release-delegation="'+esc(d.delegation_id)+'">Release</button></div>').join('')+'</details>':'';
  popup.innerHTML='<header><strong>Robot trading · '+esc(wallet.currency_code)+'</strong><button type="button" data-close aria-label="Close trading allocation">×</button></header>'+releaseList+'<p class="wallet-trading-disclosure">'+esc('By confirming below, I expressly instruct and authorize automated algorithmic trading using the designated portion of assets from this wallet. I acknowledge that cryptocurrency markets are volatile and that algorithmic trading carries a substantial risk of loss, up to and including the total loss of the allocated funds.')+'</p><label class="wallet-trading-amount">Designated amount <input type="text" data-allocate-quantity inputmode="decimal" pattern="'+EUROPEAN_PATTERN+'" autocomplete="off" placeholder="0,00" aria-label="Designated trading quantity"></label><div class="wallet-trading-line"><small>Available: '+esc(fmt(unitsText(free)))+' '+esc(wallet.currency_code)+'</small><button type="button" data-max>Max</button></div><label class="wallet-trading-approval"><input type="checkbox" data-consent disabled><span>I accept the risk disclosure and freeze this portion for robot trading.</span></label><p class="form-error" role="alert" data-allocation-error></p><footer><button type="button" data-close>Cancel</button><button type="button" class="primary" data-confirm disabled>Freeze &amp; Authorize Robot</button></footer>';
  document.body.append(popup);delegation=popup;
  const place=()=>{if(!popup.isConnected)return;if(onUpdated){popup.style.width=Math.min(392,innerWidth-24)+'px';popup.style.left=Math.max(12,(innerWidth-popup.offsetWidth)/2)+'px';popup.style.top=Math.max(10,(innerHeight-popup.offsetHeight)/2)+'px';return;}const rect=card.getBoundingClientRect(),width=Math.min(392,document.defaultView.innerWidth-24);popup.style.width=width+'px';popup.style.left=Math.max(12,Math.min(document.defaultView.innerWidth-width-12,rect.right-width))+'px';popup.style.top=Math.max(10,rect.top-popup.offsetHeight-10)+'px';if(rect.top-popup.offsetHeight<10)popup.style.top=Math.min(document.defaultView.innerHeight-popup.offsetHeight-10,rect.bottom+10)+'px';};
  place();popup.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{popup.remove();if(delegation===popup)delegation=null;});
  popup.querySelectorAll('[data-release-delegation]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await api('crypto/trading/revoke-wallet',{delegationId:button.dataset.releaseDelegation},crypto.randomUUID());popup.remove();if(delegation===popup)delegation=null;if(onUpdated)onUpdated();else if(root)await mount(root);}catch(e){popup.querySelector('[data-allocation-error]').textContent=e.message;button.disabled=false;}});
  const input=popup.querySelector('[data-allocate-quantity]'),consent=popup.querySelector('[data-consent]'),confirm=popup.querySelector('[data-confirm]');
  const typed=()=>plainNumber(input.value)??'',valid=()=>{const value=allocationUnits(typed());return /^\d{1,18}(?:\.\d{1,18})?$/.test(typed())&&value!==null&&value>0n&&value<=free;};
  const sync=()=>{if(input.value.trim()&&plainNumber(input.value)===null)input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');consent.disabled=!valid();if(!valid())consent.checked=false;input.readOnly=consent.checked;confirm.disabled=!valid()||!consent.checked;};
  input.addEventListener('input',sync);popup.querySelector('[data-max]').onclick=()=>{if(!input.readOnly){input.value=european(unitsText(free));sync();}};consent.onchange=sync;
  confirm.onclick=async()=>{if(!valid()||!consent.checked)return;confirm.disabled=true;try{await api('crypto/trading/delegate-wallet',{accountId:wallet.account_id,amount:typed(),consent:true},crypto.randomUUID());popup.remove();if(delegation===popup)delegation=null;if(onUpdated)onUpdated();else if(root)await mount(root);}catch(e){popup.querySelector('[data-allocation-error]').textContent=e.message;sync();}};
  input.focus();setTimeout(place,0);
 }
 async function changeWalletVisibility(accountId,visible,button){
  if(!isAdmin()||!accountId)return;
  try{
   await api('crypto/wallet/visibility',{accountId,visible},crypto.randomUUID());
   if(button.isConnected&&root)await mount(root);
  }catch(e){if(button.isConnected)error(e,button.closest('article')?.querySelector('[data-wallet-error],[data-security-wallet-error],[data-suspense-error]'));}
 }
 function renderWallets(){
  const host=q('[data-wallets]');if(!host)return;
  host.innerHTML=walletGroups().map(group=>{const w=group.holding,busy=receivingBusy(group),issue=walletIssues.get(group.key),spendable=allocationUnits(w?.available_balance)!==null&&allocationUnits(w?.locked_balance)!==null?allocationUnits(w.available_balance)-allocationUnits(w.locked_balance):0n;return `<article class="crypto-wallet" data-wallet-group="${esc(group.key)}" data-wallet="${esc(w?.account_id||'')}" data-holder="${esc(group.userId)}" data-wallet-scope="${esc(group.scope)}"><div class="crypto-wallet-title">${icon(group.icon)}<div><strong>${esc(group.name)}</strong><span>${esc(group.currency)} · ${group.scope==='CUSTODY'?'Security':'Funding'}</span></div></div>${isAdmin()?`<p class="crypto-holder">${esc(group.holder)}</p>`:''}<label class="crypto-wallet-network">Blockchain<select data-wallet-network aria-label="Blockchain for ${esc(group.name)}">${networkOptions(group)}</select></label><dl><dt>Available</dt><dd>${w?.available_balance==null?'—':fmt(unitsText(spendable))}</dd><dt>Reserved</dt><dd>${w?.locked_balance==null?'—':fmt(w.locked_balance)}</dd></dl><p class="wallet-robot-frozen">Trade allowance: ${tradeAllowance(w)}</p>${w?.wallet_scope==='CUSTODY'&&w.asset_source==='SECURITY'?walletStandards(w,null,w.network):''}<div class="crypto-wallet-actions"><button type="button" data-delegate ${!w?.account_id||w.wallet_scope==='CUSTODY'&&w.asset_source!=='SECURITY'?'disabled':''} aria-label="Allocate ${esc(group.currency)} for robot trading" title="Allocate to trading robot">◈</button><button data-buy="${esc(w?.account_id||'')}" aria-label="Buy ${esc(group.currency)}">⇄</button><button data-receive="${esc(w?.account_id||'')}" aria-label="Receive ${esc(group.currency)}">▦</button>${isAdmin()&&w?.account_id?`<button type="button" data-archive-wallet="${esc(w.account_id)}" aria-label="Remove ${esc(group.currency)} from wallet scroller" title="Remove wallet card">×</button>`:'' }${w&&canSend(w)?`<button data-send="${esc(w.account_id)}" aria-label="Send ${esc(group.currency)}" ${busy?'disabled':''}>↗</button>`:''}</div><p class="form-error" role="alert" data-wallet-error>${issue?.network===group.network?esc(issue.message):''}</p></article>`;}).join('')||(walletListFailed?'':'<button class="crypto-add-card" data-add-asset>＋ Select your first accepted currency</button>');
  host.querySelectorAll('[data-wallet-group]').forEach(card=>{
   const group=walletGroup(card.dataset.walletGroup),chooser=card.querySelector('[data-wallet-network]');chooser.value=group.network;chooser.onchange=()=>chooseNetwork(group.key,chooser.value);
   card.oncontextmenu=e=>{if(e.target.closest('select,input,button'))return;e.preventDefault();if(!card.querySelector('[data-delegate]').disabled)openTradingDelegation(card,walletGroup(group.key)?.holding);};card.querySelector('[data-delegate]').onclick=()=>openTradingDelegation(card,walletGroup(group.key)?.holding);card.querySelector('[data-buy]').onclick=()=>{const w=walletGroup(group.key);if(w)buy(w.holding||{currency_code:w.currency,network:w.network});};card.querySelector('[data-receive]').onclick=()=>receive(group.key);
   const button=card.querySelector('[data-send]');if(button)button.onclick=()=>{const active=walletGroup(group.key);if(!button.disabled&&active?.holding?.account_id===button.dataset.send&&!receivingBusy(active))send(active.holding);};
  });
  host.querySelectorAll('[data-archive-wallet]').forEach(b=>b.onclick=()=>changeWalletVisibility(b.dataset.archiveWallet,false,b));
  host.querySelectorAll('[data-add-asset]').forEach(button=>button.onclick=addAsset);
 }
 // The Suspense wallets, a scroller of their own below the converter (src/crypto-suspense.mjs; the bank owner: "Account holders are
 // SUSPENSE", "A suspense account has not owner", "In suspense are all the same as in the main scroller"): the bank's own, a card for
 // each - each coin's, and any named by hand (its Reference) - over its blockchains, with the bookings it holds ("There is no
 // settlement then we book the common to suspense until we get clearing"): each moved into the client's wallet once cleared (⇥), or
 // taken back to the bank's common when not ("when finally the settlement on NOSTRO not can completed then we take it back", ↩).
 function suspenseGroups(){
  const groups=new Map();
  for(const w of data.cryptosuspense||[]){
   if(w.wallet_visible===false)continue;
   const key=JSON.stringify(['SUSPENSE',w.wallet_id]),asset=(data.cryptocatalogue||[]).find(a=>w.asset_id?a.asset_id===w.asset_id:a.currency_code===w.currency_code);
   if(!groups.has(key))groups.set(key,{key,userId:String(w.user_id),assetId:w.asset_id||asset?.asset_id||w.currency_code,scope:'SUSPENSE',asset,rows:[],currency:w.currency_code,name:w.name||asset?.name||w.currency_code,icon:w,reference:w.reference||''});
   groups.get(key).rows.push(w);
  }
  return [...groups.values()].map(group=>{
   group.networks=[...new Set(group.rows.map(w=>w.network))];
   if(!group.networks.includes(selectedNetworks.get(group.key)))selectedNetworks.set(group.key,group.rows[0].network);
   group.network=selectedNetworks.get(group.key);group.holding=holdingAt(group,group.network);return group;
  });
 }
 const suspenseGroup=key=>suspenseGroups().find(group=>group.key===key);
 // AVISPay PLC's own wallet card for the same coin: a Suspense wallet receives at the bank's address (the wallet scroller's key).
 const fundingKey=group=>JSON.stringify([group.userId,group.assetId,'FUNDING']);
 // A booking: its client and the amount; ⇥ into the client's wallet, ↩ back to the common (one carried over from a client's own
 // Suspense wallet only into the wallet).
 const bookingLine=(b,currency)=>`<li data-booking="${esc(b.bookingId)}"><span>${esc(b.client||'—')}</span><span>${fmt(b.quantity)} ${esc(currency)}</span><button type="button" data-booking-release="${esc(b.bookingId)}" aria-label="Move ${esc(currency)} of ${esc(b.client||'the client')} into the client's wallet">⇥</button>${b.source==='CARRIED'?'':`<button type="button" data-booking-return="${esc(b.bookingId)}" aria-label="Take ${esc(currency)} of ${esc(b.client||'the client')} back to the common account">↩</button>`}</li>`;
 function renderSuspense(){
  const host=q('[data-suspense-wallets]');if(!host)return;
  host.innerHTML=suspenseGroups().map(group=>{const w=group.holding,free=allocationUnits(w?.available_balance)!==null&&allocationUnits(w?.locked_balance)!==null?allocationUnits(w.available_balance)-allocationUnits(w.locked_balance):0n,bookings=w?.bookings||[];return `<article class="crypto-wallet" data-suspense-group="${esc(group.key)}" data-wallet-scope="SUSPENSE"><div class="crypto-wallet-title">${icon(group.icon)}<div><strong>${esc(group.name)}</strong><span>${esc(group.currency)} · Suspense</span></div></div><p class="crypto-holder">SUSPENSE${group.reference?' · '+esc(group.reference):''}</p><label class="crypto-wallet-network">Blockchain<select data-suspense-network aria-label="Blockchain for ${esc(group.name)} in suspense">${networkOptions(group)}</select></label><dl><dt>Available</dt><dd>${w?.available_balance==null?'—':fmt(unitsText(free))}</dd><dt>Reserved</dt><dd>${w?.locked_balance==null?'—':fmt(w.locked_balance)}</dd></dl><p class="wallet-robot-frozen">Trade allowance: ${tradeAllowance(w)}</p>${bookings.length?`<ul class="crypto-suspense-bookings" aria-label="Bookings in ${esc(group.currency)}">${bookings.map(b=>bookingLine(b,group.currency)).join('')}</ul>`:''}<div class="crypto-wallet-actions"><button type="button" data-delegate ${w?.account_id?'':'disabled'} aria-label="Allocate ${esc(group.currency)} for robot trading" title="Allocate to trading robot">◈</button><button data-buy aria-label="Buy ${esc(group.currency)}">⇄</button><button data-receive ${walletGroup(fundingKey(group))?'':'disabled'} aria-label="Receive ${esc(group.currency)}">▦</button>${w?.account_id?`<button type="button" data-archive-wallet="${esc(w.account_id)}" aria-label="Remove ${esc(group.currency)} from the Suspense scroller" title="Remove wallet card">×</button><button data-send="${esc(w.account_id)}" aria-label="Send ${esc(group.currency)}">↗</button>`:''}</div><p class="form-error" role="alert" data-suspense-error></p></article>`;}).join('');
  host.querySelectorAll('[data-suspense-group]').forEach(card=>{
   const group=suspenseGroup(card.dataset.suspenseGroup),chooser=card.querySelector('[data-suspense-network]');chooser.value=group.network;
   chooser.onchange=()=>{selectedNetworks.set(group.key,chooser.value);renderSuspense();};
   // The card's standard tools, as the wallet scroller's (the bank owner: "Suspense account are having all the standard tools", "Add
   // standard tools as the minting must have liberty"): allocate to the trading robot, Buy this coin, Receive it at AVISPay PLC's
   // address on the chosen chain, remove the card, Send from AVISPay PLC's address.
   const delegate=card.querySelector('[data-delegate]');
   delegate.onclick=()=>openTradingDelegation(card,suspenseGroup(group.key)?.holding);
   card.oncontextmenu=e=>{if(e.target.closest('select,input,button'))return;e.preventDefault();if(!delegate.disabled)openTradingDelegation(card,suspenseGroup(group.key)?.holding);};
   card.querySelector('[data-buy]').onclick=()=>{const active=suspenseGroup(group.key);if(active)buy({currency_code:active.currency,network:active.network,suspenseWallet:active.reference?active.holding?.wallet_id:''});};
   card.querySelector('[data-receive]').onclick=()=>{const active=suspenseGroup(group.key),key=active&&fundingKey(active);if(key&&walletGroup(key)){if(walletGroup(key).networks.includes(active.network))selectedNetworks.set(key,active.network);receive(key);}};
   const archive=card.querySelector('[data-archive-wallet]');if(archive)archive.onclick=()=>changeWalletVisibility(archive.dataset.archiveWallet,false,archive);
   const sender=card.querySelector('[data-send]');if(sender)sender.onclick=()=>{const active=suspenseGroup(group.key);if(active?.holding?.account_id===sender.dataset.send)send(active.holding);};
   card.querySelectorAll('[data-booking-release]').forEach(button=>button.onclick=()=>releaseBooking(button,card,suspenseGroup(group.key)));
   card.querySelectorAll('[data-booking-return]').forEach(button=>button.onclick=()=>booked(button,card,'crypto/suspense/return',{bookingId:button.dataset.bookingReturn}));
  });
 }
 // A booking moved or taken back by the administrator; the Suspense row and the wallets read again.
 async function booked(button,card,path,body){
  if(button.disabled)return;card.querySelectorAll('[data-booking] button').forEach(b=>b.disabled=true);
  try{await api(path,body,crypto.randomUUID());if(root)await mount(root);}
  catch(e){if(card.isConnected){error(e,card.querySelector('[data-suspense-error]'));card.querySelectorAll('[data-booking] button').forEach(b=>b.disabled=false);}}
 }
 // ⇥: into the wallet of the account holder it was booked for; booked by a transfer's name alone, into the one the administrator
 // names.
 function releaseBooking(button,card,group){
  const bookingId=button.dataset.bookingRelease,b=(group?.holding?.bookings||[]).find(x=>x.bookingId===bookingId);if(!b)return;
  if(b.clientUserId)return booked(button,card,'crypto/suspense/release',{bookingId});
  form('Into the client\'s wallet',select('userId','Account holder',(data.customers||[]).map(u=>[u.user_id,u.full_name]),'required'),(v,k)=>api('crypto/suspense/release',{bookingId,userId:v.userId},k),'Move');
 }
 // "＋ Add currency" on the Suspense row (the bank owner: "We should a reference field adding for manually a name"): a Suspense wallet
 // for an accepted coin, its name typed in the Reference field.
 function addSuspense(){
  const accepted=data.cryptocatalogue.filter(a=>eligibleNetworks(a).length);
  form('Add currency',select('assetId','Currency',accepted.map(a=>[a.asset_id,a.name+' · '+a.currency_code]),'required')+field('reference','Reference','text','maxlength="80" autocomplete="off" required'),
   (v,k)=>api('crypto/suspense/wallets',{assetId:v.assetId,reference:v.reference},k),'Add');
 }
 async function ensureWallet(key,network){
  const group=walletGroup(key);if(!group)return null;const existing=holdingAt(group,network);if(existing?.address_id||group.scope!=='FUNDING')return existing;
  const jobKey=JSON.stringify([group.userId,group.assetId]),version=lifecycle,who=actorKey;let job=activationJobs.get(jobKey);
  if(!job){job=(async()=>{await api('crypto/activate',{userId:group.userId,assetId:group.assetId},crypto.randomUUID());if(!currentContext(version,who))return;const serial=++walletRead,received=await api('views/cryptowallets');if(currentContext(version,who)&&serial>=walletApplied){data.cryptowallets=received.rows||[];walletApplied=serial;renderWallets();}})();activationJobs.set(jobKey,job);}
  try{await job;}finally{if(activationJobs.get(jobKey)===job)activationJobs.delete(jobKey);}
  if(!currentContext(version,who))return null;
  const active=walletGroup(key),holding=active&&holdingAt(active,network);if(!holding?.address_id)throw new Error('Could not load the selected blockchain wallet.');return holding;
 }
 async function chooseNetwork(key,network){
  const group=walletGroup(key);if(!group?.networks.includes(network))return;
  const version=(selectionVersions.get(key)||0)+1,context=lifecycle,who=actorKey;selectionVersions.set(key,version);selectedNetworks.set(key,network);walletIssues.delete(key);renderWallets();
  if(receiveState?.key===key)return loadReceive(receiveState);
  try{await ensureWallet(key,network);}catch(e){if(currentContext(context,who)&&selectionVersions.get(key)===version&&selectedNetworks.get(key)===network)walletIssues.set(key,{network,message:e.message});}
  if(currentContext(context,who)&&selectionVersions.get(key)===version)renderWallets();
 }
 async function form(title,html,submit,label='Save'){
  const el=modal(title,`<form><div class="crypto-form-grid">${html}</div><p class="form-error" role="alert"></p><div class="dialog-actions"><button type="button" data-cancel>Cancel</button><button class="primary" type="submit">${esc(label)}</button></div></form>`),f=el.querySelector('form');el.querySelector('[data-cancel]').onclick=()=>el.close();let busy=false;f.onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;const b=f.querySelector('[type=submit]');b.disabled=true;const key=crypto.randomUUID();try{const v=Object.fromEntries(new FormData(f));for(const x of f.querySelectorAll('[data-figure]'))if(x.name in v)v[x.name]=plainNumber(v[x.name])??v[x.name];await submit(v,key);el.close();if(root)await mount(root);}catch(e){error(e,f.querySelector('.form-error'));}finally{busy=false;b.disabled=false;}};return f;
 }
 async function mount(target){clearTimeout(issuancePoll);stopOptic?.();stopOptic=null;rollingConverter?.close();rollingConverter=null;allowanceScroller?.close();allowanceScroller=null;delegation?.remove();delegation=null;const who=actor();if(actorKey!==who||root&&root!==target){lifecycle++;receiveState=null;delegation?.remove();delegation=null;dialog?.close();dialog=null;selectedNetworks.clear();activationJobs.clear();walletIssues.clear();selectionVersions.clear();data={};}actorKey=who;root=target;const serial=++epoch,context=lifecycle,walletSerial=++walletRead,catalogueSerial=++catalogueRead;const names=['cryptocatalogue','cryptowallets','walletdelegations','cryptosecurities','cryptonetworks',...(isAdmin()?['cryptosuspense','cryptorobots','customers','securitypositions','treasurypositions','portfoliosecuritywallets']:[])];
  target.innerHTML='<div class="crypto-loading" role="status">Loading your wallets…</div>';
  // Market data can arrive independently while the operator uses the wallets.
  const marketRead=api('views/cryptomarkets').then(({rows})=>({rows}),error=>({error}));
  const reads=await Promise.allSettled(names.map(name=>api('views/'+name)));
  if(serial!==epoch||root!==target||!currentContext(context,who))return;
  const previous=data;
  const failures=new Map();
  data={cryptomarkets:[]};
  reads.forEach((result,index)=>{
   const view=names[index];
   if(result.status==='fulfilled'){data[view]=result.value.rows;return;}
   data[view]=[];
   failures.set(view,result.reason);
   console.error('CRYPTO_VIEW_READ_FAILED',view,result.reason.code||result.reason.name,result.reason.requestId||'');
  });
  if(walletSerial<walletApplied){data.cryptowallets=previous.cryptowallets||[];failures.delete('cryptowallets');}
  else walletApplied=walletSerial;
  if(catalogueSerial<catalogueApplied){data.cryptocatalogue=previous.cryptocatalogue||[];failures.delete('cryptocatalogue');}
  else catalogueApplied=catalogueSerial;
  walletListFailed=failures.has('cryptowallets');
  assetOptionError=failures.get('cryptocatalogue')||failures.get('cryptonetworks')||failures.get('customers');
  const firstError=(...views)=>esc(views.map(view=>failures.get(view)).find(Boolean)?.message||'');
  target.innerHTML=`
   <section class="crypto-section" id="crypto-wallet-desk"><div class="crypto-section-heading"><div><span class="crypto-section-number">I</span><h2>Payment & exchange wallets</h2></div><div class="crypto-inline-actions"><button type="button" data-refresh>Refresh</button><button class="primary" data-add-asset aria-label="Add accepted currency">＋ Add currency</button></div></div><p class="form-error" role="alert" data-crypto-error>${firstError('cryptowallets')}</p><div class="crypto-scroller" aria-label="Currency wallets" data-wallets></div><div class="crypto-inline-actions"><button data-purchase>Purchase crypto</button>${isAdmin()?basketPolicyFields:''}<button data-sell>Convert to FIAT</button></div></section>

   <section class="crypto-section crypto-trading-desk" id="crypto-trading-desk" aria-label="AVISPay high-speed trading platform">
    <p class="form-error" role="alert" data-trading-read-error>${firstError('cryptorobots','walletdelegations')}</p><div data-trading-allowances></div><div class="crypto-trading-console" data-trading-panel></div>
    ${isAdmin()?'<details class="crypto-connectors"><summary>Registered rolling settlement channels</summary><div class="crypto-inline-actions"><button data-channel>＋ Trading channel</button></div><div class="crypto-robot-channels">'+data.cryptorobots.filter(r=>r.mode==='REAL').map(r=>'<article><strong>'+esc(r.name)+'</strong><p>'+esc(r.chain_channel)+' · '+esc(r.settlement_asset)+'</p>'+details([['Security quantity',fmt(r.security_amount)],['Gross settlement',fmt(r.gross_value)],['State',r.state]])+'<div class="crypto-inline-actions">'+[['LOCK','Lock margin'],['APPROVE','Approve settlement'],['ROLL','Review next trade'],['BATCH','Review parallel batch'],['CLOSE','Close channel'],['RELEASE','Release margin']].map(([a,t])=>'<button data-chain-action="'+a+'" data-card="'+esc(r.card_id)+'" data-channel-id="'+esc(r.channel_id)+'">'+t+'</button>').join('')+'</div></article>').join('')+'</div></details>':''}
   </section>
   ${legacyInactive()&&isAdmin()?`<section class="crypto-section" id="crypto-rolling-desk"><div class="crypto-section-heading"><div><span class="crypto-section-number">III</span><h2>Rolling-token converter</h2></div></div><p class="form-error" role="alert" data-securities-read-error>${firstError('cryptosecurities','portfoliosecuritywallets','securitypositions','treasurypositions')}</p><div data-institution-wallet hidden><strong>AVISPay PLC · Institutional Solana wallet</strong><br><code></code></div><div class="crypto-scroller" role="list" aria-label="Security wallets" data-security-wallets></div><div data-rolling-converter></div></section>`:''}
   ${legacyInactive()?'':`<section class="crypto-section" id="crypto-security-desk"><div class="crypto-section-heading"><div><span class="crypto-section-number">III</span><h2>Stock → Blockchain asset converter</h2></div><span>Security register · tokenisation · custody</span></div>
    <p class="form-error" role="alert" data-securities-read-error>${firstError('cryptosecurities','portfoliosecuritywallets','securitypositions','treasurypositions')}</p>${isAdmin()?'<div data-institution-wallet hidden><strong>AVISPay PLC · Institutional Solana wallet</strong><br><code></code></div>':''}<div class="crypto-scroller" role="list" aria-label="Security wallets" data-security-wallets></div><div data-security-detail></div></section>`}
   ${isAdmin()?`<section class="crypto-section" id="crypto-suspense-desk"><div class="crypto-section-heading"><div><h2>Suspense wallets</h2></div><button class="primary" data-add-suspense aria-label="Add a Suspense wallet">＋ Add currency</button></div><p class="form-error" role="alert" data-suspense-read-error>${firstError('cryptosuspense')}</p><div class="crypto-scroller" aria-label="Suspense wallets" data-suspense-wallets></div></section>`:''}
   <section class="crypto-section" id="crypto-market-desk"><div class="crypto-section-heading"><div><span class="crypto-section-number">IV</span><h2>Market performance</h2></div><select aria-label="Market selection" data-market-filter><option value="top">Top 100 currencies</option><option value="performance">Top 10 performers</option></select></div><p class="form-error" role="alert" data-market-read-error></p><div class="crypto-scroller" data-markets></div><p class="crypto-source">Market data: CoinGecko · observation time shown per currency</p></section>
   ${isAdmin()?`<section class="crypto-section"><div class="crypto-section-heading"><div><span class="crypto-section-number">V</span><h2>Accepted currencies & blockchains</h2></div><button data-market-refresh>Refresh market prices</button></div><p class="form-error" role="alert" data-catalogue-error>${firstError('cryptocatalogue','cryptonetworks')}</p><div class="crypto-admin-filter"><input type="search" data-catalogue-search aria-label="Search accepted currencies" placeholder="Search ${data.cryptocatalogue.length} currencies"><span>Green switches enable customer selection on that blockchain.</span></div><div class="crypto-catalogue" data-catalogue></div><details class="crypto-connectors"><summary>Blockchain API connections</summary><div>${data.cryptonetworks.map(n=>`<p><strong>${esc(n.name)}</strong> · ${esc(n.kind)} <button data-probe="${esc(n.code)}">Check API</button><span data-probe-result="${esc(n.code)}"></span></p>`).join('')}</div></details></section>`:''}`;
  q('[data-refresh]').onclick=()=>mount(target);target.querySelectorAll('[data-add-asset]').forEach(b=>b.onclick=addAsset);q('[data-purchase]').onclick=()=>buy(null);q('[data-add-suspense]')?.addEventListener('click',addSuspense);if(isAdmin())void mountBasketPolicy(target,api,registerOffer);q('[data-sell]').onclick=sell;
  renderWallets();syncReceiveOptions();renderSecurityWallets();renderSuspense();
  // Back from Stripe's card page (src/crypto-basket.mjs returns here, its cancel link with card=cancelled), or a purchase asked
  // for from another page: its window.
  const page=target.ownerDocument.defaultView,query=new URLSearchParams(page.location.search),returned=query.get('crypto_purchase');
  if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(returned||'')){page.history.replaceState(null,'',page.location.pathname+page.location.hash);purchaseAsked=false;buy(null,returned,query.get('card')==='cancelled');}
  else if(purchaseAsked){purchaseAsked=false;buy(null);}
  if(legacyInactive()&&isAdmin())rollingConverter=mountRollingConverterAdmin({host:q('[data-rolling-converter]'),api,onWalletAction:portfolioWalletAction,isCurrent:()=>isAdmin()&&serial===epoch&&currentContext(context,who)});
  q('[data-market-filter]').onchange=markets;markets();if(isAdmin()){q('[data-channel]').onclick=channel;q('[data-catalogue-search]').oninput=catalogue;catalogue();q('[data-market-refresh]').onclick=async e=>{
   const button=e.currentTarget,issue=q('[data-market-read-error]');
   button.disabled=true;issue.textContent='';
   try{await api('crypto/markets/refresh',{});if(button.isConnected&&currentContext(context,who))await mount(target);}
   catch(e){if(button.isConnected)error(e,issue);}
   finally{button.disabled=false;}
  };target.querySelectorAll('[data-probe]').forEach(b=>b.onclick=async()=>{b.disabled=true;const el=target.querySelector(`[data-probe-result="${b.dataset.probe}"]`);try{const r=await api('crypto/check-network',{network:b.dataset.probe});el.textContent=' · Connected · '+new Date(r.checkedAt).toLocaleTimeString();}catch(e){el.textContent=' · '+e.message;}finally{b.disabled=false;}});}
  allowanceScroller=mountWalletTradingScroller({api,host:q('[data-trading-allowances]'),isCurrent:()=>serial===epoch&&currentContext(context,who)});
  if(isAdmin())void mountTradingPanel({api,host:q('[data-trading-panel]'),form,refresh:()=>mount(target),isAdmin:()=>isAdmin()&&serial===epoch&&currentContext(context,who)}).then(()=>{if(serial!==epoch||!currentContext(context,who))return;const panel=q('.trading-advanced');if(panel){panel.open=advancedExpanded;panel.addEventListener('toggle',()=>{if(panel.isConnected&&serial===epoch)advancedExpanded=panel.open;});}}).catch(e=>{if(serial===epoch&&currentContext(context,who))error(e,q('[data-trading-read-error]'));});
  const marketPaint=marketRead.then(result=>{
   if(serial!==epoch||!currentContext(context,who))return;
   if(result.error){
    console.error('CRYPTO_VIEW_READ_FAILED','cryptomarkets',result.error.code||result.error.name,result.error.requestId||'');
    error(result.error,q('[data-market-read-error]'));
    return;
   }
   data.cryptomarkets=result.rows;markets();
  });
  const institutionPanel=q('[data-institution-wallet]');
  if(institutionPanel&&securityCards().length)void api('crypto/institutional-solana-wallet').then(wallet=>{
   if(!currentContext(context,who)||!institutionPanel.isConnected||!wallet?.address)return;
   institutionPanel.querySelector('code').textContent=wallet.address;institutionPanel.hidden=false;
  }).catch(error=>console.error('INSTITUTION_SOLANA_RECEIVER_READ',error.code||error.name));
  bindChain(target);if(legacyInactive()){await marketPaint;return;}if(selected&&securityCards().some(s=>s.card_id===selected))await showSecurity(selected);else if(securityCards()[0]?.portfolioCard)await showSecurity(securityCards()[0].card_id);else if(data.cryptosecurities.some(s=>s.symbol==='aAVISP'))await showSecurity(data.cryptosecurities.find(s=>s.symbol==='aAVISP').card_id);else if(data.cryptosecurities.find(s=>s.mode==='REAL'))await showSecurity(data.cryptosecurities.find(s=>s.mode==='REAL').card_id);
  await marketPaint;
 }
 async function addAsset(){const accepted=data.cryptocatalogue.filter(a=>eligibleNetworks(a).length);const holder=isAdmin()?select('userId','Account holder',data.customers.map(u=>[u.user_id,u.full_name]),'required'):'';
  const f=await form('Add accepted currency',holder+select('assetId','Currency',accepted.map(a=>[a.asset_id,a.name+' · '+a.currency_code]),'required')+'<div class="crypto-included-networks"><span>Included blockchains</span><p data-included-networks>Select a currency.</p></div>',(v,k)=>api('crypto/activate',{assetId:v.assetId,userId:isAdmin()?v.userId:identity().customerUserId},k),'Activate currency');
  if(assetOptionError)error(assetOptionError,f.querySelector('.form-error'));
  f.elements.assetId.onchange=()=>{const a=accepted.find(a=>a.asset_id===f.elements.assetId.value);f.querySelector('[data-included-networks]').textContent=a?eligibleNetworks(a).map(n=>networkName(n.network)).join(' · '):'Select a currency.';};
  const native=f.elements.assetId,label=native.closest('label');label.classList.add('currency-native-control');
  const picker=document.createElement('details');picker.className='currency-icon-picker';picker.innerHTML='<summary aria-label="Select currency"><span data-currency-choice>Select currency</span></summary><div class="currency-icon-options"><input type="search" aria-label="Search currencies" placeholder="Search currency name or code"><div role="listbox" aria-label="Currencies with icons">'+accepted.map(a=>'<button type="button" role="option" aria-selected="false" data-currency-option="'+esc(a.asset_id)+'">'+icon(a)+'<span><strong>'+esc(a.name)+'</strong><small>'+esc(a.currency_code)+'</small></span></button>').join('')+'</div></div>';label.after(picker);
  const sync=native.onchange;native.onchange=()=>{sync();const a=accepted.find(a=>a.asset_id===native.value);picker.querySelector('[data-currency-choice]').innerHTML=a?icon(a)+'<span>'+esc(a.name)+' · '+esc(a.currency_code)+'</span>':'Select currency';picker.querySelectorAll('[data-currency-option]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.currencyOption===native.value)));};
  picker.querySelectorAll('[data-currency-option]').forEach(b=>b.onclick=()=>{native.value=b.dataset.currencyOption;native.onchange();picker.open=false;});
  picker.querySelector('input').oninput=e=>{const term=e.target.value.trim().toLowerCase();picker.querySelectorAll('[data-currency-option]').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(term));};
 }
 // The Withdraw window (the bank owner's CRYPTO_PLATFORM_Section.pdf, the sending-out cards; "the existing must be deleted"):
 // Payment data, Beneficiary, Amount, then the Verification code - "normally the google authenticator or the email code" - that
 // AVIS checks for that withdrawal alone before the bank sends it (src/crypto-withdrawals.mjs). A refusal is said here, in words.
 async function portfolioWalletAction(action,info,onUpdated){
  const version=lifecycle,who=actorKey,active=()=>currentContext(version,who)&&isAdmin(),panel=q('[data-rolling-converter]');
  if(action==='edit'){
   const {openPortfolioRegister}=await import('./portfolio-register.mjs');
   if(active())await openPortfolioRegister({api,modal,positionId:info.positionId,bookingId:info.bookingId||'',isCurrent:active,onSaved:()=>{dialog?.close();onUpdated();}});
   return;
  }
  if(action==='create'){
   const el=modal('Create Solana receiving wallet','<p>Create the receiving wallet for the selected portfolio holder?</p><button type="button" data-create>Create wallet</button><p role="alert"></p>');
   el.querySelector('[data-create]').onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{await api('crypto/rolling-converter/wallet/'+info.asset,{action:'create'},crypto.randomUUID());if(active()&&el.open){el.close();onUpdated();}}catch(err){error(err,el.querySelector('[role=alert]'));button.disabled=false;}};
   return;
  }
  if(action==='receive'&&!info.accountId){
   const receiver=info.wallets?.[0];
   if(!receiver)throw Error('Register the Solana receiving wallet for this holding.');
   return receiveSecurityWallet({name:info.name||'Solana security',user_id:info.userId,network:'SOLANA',wallet_address_id:receiver.id,wallet_public_address:receiver.address});
  }
  const [wallets,consents]=await Promise.all([api('views/cryptowallets'),api('views/walletdelegations')]);
  if(!active())return;
  const wallet=wallets.rows.find(w=>w.account_id===info.accountId&&String(w.user_id)===info.userId&&w.network==='SOLANA'&&w.wallet_scope==='CUSTODY'&&w.currency_code===info.recordId&&w.asset_id==='rolling:'+info.recordId&&w.asset_source==='SECURITY');
  if(!wallet)throw Error('Book this token to its Solana wallet first.');
  data.cryptowallets=wallets.rows;data.walletdelegations=consents.rows;
  async function refresh(){
   onUpdated();
   const result=await Promise.allSettled([api('views/cryptowallets'),api('views/walletdelegations')]);
   if(!active())return;
   if(result[0].status==='fulfilled')data.cryptowallets=result[0].value.rows;
   if(result[1].status==='fulfilled')data.walletdelegations=result[1].value.rows;
   renderWallets();void allowanceScroller?.refresh?.();
  }
  if(action==='send'){send(wallet,true);dialog?.addEventListener('close',refresh,{once:true});}
  else if(action==='allowance')openTradingDelegation(panel,wallet,refresh);
  else if(action==='buy')buy(wallet);
  else if(action==='receive'){
   const group=walletGroups().find(g=>g.rows.some(row=>row.account_id===wallet.account_id));
   if(group)return receive(group.key);
   return receiveSecurityWallet({name:wallet.name,user_id:wallet.user_id,network:'SOLANA',wallet_address_id:wallet.address_id,wallet_public_address:wallet.public_address});
  }else if(action==='hide'||action==='restore'){
   const visible=action==='restore',label=visible?'Restore wallet card':'Remove wallet card';
   const el=modal(label,'<p>'+esc(wallet.name)+'</p><button type="button" data-visibility>'+label+'</button><p class="form-error" role="alert"></p>');
   el.querySelector('[data-visibility]').onclick=async event=>{
    const button=event.currentTarget;button.disabled=true;
    try{await api('crypto/wallet/visibility',{accountId:wallet.account_id,visible},crypto.randomUUID());if(active()&&el.open){el.close();await refresh();}}
    catch(err){if(el.open){error(err,el.querySelector('[role=alert]'));button.disabled=false;}}
   };
  }
 }
 function send(holding,fixed=false){
  const group=[...walletGroups(),...suspenseGroups()].find(g=>g.rows.some(r=>r.account_id===holding.account_id)),choices=(fixed?[holding]:(group?.rows||[holding])).filter(r=>r.account_id);
  let chosen=holding,step=0,review=null,busy=false,sent=false,confirmKey='';
  const steps=['Payment data','Beneficiary','Amount','Verification code'];
  const balances='<dl class="crypto-withdraw-balances"><dt>Available balance</dt><dd data-withdraw-available></dd><dt>Current balance</dt><dd data-withdraw-current></dd></dl>';
  const el=modal('Withdraw '+(holding.currency_code||''),`<form class="crypto-withdraw" data-withdraw="${esc(holding.account_id)}" novalidate><ol class="crypto-withdraw-steps">${steps.map((s,i)=>`<li data-withdraw-step="${i}"><span>${i+1}</span>${esc(s)}</li>`).join('')}</ol>
   <section data-withdraw-panel><p class="crypto-withdraw-coin">${icon(holding)}<strong>${esc(holding.currency_code)}</strong><span>${esc(holding.name||'')}</span></p>${balances}<label>Network<select data-withdraw-network aria-label="Network">${choices.map(r=>`<option value="${esc(r.account_id)}">${esc(networkName(r.network))}</option>`).join('')}</select></label></section>
   <section data-withdraw-panel hidden><label>Beneficiary’s wallet address<input data-withdraw-address autocomplete="off" spellcheck="false" maxlength="256" aria-label="Beneficiary’s wallet address"></label></section>
   <section data-withdraw-panel hidden>${balances}<label>Amount<span class="crypto-withdraw-unit"><input data-withdraw-amount inputmode="decimal" pattern="${EUROPEAN_PATTERN}" autocomplete="off" maxlength="49" aria-label="Amount"><span>${esc(holding.currency_code)}</span></span></label></section>
   <section data-withdraw-panel hidden><dl class="crypto-withdraw-summary" data-withdraw-summary></dl><label data-withdraw-code-field><span data-withdraw-code-label>Verification code</span><input data-withdraw-code inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="Verification code"></label><p role="status" data-withdraw-status></p></section>
   <p class="form-error" role="alert" data-withdraw-error></p>
   <div class="crypto-inline-actions crypto-withdraw-actions"><button type="button" data-withdraw-back>Back</button><button type="button" data-withdraw-resend hidden>Send a new code</button><button type="submit" class="primary" data-withdraw-next>Next</button></div></form>`);
  const at=s=>el.querySelector(s),panels=[...el.querySelectorAll('[data-withdraw-panel]')],slot=at('[data-withdraw-error]'),next=at('[data-withdraw-next]');
  const spendable=r=>{const a=allocationUnits(r.available_balance),l=allocationUnits(r.locked_balance);return a!==null&&l!==null?unitsText(a-l):null;};
  function paint(){
   panels.forEach((p,i)=>p.hidden=i!==step);
   el.querySelectorAll('[data-withdraw-step]').forEach((li,i)=>{li.classList.toggle('current',i===step);li.classList.toggle('done',i<step||sent);if(i===step)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');});
   el.querySelectorAll('[data-withdraw-available]').forEach(d=>d.textContent=fmt(spendable(chosen))+' '+chosen.currency_code);
   el.querySelectorAll('[data-withdraw-current]').forEach(d=>d.textContent=fmt(chosen.available_balance)+' '+chosen.currency_code);
   at('[data-withdraw-back]').hidden=step===0||sent;next.hidden=sent;next.textContent=step===2?'Send code':step===3?'Withdraw':'Next';
   if(!sent)panels[step].querySelector('input,select')?.focus({preventScroll:true});
  }
  function summary(r){
   const amount=allocationUnits(r.amount),fee=r.fee==null?null:allocationUnits(r.fee);
   const total=fee!==null&&amount!==null&&r.feeCurrency===r.currency?fmt(unitsText(amount+fee))+' '+r.currency:fmt(r.amount)+' '+r.currency+(r.fee!=null?' + max '+fmt(r.fee)+' '+r.feeCurrency:'');
   at('[data-withdraw-summary]').innerHTML=`<dt>Amount</dt><dd>${esc(fmt(r.amount))} ${esc(r.currency)}</dd><dt>Network</dt><dd>${esc(networkName(r.network))}</dd><dt>To</dt><dd><code>${esc(r.address)}</code></dd><dt>Fee</dt><dd>${esc(r.fee!=null?'max '+fmt(r.fee)+' '+r.feeCurrency:'—')}</dd><dt>Total</dt><dd>${esc(total)}</dd>`;
  }
  // A reviewed withdrawal left without its code (Back, ×) is closed again; nothing of it was booked.
  const cancelReview=()=>{if(!review||sent)return;const id=review.requestId;review=null;void api('payments/cancel',{requestId:id},crypto.randomUUID()).catch(()=>{});};
  el.addEventListener('close',cancelReview);
  // The bank owner, on "Sign in to the bank through AVIS to withdraw.": "Normally here comes the google anthenticator ... Needs the
  // same as i have already registered not an second code". That authenticator is registered at AVIS, which checks its code only
  // for a browser it signed in for the bank - and the bank's own sign-in brings none. On that refusal the window asks AVIS for the
  // sign-in by itself, in a window of its own (/access/window, src/workstation-admission.mjs), keeps the withdrawal as it stands
  // and takes the refused step again once that window has closed. Refused again, or a browser that lets no window open: the
  // refusal is said as before, and the next click opens the window.
  let avisWindow=null,afterAvis=false,askAvis=false,codeAsked=false;
  function signInAtAvis(again){
   const opened=window.open('/access/window','avisBankSignIn','popup=yes,width=520,height=760');
   if(!opened)return false;
   avisWindow=opened;busy=true;next.disabled=true;slot.textContent='';
   const watch=setInterval(()=>{
    if(!opened.closed&&el.isConnected)return;
    clearInterval(watch);avisWindow=null;
    if(!el.isConnected){if(!opened.closed)opened.close();return;}
    busy=false;next.disabled=false;afterAvis=true;again();
   },400);
   return true;
  }
  function avisRefusal(err,again){
   if(err?.code!=='CRYPTO_WITHDRAW_SIGN_IN')return false;
   if(!afterAvis&&signInAtAvis(again))return true;
   afterAvis=false;askAvis=true;return false;
  }
  async function askCode(){
   busy=true;slot.textContent='';at('[data-withdraw-status]').textContent='';
   try{
    const r=await api('crypto/withdraw/code',{requestId:review.requestId});if(!el.isConnected)return;
    codeAsked=true;
    at('[data-withdraw-code-label]').textContent=r.method==='authenticator'?'Google Authenticator code':'Email code';
    at('[data-withdraw-status]').textContent=r.method==='email'?'A code was sent to your email.':'';at('[data-withdraw-resend]').hidden=r.method!=='email';
   }catch(e){if(el.isConnected&&!avisRefusal(e,()=>void askCode()))error(e,slot);}finally{if(!avisWindow){busy=false;afterAvis=false;}}
  }
  const chooser=at('[data-withdraw-network]');chooser.value=holding.account_id;chooser.onchange=()=>{chosen=choices.find(r=>r.account_id===chooser.value)||chosen;paint();};
  at('[data-withdraw-back]').onclick=()=>{if(busy)return;slot.textContent='';if(step===3)cancelReview();step=Math.max(0,step-1);paint();};
  at('[data-withdraw-resend]').onclick=()=>{if(!busy&&review)void askCode();};
  const withdrawal=at('[data-withdraw]'),resubmit=()=>withdrawal.requestSubmit();
  withdrawal.onsubmit=async e=>{
   e.preventDefault();if(busy||sent)return;slot.textContent='';
   if(step===0){step=1;paint();return;}
   if(step===1){if(!at('[data-withdraw-address]').value.trim()){slot.textContent='Enter the beneficiary’s wallet address.';return;}step=2;paint();return;}
   if(step===2){
    const amount=figureValue(at('[data-withdraw-amount]'))||'';
    if(!/^\d{1,30}(\.\d{1,18})?$/.test(amount)||!/[1-9]/.test(amount)){slot.textContent='Enter the amount to withdraw.';return;}
    if(askAvis){askAvis=false;if(signInAtAvis(resubmit))return;}
    busy=true;next.disabled=true;
    try{
     const r=await api('crypto/withdraw/review',{cryptoAccount:chosen.account_id,address:at('[data-withdraw-address]').value.trim(),amount},crypto.randomUUID());
     if(!el.isConnected)return;
     review=r;codeAsked=false;confirmKey=crypto.randomUUID();summary(r);at('[data-withdraw-code]').value='';step=3;paint();busy=false;await askCode();
    }catch(err){if(el.isConnected&&!avisRefusal(err,resubmit))error(err,slot);}finally{if(!avisWindow){busy=false;next.disabled=false;afterAvis=false;}}
    return;
   }
   // A reviewed withdrawal whose code AVIS was not asked for, its sign-in still owed: the click opens that sign-in, then asks.
   if(askAvis&&!codeAsked){askAvis=false;if(!signInAtAvis(()=>void askCode()))void askCode();return;}
   const code=at('[data-withdraw-code]').value.trim();
   if(!/^\d{6}$/.test(code)){slot.textContent='Enter the six-digit code.';return;}
   if(askAvis){askAvis=false;if(signInAtAvis(resubmit))return;}
   busy=true;next.disabled=true;
   try{
    const r=await api('crypto/withdraw/confirm',{requestId:review.requestId,code},confirmKey);if(!el.isConnected)return;
    sent=true;at('[data-withdraw-code-field]').hidden=true;at('[data-withdraw-resend]').hidden=true;
    at('[data-withdraw-status]').textContent=r.tx_hash?(r.chain_status==='CONFIRMED'?'Withdrawal confirmed · ':r.chain_status==='FAILED'?'Withdrawal failed · ':'Awaiting confirmation · ')+r.tx_hash:(r.mode||r.delivery_mode)==='MANUAL'?'Withdrawal recorded · Administration sends it':'Withdrawal sent';
    paint();
    try{const fresh=await api('views/cryptowallets');data.cryptowallets=fresh.rows||[];renderWallets();}catch{}
   }catch(err){if(el.isConnected&&!avisRefusal(err,resubmit))error(err,slot);}finally{if(!avisWindow){busy=false;next.disabled=false;afterAvis=false;}}
  };
  paint();
 }
 // The Purchase window (the bank owner's CRYPTO_PLATFORM_Section.pdf: a wallet card's icon to "Purchase a Crypto with Fiat or
 // exchange with other Crypto") in four steps, as the Withdraw window - not the AVIS.Land checkout page. The bank owner: "This is
 // showing up the checkout in a full web page that is a totally bug. Must be as shown in the pdf example in 4 different horizontal
 // scroller steps". It runs the bank's own purchase (src/crypto-basket.mjs): its price and treasury quote, then payment from an
 // AVISPay account or a crypto wallet, on Stripe's own card page (which returns here, migration 068), or by transfer.
 // returned: the order a card payment came back for (?crypto_purchase=), shown at Pay until its payment is confirmed;
 // cancelled: it came back by Stripe's cancel link unpaid, so the window offers Stripe's page again or a new purchase.
 function buy(holding,returned,cancelled=false){
  const destination=holding?.wallet_scope==='CUSTODY'&&holding.network==='SOLANA'&&holding.asset_id==='rolling:'+holding.currency_code?holding.account_id:null;
  const steps=['Currency','Payment method','Quote','Pay'];
  let step=returned?3:0,busy=false,token=null,state=null,order=null,requestKey=crypto.randomUUID(),priceRead=0,priceTimer=null,pollTimer=null,pick=holding?.suspenseWallet||'';
  const el=modal('Purchase crypto',`<form class="crypto-withdraw crypto-purchase" data-purchase-window novalidate><ol class="crypto-withdraw-steps">${steps.map((s,i)=>`<li data-purchase-step="${i}"><span>${i+1}</span>${esc(s)}</li>`).join('')}</ol>
   <section data-purchase-panel><label>Currency and blockchain<select data-purchase-asset aria-label="Currency and blockchain"></select></label>
    <label data-purchase-suspense-field hidden>Suspense wallet<select data-purchase-suspense aria-label="Suspense wallet"></select></label>
    <div class="crypto-purchase-amount"><label>Quantity<input data-purchase-quantity inputmode="decimal" pattern="${EUROPEAN_PATTERN}" autocomplete="off" maxlength="37" aria-label="Quantity"></label><label>Amount<input data-purchase-budget inputmode="decimal" pattern="${EUROPEAN_PATTERN}" autocomplete="off" maxlength="25" aria-label="Amount to pay"></label><label>Pay in<select data-purchase-fiat aria-label="Pay in">${['EUR','USD','GBP','CHF'].map(f=>`<option>${f}</option>`).join('')}</select></label></div>
    <p class="crypto-purchase-price" data-purchase-price></p></section>
   <section data-purchase-panel hidden><fieldset class="crypto-purchase-methods"><legend>Payment method</legend>${purchaseMethods.map(([value,label],i)=>`<label><input type="radio" name="purchase-method" value="${value}"${i?'':' checked'}>${esc(label)}</label>`).join('')}</fieldset>
    <label data-purchase-wallet-field hidden>Pay from wallet<select data-purchase-wallet aria-label="Pay from wallet"></select></label>
    <label data-purchase-account-field hidden>Pay from account<select data-purchase-account aria-label="Pay from account"></select></label></section>
   <section data-purchase-panel hidden><dl class="crypto-withdraw-summary" data-purchase-summary></dl><p role="status" data-purchase-quote></p></section>
   <section data-purchase-panel hidden><dl class="crypto-withdraw-summary" data-purchase-pay></dl><p role="status" data-purchase-status></p></section>
   <p class="form-error" role="alert" data-purchase-error></p>
   <div class="crypto-inline-actions crypto-withdraw-actions"><button type="button" data-purchase-back>Back</button><button type="button" data-purchase-refresh hidden>Refresh quote</button><button type="submit" class="primary" data-purchase-next>Next</button></div></form>`);
  const at=s=>el.querySelector(s),panels=[...el.querySelectorAll('[data-purchase-panel]')],slot=at('[data-purchase-error]'),next=at('[data-purchase-next]');
  const asset=at('[data-purchase-asset]'),quantity=at('[data-purchase-quantity]'),budget=at('[data-purchase-budget]'),fiat=at('[data-purchase-fiat]'),wallet=at('[data-purchase-wallet]'),account=at('[data-purchase-account]'),suspense=at('[data-purchase-suspense]');
  const method=()=>el.querySelector('input[name=purchase-method]:checked')?.value||'ACCOUNT',selected=()=>state?.assets?.[(asset.value===''?-1:Number(asset.value))];
  // The live unit rate (fiat per coin), kept so the card calculates between the money paid and the coin quantity (the bank owner:
  // "the calculator of the actual change rate ... we are purchased in counter value monies and not crypto"). Typing the Amount fills
  // the Quantity, and typing the Quantity fills the Amount.
  let rate=0,syncing=false;
  const num=v=>{const p=plainNumber(v);return p==null?NaN:Number(p);};
  const money=()=>{const m=num(budget.value);return Number.isFinite(m)&&m>0?String(m):'';};
  function fromQuantity(){if(!rate||syncing)return;const q=num(quantity.value);syncing=true;budget.value=Number.isFinite(q)&&q>0?european((q*rate).toFixed(2)):'';syncing=false;}
  function fromBudget(){if(!rate||syncing)return;const m=num(budget.value);syncing=true;quantity.value=Number.isFinite(m)&&m>0?european((m/rate).toFixed(8).replace(/0+$/,'').replace(/\.$/,'')):'';syncing=false;}
  const amount=n=>european(String(n??'').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')),valid=v=>/^\d{1,18}(\.\d{1,18})?$/.test(v)&&/[1-9]/.test(v),typed=()=>plainNumber(quantity.value)??'';
  const option=(value,text)=>{const o=document.createElement('option');o.value=value;o.textContent=text;return o;};
  const holdings=()=>{const a=selected();return (state?.wallets||[]).filter(w=>w.asset!==a?.asset||w.network!==a?.network);};
  const rows=(target,list)=>{target.innerHTML=list.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');};
  const status=r=>r.status==='PAID'?'Payment received · '+amount(r.quantity)+' '+r.asset+' credited to your wallet.':r.status==='AWAITING_TRANSFER'?'Send the exact amount with this reference by '+new Date(r.expiresAt).toLocaleString()+'.'
   :['CARD_OPEN','RESERVED','PROCESSING'].includes(r.status)?'Awaiting card payment confirmation.':r.status==='REVIEW'?'This payment is in review.':r.status==='SOURCING'?'Treasury quote requested.'
   :['EXPIRED','FAILED'].includes(r.status)?'Request a fresh quote.':r.status==='QUOTED'?'Quote valid until '+new Date(r.expiresAt).toLocaleTimeString()+'.':'';
  // Back by Stripe's cancel link unpaid: Stripe's page of the same order once more (retry), or a new purchase (again).
  const again=()=>Boolean(returned&&cancelled&&order&&!['PAID','PROCESSING','REVIEW'].includes(order.status)),retry=()=>again()&&['RESERVED','CARD_OPEN'].includes(order.status);
  const stripePage=url=>{const target=new URL(url);if(target.origin!=='https://checkout.stripe.com')throw new Error('The card payment could not be opened.');el.ownerDocument.defaultView.location.assign(target.href);};
  // The purchase session's own calls, as the AVIS.Land checkout makes them (/api/basket-bridge); its token stays in this window.
  async function bridge(action,body={}){
   let response,answer;
   try{response=await fetch('/api/basket-bridge/'+action,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});}
   catch{throw new Error('Could not reach the banking service.');}
   try{answer=await response.json();}catch{throw new Error('Could not read the banking response.');}
   if(!response.ok)throw Object.assign(new Error(answer?.message||'Please try this action again.'),answer);
   return answer;
  }
  function summary(target){
   const r=order;rows(target,[['Purchase',amount(r.quantity)+' '+r.asset+' · '+networkName(r.network)],['Asset amount',r.principal?r.fiat+' '+european(r.principal):'—'],
    ['Fees (gas and commission)',r.fee?r.fiat+' '+european(r.fee):'—'],...(r.pay?[['From your wallet',amount(r.pay.quantity)+' '+r.pay.asset+' · '+networkName(r.pay.network)]]:[]),['Total',r.total?r.fiat+' '+european(r.total):'—']]);
  }
  function showPay(){
   const r=order;if(!r)return;
   if(r.status==='AWAITING_TRANSFER'&&r.transfer)rows(at('[data-purchase-pay]'),[['Beneficiary',r.transfer.beneficiary],['IBAN',r.transfer.account],['BIC',r.transfer.bic],['Reference',r.id.replaceAll('-','').toUpperCase()],['Amount',r.fiat+' '+european(r.total)]]);
   else summary(at('[data-purchase-pay]'));
   at('[data-purchase-status]').textContent=retry()?'Card payment not completed.':status(r);
  }
  function paint(){
   const s=order?.status;
   panels.forEach((p,i)=>p.hidden=i!==step);
   el.querySelectorAll('[data-purchase-step]').forEach((li,i)=>{li.classList.toggle('current',i===step);li.classList.toggle('done',i<step||s==='PAID');if(i===step)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');});
   at('[data-purchase-back]').hidden=step===0||!again()&&(Boolean(returned)||step===3&&s!=='QUOTED');at('[data-purchase-refresh]').hidden=step!==2;
   next.hidden=step===3&&s!=='QUOTED'&&!retry();next.disabled=busy||step===0&&!selected()||step===2&&s!=='QUOTED';
   next.textContent=step===2?'Pay':step===3?purchasePay[order?.method]||'Pay':'Next';
  }
  function fields(){
   if(!state)return;
   for(const input of el.querySelectorAll('input[name=purchase-method]')){
    const m=input.value,open=m==='CARD'?(state.cardCurrencies||[]).includes(fiat.value):m==='CRYPTO'?holdings().length>0
     :m==='WIRE'||m==='INTERBANK'?(state.transferMethods||[]).some(r=>r.method===m&&r.fiat===fiat.value):true;
    input.disabled=!open;input.closest('label').hidden=!open;if(!open&&input.checked)el.querySelector('input[value=ACCOUNT]').checked=true;
   }
   const list=holdings(),previous=wallet.value;
   wallet.replaceChildren(...list.map(w=>option(w.id,w.asset+' · '+networkName(w.network)+' · '+amount(w.available))));
   if(list.some(w=>w.id===previous))wallet.value=previous;
   at('[data-purchase-wallet-field]').hidden=method()!=='CRYPTO';
   // The bank's own Purchase window pays from a back-office account (the bank owner: "the selector from where to pay must be in the
   // back office the common, the suspense or any account that belongs to treasury"); the payment is held in Suspense until the NOSTRO
   // clearing. Only the bank window is sent these accounts; a customer's window never is.
   const payAccounts=(state.payFromAccounts||[]).filter(a=>a.currency===fiat.value),prevAccount=account.value;
   account.replaceChildren(...payAccounts.map(a=>option(a.id,a.label+' · '+amount(a.available)+' '+a.currency)));
   if(payAccounts.some(a=>a.id===prevAccount))account.value=prevAccount;
   at('[data-purchase-account-field]').hidden=!(method()==='ACCOUNT'&&payAccounts.length);
   // The bank's own Purchase window (the bank owner: "The FinTerminal '+ Wallet' and the Purchase window list these wallets"): the
   // Suspense wallet the coins are booked into - the coin's own (SUSPENSE), or one named by hand.
   const named=(state.suspenseWallets||[]).filter(w=>w.asset===selected()?.asset&&w.reference);
   suspense.replaceChildren(option('','SUSPENSE'),...named.map(w=>option(w.id,w.reference)));suspense.value=named.some(w=>w.id===pick)?pick:'';
   at('[data-purchase-suspense-field]').hidden=!(state.suspenseWallets||[]).length;
  }
  async function price(){
   const a=selected(),serial=++priceRead,input=typed();if(!a)return;
   try{
    const p=await bridge('price',{asset:a.asset,network:a.network,fiat:fiat.value,method:method(),...(valid(input)?{quantity:input}:{}),...(money()?{budget:money()}:{})});
    if(serial!==priceRead||!el.isConnected)return;
    // The live unit rate drives the Amount/Quantity calculator; the field the operator is not typing in is kept in step.
    rate=Number(p.rate)||0;if(document.activeElement===budget)fromBudget();else fromQuantity();
    // The price's source stays inside the bank. The bank owner: "Remove MetaMask text as this is internally". Six significant
    // digits: 1 Swiss franc in euros reads 1.06383, not 1.06382978723; the quote names the exact amount. The estimate names the fee
    // and the gas it includes (the bank owner: "make sure the fees and gas is paid").
    at('[data-purchase-price]').textContent=Number(p.rate).toLocaleString('de-DE',{maximumSignificantDigits:6})+' '+p.fiat+' / '+p.asset+' · '+new Date(p.observedAt).toLocaleTimeString()+(p.preview?' · Estimate '+p.fiat+' '+european(p.preview.total)+' · incl. fee and gas '+p.fiat+' '+european(p.preview.fee):'');
   }catch(err){if(serial===priceRead&&el.isConnected)at('[data-purchase-price]').textContent=err.code==='METAMASK_PRICE'?'Live price refresh pending.':'';}
  }
  // A treasury request (SOURCING) is asked again under its own key until it is priced; a quote is renewed under a new one.
  async function quote(fresh){
   const a=selected();if(!a)return;if(fresh&&order?.status!=='SOURCING')requestKey=crypto.randomUUID();
   busy=true;paint();
   try{
    const r=await bridge('quote',{asset:a.asset,network:a.network,quantity:typed(),fiat:fiat.value,method:method(),requestKey,...(method()==='CRYPTO'?{walletId:wallet.value}:{}),...(suspense.value?{suspenseWallet:suspense.value}:{})});
    if(!el.isConnected)return;order=r;summary(at('[data-purchase-summary]'));at('[data-purchase-quote]').textContent=status(r);
   }catch(err){if(el.isConnected)error(err,slot);}finally{busy=false;if(el.isConnected)paint();}
  }
  // Paid, the coins wait in a Suspense wallet: the wallets and, for the bank, the Suspense row read again.
  const refreshWallets=async()=>{try{const [fresh,held]=await Promise.all([api('views/cryptowallets'),isAdmin()?api('views/cryptosuspense'):{rows:[]}]);data.cryptowallets=fresh.rows||[];data.cryptosuspense=held.rows||[];renderWallets();renderSuspense();}catch{}};
  async function pay(){
   busy=true;paint();
   try{
    if(order.method==='ACCOUNT'||order.method==='CRYPTO'){
     const r=await api('crypto/basket/confirm',{id:order.id,total:order.total,...(order.pay?{quantity:order.pay.quantity,walletId:order.pay.walletId}:{}),...(order.method==='ACCOUNT'&&account.value?{sourceAccountId:account.value}:{})});
     if(!el.isConnected)return;order={...order,status:r.status};showPay();if(r.status==='PAID'){notice?.('Purchase completed');await refreshWallets();}
     return;
    }
    if(order.method==='CARD'){
     const r=await bridge('card',{id:order.id});if(!el.isConnected)return;
     if(r.checkoutUrl)return stripePage(r.checkoutUrl);
     if(!r.status)throw new Error('The card payment could not be opened.');
     order={...order,status:r.status};showPay();return;
    }
    const r=await bridge('transfer',{id:order.id});if(!el.isConnected)return;order=r;showPay();
   }catch(err){if(el.isConnected)error(err,slot);}finally{busy=false;if(el.isConnected)paint();}
  }
  // Stripe's page of the same order once more (src/crypto-basket.mjs cardForBuyer); one Stripe has completed meanwhile is booked.
  async function reopen(){
   busy=true;paint();
   try{
    const r=await api('crypto/basket/card',{id:order.id});if(!el.isConnected)return;if(r.checkoutUrl)return stripePage(r.checkoutUrl);
    order={...order,status:r.status};showPay();if(r.status==='PAID')await refreshWallets();
   }catch(err){if(el.isConnected)error(err,slot);}finally{busy=false;if(el.isConnected)paint();}
  }
  // Back from Stripe's card page: the bank books the payment on Stripe's notice; the window shows it once it is booked.
  async function track(id,tries=0){
   try{
    const r=await api('crypto/basket/orders/'+encodeURIComponent(id));if(!el.isConnected)return;order=r;showPay();paint();
    if(!cancelled&&['CARD_OPEN','RESERVED','PROCESSING'].includes(r.status)&&tries<20)pollTimer=setTimeout(()=>void track(id,tries+1),3000);
    else if(r.status==='PAID')await refreshWallets();
   }catch(err){if(el.isConnected)error(err,slot);}
  }
  async function load(){
   busy=true;paint();
   try{
    token=(await api('crypto/basket/start',{window:true,...(destination?{destinationAccount:destination}:{})})).token;state=await bridge('state');if(!el.isConnected)return;
    if(destination){state.assets=(state.assets||[]).filter(a=>a.asset===holding.currency_code&&a.network===holding.network);asset.disabled=true;}
    if(!state.assets?.length){slot.textContent=destination?'No purchase is registered for this security.':'No currencies are enabled for purchase.';return;}
    asset.replaceChildren(...state.assets.map((a,i)=>option(String(i),a.name+' ('+a.asset+') · '+networkName(a.network))));
    const index=holding?state.assets.findIndex(a=>a.asset===holding.currency_code&&a.network===holding.network):-1;if(index>=0)asset.value=String(index);
    fields();void price();
   }catch(err){if(el.isConnected)error(err,slot);}finally{busy=false;if(el.isConnected)paint();}
  }
  const changed=()=>{order=null;requestKey=crypto.randomUUID();fields();void price();};
  asset.onchange=changed;fiat.onchange=changed;el.querySelectorAll('input[name=purchase-method]').forEach(input=>input.onchange=changed);
  wallet.onchange=()=>{order=null;requestKey=crypto.randomUUID();};
  suspense.onchange=()=>{pick=suspense.value;order=null;requestKey=crypto.randomUUID();};
  quantity.oninput=()=>{order=null;requestKey=crypto.randomUUID();fromQuantity();clearTimeout(priceTimer);priceTimer=setTimeout(()=>void price(),350);};
  // Typing the Amount (counter-value money) fills the Quantity at the live rate, and the quote is refreshed (the bank owner buys in
  // money, not in coin quantity).
  budget.oninput=()=>{order=null;requestKey=crypto.randomUUID();fromBudget();clearTimeout(priceTimer);priceTimer=setTimeout(()=>void price(),350);};
  el.addEventListener('close',()=>{clearTimeout(priceTimer);clearTimeout(pollTimer);});
  at('[data-purchase-back]').onclick=()=>{if(busy)return;slot.textContent='';
   if(returned){returned=null;cancelled=false;order=null;step=0;requestKey=crypto.randomUUID();clearTimeout(pollTimer);void load();return;}
   step=Math.max(0,step-1);fields();paint();};
  at('[data-purchase-refresh]').onclick=()=>{if(busy)return;slot.textContent='';void quote(true);};
  at('[data-purchase-window]').onsubmit=async e=>{
   e.preventDefault();if(busy)return;slot.textContent='';
   if(step===0){if(!state)return;if(!valid(figureValue(quantity)||'')){slot.textContent='Enter the quantity to purchase.';return;}step=1;fields();paint();return;}
   if(step===1){if(method()==='CRYPTO'&&!wallet.value){slot.textContent='Choose the wallet to pay from.';return;}step=2;paint();await quote(false);return;}
   if(step===2){if(order?.status!=='QUOTED')return;step=3;showPay();paint();return;}
   if(order?.status==='QUOTED')await pay();else if(retry())await reopen();
  };
  paint();
  if(returned)void track(returned);else void load();
 }
 function receive(key,mode='receive'){
  const group=walletGroup(key);if(!group)return;
  if(receiveState?.key===key&&receiveState.mode===mode&&dialog===receiveState.el&&dialog.isConnected)return receiveState.network===group.network&&(receiveState.loading||receiveState.ready)?receiveState.pending:loadReceive(receiveState);
  const el=modal((mode==='activity'?'Wallet activity · ':'Receive ')+group.currency,`<div class="crypto-receive"><label>Blockchain<select name="network" data-receive-network aria-label="Blockchain">${networkOptions(group)}</select></label><div class="crypto-receive-content" data-receive-details></div>${mode==='receive'?'<div class="crypto-inline-actions"><button type="button" data-receive-details-open>Transaction details</button></div>':''}</div>`),state={key,el,mode,request:0,network:null,loading:false,ready:false};receiveState=state;
  const chooser=el.querySelector('[data-receive-network]');chooser.onchange=()=>chooseNetwork(key,chooser.value);const details=el.querySelector('[data-receive-details-open]');if(details)details.onclick=()=>receive(key,'activity');return loadReceive(state);
 }
 function loadReceive(state){
  const group=walletGroup(state.key);if(!group)return;
  const network=group.network,request=++state.request,context=lifecycle,who=actorKey,el=state.el,content=el.querySelector('[data-receive-details]'),chooser=el.querySelector('[data-receive-network]');
  state.network=network;state.loading=true;state.ready=false;chooser.innerHTML=networkOptions(group);chooser.value=network;content.innerHTML=state.mode==='activity'?'':'<p role="status">Loading receiving address…</p>';renderWallets();
  const current=()=>currentContext(context,who)&&receiveState===state&&dialog===el&&el.isConnected&&state.request===request&&selectedNetworks.get(state.key)===network;
  state.pending=(async()=>{try{
   const activity=state.mode==='activity';
   const holding=activity?holdingAt(group,network):await ensureWallet(state.key,network);
   if(!current())return;
   if(!holding?.address_id)throw new Error('Could not load the selected blockchain wallet.');
   if(!activity){
    const w=await api('crypto/wallet',{addressId:holding.address_id});
    if(!current())return;
    if(String(w.address_id)!==String(holding.address_id)||w.network!==network)throw new Error('The receiving address does not match the selected blockchain wallet.');
    content.innerHTML=`<img class="crypto-qr" src="${esc(w.qr)}" alt="Receiving address QR code"><code>${esc(w.public_address)}</code>${w.destination_tag!=null?`<p>Destination tag: ${esc(w.destination_tag)}</p>`:''}<div class="crypto-inline-actions"><button data-copy>Copy address</button><button data-share aria-label="Share" title="Share receiving address">↗</button></div><p role="status" data-copy-status></p><p class="form-error" role="alert" data-receive-error></p>`;
    const issue=content.querySelector('[data-receive-error]');
   content.querySelector('[data-copy]').onclick=async()=>{if(!current())return;try{await navigator.clipboard.writeText(w.public_address);if(current())content.querySelector('[data-copy-status]').textContent='Address copied.';}catch(e){if(current())error(e,issue);}};
   content.querySelector('[data-share]').onclick=async()=>{if(!current())return;try{const text=holding.currency_code+' · '+w.network+'\n'+w.public_address+(w.destination_tag!=null?'\nTag: '+w.destination_tag:'');if(navigator.share)await navigator.share({title:'AVISPay receiving wallet',text});else{await navigator.clipboard.writeText(text);if(current())content.querySelector('[data-copy-status]').textContent='Wallet details copied for sharing.';}}catch(e){if(current()&&e.name!=='AbortError')error(e,issue);}};
    state.ready=true;
    return;
   }
   const allowDeposit=network==='ETHEREUM'&&['FUNDING','CUSTODY'].includes(holding.wallet_scope);
   content.innerHTML=`<button type="button" data-chain-balance>Read blockchain balance</button><p role="status" data-balance-result></p><p class="form-error" role="alert" data-activity-error></p>${allowDeposit?`<form data-deposit-form><h3>Confirm an incoming transfer</h3>${field('txHash','Transaction hash','text','required pattern="0x[a-fA-F0-9]{64}" minlength="66" maxlength="66" autocomplete="off" spellcheck="false"')}<p class="form-error" role="alert" data-deposit-error></p><button class="primary" type="submit">Check incoming transfer</button><p role="status" data-deposit-result></p></form>`:''}`;
   state.ready=true;
   const issue=content.querySelector('[data-activity-error]');
   const balanceButton=content.querySelector('[data-chain-balance]');balanceButton.onclick=async()=>{if(!current()||balanceButton.disabled)return;balanceButton.disabled=true;try{const r=await api('crypto/balance',{addressId:holding.address_id,assetId:holding.asset_id});if(current())content.querySelector('[data-balance-result]').textContent='Blockchain: '+fmt(r.balance)+' '+holding.currency_code+' · '+new Date(r.observedAt).toLocaleString();}catch(e){if(current())error(e,issue);}finally{if(current())balanceButton.disabled=false;}};
   const deposit=content.querySelector('[data-deposit-form]');if(deposit){let busy=false,lastHash,lastKey;deposit.onsubmit=async e=>{e.preventDefault();if(!current()||busy)return;const txHash=deposit.elements.txHash.value.trim(),button=deposit.querySelector('[type=submit]'),message=deposit.querySelector('[data-deposit-result]'),depositIssue=deposit.querySelector('[data-deposit-error]');if(txHash!==lastHash){lastHash=txHash;lastKey=crypto.randomUUID();}busy=true;button.disabled=true;depositIssue.textContent='';message.textContent='Checking the transaction receipt…';try{const r=await api('crypto/deposits/reconcile',{accountId:holding.account_id,addressId:holding.address_id,txHash},lastKey);if(current()){if(r.status==='CONFIRMED')message.textContent='Received '+fmt(r.amount)+' '+r.currency+' · '+r.txHash;else if(r.status==='MANAGED')message.textContent='This transfer is tracked by its AVISPay payment receipt.';else message.textContent='Confirmations: '+(r.confirmations||0)+' / 12'+(r.finalized?'':' · Awaiting blockchain finalization');}if(r.status==='CONFIRMED'&&currentContext(context,who))await mount(root);}catch(e){if(current()){message.textContent='';error(e,depositIssue);}}finally{busy=false;if(current())button.disabled=false;}};}
  }catch(e){if(current()){content.innerHTML='<p class="form-error" role="alert" data-receive-error></p>';error(e,content.querySelector('[data-receive-error]'));}}
  finally{if(current()){state.loading=false;renderWallets();}}
  })();return state.pending;
 }
 // The bank owner, on the rolling desk: "Remove the duplicated converter". That desk has no detail block any more, so a tapped
 // wallet card opens no "Asset contents & conversion" with a second orb above the converter; the converter itself shows a
 // holding's booking, mint and signature.
 async function showSecurity(id){
  if(!root||!q('[data-security-detail]'))return;clearTimeout(issuancePoll);stopOptic?.();stopOptic=null;selected=id;const request=++securityRead,serial=epoch,context=lifecycle,who=actorKey;
  renderSecurityWallets();q('[data-security-detail]').innerHTML='<article class="security-detail"><p role="status">Loading security wallet…</p><p class="form-error" role="alert" data-security-error></p></article>';
  const current=()=>request===securityRead&&serial===epoch&&selected===id&&currentContext(context,who);
  try{
   const known=securityCards().find(s=>s.card_id===id);
   const s=known?.portfolioCard?known:await api('crypto/securities/'+id);if(!current())return;
   if(!s||s.card_id!==id)throw new Error('Could not load the selected security wallet.');
   const row=data.cryptosecurities.find(c=>c.card_id===id);if(row)Object.assign(row,s);
   renderSecurityWallets();
   const source=s.sourceHolding,slot=securitySlot(s),title=securityTitle(s);
   const d=source?{...s.dossier,assetType:source.assetType,isin:source.isin,cusip:source.cusip,currency:source.currency,assetValue:source.assetValue,issuedVolume:source.quantity,faceValue:source.price,collateralHouseRef:source.reference,source:source.source}:
    s.mode==='DEMO'?{assetType:slot?null:s.dossier?.assetType}:s.dossier||{};
   const percent=value=>value==null?'—':value/100+'%';
   q('[data-security-detail]').innerHTML=`<article class="security-detail"><div class="crypto-section-heading"><h3>${esc(title)} · Asset contents & conversion</h3><span class="crypto-badge">${s.symbol==='aAVISP'?'Portfolio-linked security':slot?'Security wallet':esc(s.network||'Security')}</span></div><div class="security-conversion"><div><p class="eyebrow">SOURCE ASSET</p>${details([['Asset name',source?.name||(slot?'—':s.name)],['Security',d.assetType],['ISIN',d.isin],['CUSIP',d.cusip],['Asset value',d.assetValue==null?'—':fmt(d.assetValue)+' '+(d.currency||'')],['Issued volume',fmt(d.issuedVolume)],[d.assetType==='STOCK'?'Value per share':'Value per unit',d.faceValue==null?'—':fmt(d.faceValue)+' '+(d.currency||'')],['Custody reference',d.collateralHouseRef],['Source',d.source]])}</div><div class="conversion-code-column"><canvas class="security-trade-optic" width="560" height="480" tabindex="0" role="img" aria-label="Rolling trade loop" title="Drag to rotate · Arrow keys to rotate · Home to reset"></canvas><span data-optic-status role="status" hidden></span><button type="button" data-optic-pause aria-pressed="false">Pause motion</button></div><div><p class="eyebrow">ROLLING TRADE-LOOP SECURITY</p>${details([['Token',slot?'—':s.symbol],[s.state==='BOOKED'?'Token volume':'Tokens to issue',s.portfolioCard||s.mode==='REAL'?fmt(s.token_quantity):'—'],['Margin haircut',percent(d.marginHaircutBps)],['Trading fee',percent(d.tradingFeeBps)],['Blockchain',s.network],['Contract address',s.contract_address],['Conversion code',s.conversion_code],['Wallet booking',s.journal_id]])}</div></div><div class="crypto-inline-actions">${isAdmin()&&!legacyInactive()&&s.state!=='BOOKED'?'<button class="primary" data-real-prepare>'+((source?.bookingId&&!source.positionId)?'Register source holding':s.portfolioCard||s.symbol==='aAVISP'?'Convert Portfolio security':'Select Portfolio security')+'</button>':''}${s.wallet_address_id&&s.state==='BOOKED'?'<button type="button" data-security-receive-detail>Receive security</button>':isAdmin()&&!legacyInactive()&&s.mode==='REAL'&&s.network&&s.network!=='SOLANA'?'<button type="button" data-security-wallet>Create security receiving wallet</button>':''}${isAdmin()&&!slot&&(!s.portfolioCard||s.legacyCardId)?'<button data-contract-package>Download contract & dossier</button>':''}</div><p class="form-error" role="alert" data-security-error></p>${s.actions?.length?`<div class="crypto-action-history"><h4>Contract transactions</h4>${s.actions.map(a=>`<p><strong>${esc(a.action_type)}</strong> · ${esc(a.status)} ${a.tx_hash?`<code>${esc(a.tx_hash)}</code>`:''}${['SIGNED','SUBMITTED'].includes(a.status)?` <button data-confirm-action="${a.action_id}">Check receipt</button>`:''}</p>`).join('')}</div>`:''}${s.sourceSpecification?`<p class="crypto-source">Contract source: ${esc(s.sourceSpecification)}</p>`:''}</article>`;
   stopOptic=mountSecurityOptic(q('.security-trade-optic'));
   if(s.issuanceStatus)q('.security-trade-optic').dispatchEvent(new root.ownerDocument.defaultView.CustomEvent('security-optic-state',{detail:{state:s.issuanceStatus==='SIGNED'?'finalizing':s.issuanceStatus==='BOOKED'?'booked':'idle'}}));
   if(s.issuanceStatus==='SIGNED'){
    const checkReceipt=async()=>{
     if(!current())return;
     try{
      const result=await api('views/portfoliosecuritywallets');if(!current())return;
      const route=result.rows.find(row=>'position:'+row.position_id+(row.recordId?':'+row.recordId:'')===id);
      if(route?.status!=='SIGNED'){await mount(root);return;}
     }catch(e){if(current())error(e,q('[data-security-error]'));}
     if(current())issuancePoll=setTimeout(checkReceipt,4500);
    };
    issuancePoll=setTimeout(checkReceipt,4500);
   }
   if(q('[data-real-prepare]'))q('[data-real-prepare]').onclick=()=>prepareReal(s);
   if(q('[data-security-wallet]'))q('[data-security-wallet]').onclick=()=>createSecurityReceivingWallet(s);
   if(q('[data-security-receive-detail]'))q('[data-security-receive-detail]').onclick=()=>receiveSecurityWallet(s);
   if(q('[data-contract-package]'))q('[data-contract-package]').onclick=async()=>{try{const p=await api('crypto/securities/package',{cardId:s.legacyCardId||id});if(!current())return;const blob=new Blob([JSON.stringify(p,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=s.symbol+'-rolling-contract.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){if(current())error(e,q('[data-security-error]'));}};
   bindChain(q('[data-security-detail]'));q('[data-security-detail]').querySelectorAll('[data-confirm-action]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const r=await api('crypto/actions/confirm',{actionId:b.dataset.confirmAction});if(!current())return;if(r.status!=='CONFIRMED'&&r.status!=='FAILED')notice('Confirmations: '+r.confirmations+' / 12');await mount(root);}catch(e){if(current())error(e,q('[data-security-error]'));}finally{if(b.isConnected)b.disabled=false;}});
  }catch(e){if(current())error(e,q('[data-security-error]'));}
 }
 async function registerSource(s){
  if(legacyInactive())return;
  const context=lifecycle,who=actorKey,current=()=>currentContext(context,who)&&selected===s.card_id;
  try{await openTreasurySource({api,modal,bookingId:s.sourceHolding.bookingId,isCurrent:current,onRegistered:async()=>{if(current()){await mount(root);if(current())await showSecurity(s.card_id);}}});}
  catch(e){if(current())error(e,q('[data-security-error]'));}
 }
 async function prepareReal(s){
  if(legacyInactive())return;
  if(s.sourceHolding?.bookingId&&!s.sourceHolding.positionId)return registerSource(s);
  const source=securitySource(s);
  const positions=data.securitypositions.filter(p=>p.account_role==='INSTITUTION'&&(!s.user_id||String(p.user_id)===String(s.user_id))&&!['crypto','token'].includes(p.kind));
  const bound=positions.find(p=>p.position_id===(source?.positionId||s.position_id))||positions.find(p=>source?.bookingId&&p.treasury_booking_id===source.bookingId);
  const el=modal('Prepare '+securityTitle(s)+' conversion',(bound?details([['Registered security holding',bound.name]]):select('positionId','Registered security holding',positions.map(p=>[p.position_id,p.name])))+
   '<dl class="crypto-details"><dt>Source security quantity</dt><dd data-source-quantity></dd><dt>Blockchain</dt><dd>Solana</dd><dt>Tokens to issue</dt><dd>1</dd><dt>Solana receiving wallet</dt><dd data-conversion-address></dd></dl><div class="dialog-actions"><button type="button" data-cancel>Cancel</button><a class="primary" data-converter-link hidden>Continue to Solana converter</a></div><p class="form-error" role="alert"></p>');
  const selectSource=el.querySelector('[name=positionId]'),link=el.querySelector('[data-converter-link]');let version=0;
  async function sync(){
   const serial=++version,p=bound||positions.find(row=>row.position_id===selectSource?.value);link.hidden=true;link.removeAttribute('href');
   el.querySelector('[data-source-quantity]').textContent=fmt(p?.available_quantity??p?.quantity);
   const address=el.querySelector('[data-conversion-address]');
   address.textContent='—';el.querySelector('[role=alert]').textContent='';
   if(!p)return;
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('AVISPay Portfolio position v1:'+p.position_id.toLowerCase()));
   if(serial!==version||!el.isConnected)return;
   const key='portfolio:'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
   link.href='https://bank.avispay.online/?portfolioHolding='+encodeURIComponent(key)+'#wallets';link.hidden=false;
   try{
    const receiver=await api('portfolio/solana-receiver/'+p.position_id);
    if(serial===version&&el.isConnected&&receiver?.network==='SOLANA')address.textContent=receiver.address||'—';
   }catch(e){if(serial===version&&el.isConnected)error(e,el.querySelector('[role=alert]'));}
  }
  el.querySelector('[data-cancel]').onclick=()=>el.close();
  if(selectSource)selectSource.onchange=sync;
  await sync();
 }

 async function channel(){await form('Configure rolling trade channel',select('cardId','Security wallet',data.cryptosecurities.map(s=>[s.card_id,s.name+(s.mode==='DEMO'?' · Demo':'')]),'required')+field('channel','Channel number','number','min="1" required')+select('settlementAsset','Settlement currency',[['AG','AG'],['AGi','AGi']],'required')+field('securityAmount','Security quantity per channel','text','required '+FIGURE_FIELD)+field('grossValue','Gross settlement per trade','text','required '+FIGURE_FIELD),(v,k)=>api('crypto/robot/channels',v,k));}
 function bindChain(target){target?.querySelectorAll('[data-chain-action]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{if(legacyInactive()&&['HUB','DEPLOY','CAP','MINT'].includes(b.dataset.chainAction))return;const r=await api('crypto/actions/review',{cardId:b.dataset.card,action:b.dataset.chainAction,channelId:b.dataset.channelId,cycles:1});const el=modal('Review '+r.action.toLowerCase()+' transaction',details([['Blockchain',r.instruction.chainId],['From wallet',r.instruction.from],['Contract',r.instruction.to||'New contract'],['Maximum network fee',r.instruction.feeMaximum+' '+r.instruction.nativeCurrency]])+'<p class="form-error" role="alert"></p><div class="dialog-actions"><button data-cancel>Close</button><button class="primary" data-submit>Sign & submit</button></div>');let submitted=false,signing=false;el.addEventListener('close',()=>{if(!submitted&&!signing)void api('crypto/actions/cancel',{actionId:r.id}).catch(()=>{});},{once:true});el.querySelector('[data-cancel]').onclick=()=>el.close();el.querySelector('[data-submit]').onclick=async e=>{e.currentTarget.disabled=true;signing=true;try{await api('crypto/actions/submit',{actionId:r.id,reviewHash:r.reviewHash});submitted=true;el.close();await mount(root);}catch(e){error(e,el.querySelector('.form-error'));el.querySelector('[data-submit]').disabled=false;}finally{signing=false;}};}catch(e){if(b.isConnected)error(e,b.closest('#crypto-trading-desk')?q('[data-trading-read-error]'):q('[data-security-error]'));}finally{b.disabled=false;}});}
 function markets(){
  const mode=q('[data-market-filter]').value;
  let rows=data.cryptomarkets.filter(a=>a.market_rank&&a.market_data.usd!==null&&a.market_data.usd!==undefined);
  rows=mode==='performance'?rows.filter(a=>marketChange(a.market_data.change24h)!==null).sort((a,b)=>marketChange(b.market_data.change24h)-marketChange(a.market_data.change24h)).slice(0,10):rows.sort((a,b)=>a.market_rank-b.market_rank).slice(0,100);
  q('[data-markets]').innerHTML=rows.map(a=>{
   const m=a.market_data,c=marketChange(m.change24h),direction=c===null?'unknown':c>0?'up':c<0?'down':'flat';
   return `<article class="crypto-market"><div>${icon(a)}<strong>${esc(a.currency_code)}</strong><span class="market-arrow ${direction}" aria-label="${c===null?'24-hour change not reported':direction}">${c===null?'—':direction==='up'?'↑':direction==='down'?'↓':'→'}</span></div>${details([['USD',fmt(m.usd)],['EUR',fmt(m.eur)],['CHF',fmt(m.chf)]])}<span class="market-change ${direction}">${c===null?'—':(c>0?'+':'')+c.toFixed(2).replace('.',',')+'%'}</span><small>${m.observedAt?esc(new Date(m.observedAt).toLocaleString()):''}</small></article>`;
  }).join('');
 }
 function catalogue(){const query=q('[data-catalogue-search]').value.toLowerCase(),rows=data.cryptocatalogue.filter(a=>(a.name+' '+a.currency_code).toLowerCase().includes(query));q('[data-catalogue]').innerHTML=rows.map(a=>`<article class="crypto-currency-row"><div>${icon(a)}<strong>${esc(a.name)}</strong><span>${esc(a.currency_code)}</span></div><div class="crypto-network-switches">${a.networks.map(n=>`<button role="switch" aria-checked="${n.approved}" class="crypto-switch ${n.approved?'enabled':''}" data-approve="${esc(a.asset_id)}" data-network="${esc(n.network)}" title="${esc(n.contractAddress||'Native currency')}"><span></span>${esc(n.network)}</button>`).join('')||'<span class="crypto-source">No mapped blockchain in this catalogue record</span>'}</div><p class="form-error" role="alert"></p></article>`).join('');q('[data-catalogue]').querySelectorAll('[data-approve]').forEach(b=>b.onclick=async()=>{
  if(b.disabled)return;b.disabled=true;const el=b.closest('article').querySelector('.form-error'),context=lifecycle,who=actorKey;
  try{const approved=b.getAttribute('aria-checked')!=='true';await api('crypto/approve',{assetId:b.dataset.approve,network:b.dataset.network,approved});if(!currentContext(context,who))return;
   const serial=++catalogueRead,result=await api('views/cryptocatalogue');if(!currentContext(context,who)||serial<catalogueApplied)return;data.cryptocatalogue=result.rows||[];catalogueApplied=serial;
   q('[data-catalogue]')?.querySelectorAll('[data-approve]').forEach(button=>{const pair=data.cryptocatalogue.find(a=>a.asset_id===button.dataset.approve)?.networks.find(n=>n.network===button.dataset.network);button.classList.toggle('enabled',!!pair?.approved);button.setAttribute('aria-checked',String(!!pair?.approved));});
   renderWallets();syncReceiveOptions();el.textContent='';
  }catch(e){if(currentContext(context,who))error(e,el);}finally{b.disabled=false;}
 });}
 // A purchase asked for from another page opens its window once the wallets are shown (app.mjs takes the page there).
 function purchase(){if(root?.isConnected&&q('[data-wallets]'))buy(null);else purchaseAsked=true;}
 return {mount,close,purchase};
}
