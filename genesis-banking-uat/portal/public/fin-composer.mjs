import {FIELDS,PACS008,PACS003,COUNTRIES,REPORTING_CODES,blankForm,buildFinMessage,readFinMessage,normalizeForm,newUetr,defaultNostro} from './fin-message.mjs';
import {balance} from './fin-settlement.mjs';
import {european,plainNumber} from './european-number.mjs';
import {openPdfWindow} from './fin-pdf-window.mjs';

// Screen 1 of the FinTerminal (fin-terminal.mjs), the "FIN - ISO 20022 Composer" of the bank owner's specification: the form
// and its XML kept in step both ways (fin-message.mjs), the XML checked against the official schemas on the server
// (src/fin-terminal.mjs), the UETR made here and refused there when another payment or draft has it, and drafts.
const PAUSE=300,LOOK=15000;
// An amount as the message writes one: above zero, at most five decimals.
const amountOf=value=>/^[0-9]{1,13}(\.[0-9]{1,5})?$/.test(value)&&/[1-9]/.test(value);
const whole=form=>Object.fromEntries(FIELDS.map(field=>[field,typeof form?.[field]==='string'?form[field]:'']));
// The accounts a message is booked against (step 3 of the specification's job): the Common or Suspense account, the NOSTRO
// account and the "+" wallet for the converted tokens. Chosen, an account writes what the message says of it; nothing is booked.
const CHOICES=['bookingAccountId','nostroAccountId','tokenWalletId'];
const noChoice=()=>Object.fromEntries(CHOICES.map(name=>[name,'']));
const same=(one,two)=>{const a=normalizeForm(one),b=normalizeForm(two);return FIELDS.every(field=>a[field]===b[field]);};

// onTransacted: a message transacted shows at once in the ledgers and in the Peer Server's stream (fin-terminal.mjs).
export function createFinComposer({root=document,request,view=root.defaultView||globalThis,onTransacted=()=>{},onRefused=()=>{}}){
 const screen=root.querySelector('[data-fin-composer]');if(!screen)return null;
 const $=selector=>screen.querySelector(selector),inputs=[...screen.querySelectorAll('[data-fin-field]')];
 const xml=$('[data-fin-xml]'),verdict=$('[data-fin-xsd]'),problems=$('[data-fin-errors]'),state=$('[data-fin-draft-state]'),list=$('[data-fin-drafts]');
 const listingFilter=$('[data-fin-listing-filter]'),searchInput=$('[data-fin-search]');
 const controls=[...screen.querySelectorAll('.fin-actions button,.fin-actions select,[data-fin-new-uetr],[data-fin-transact]')],choices=[...screen.querySelectorAll('[data-fin-choice]')];
 const turn=$('[data-fin-direction]'),type=$('[data-fin-field="messageType"]'),mandate=$('[data-fin-mandate]'),register=$('[data-fin-register]'),keep=$('[data-fin-save]');
 const transact=$('[data-fin-transact]'),pinBox=$('[data-fin-transact-pins]'),pins=[...screen.querySelectorAll('[data-fin-transact-pin]')];
 // The FIAT Converter and the Bank fee (the bank owner: "missing the button with clear statement for "FIAT Converter" activation and
 // then the wallet selector is active", "install a second row below the selected accounts the live change rate", "bank fees is
 // taken from the amount", and on the Bank Fee: "Her must be set the % fee") - a percentage chosen from 0.05% to 10%, with the money
 // it takes beside it.
 const converterRow=$('[data-fin-converter-row]'),converterSwitch=$('[data-fin-convert-switch]'),walletChoice=$('[data-fin-choice="tokenWalletId"]');
 const rateRow=$('[data-fin-rate]'),feeRow=$('[data-fin-fee-row]'),feeInput=$('[data-fin-fee]'),feeMoney=$('[data-fin-fee-money]');
 const slipButton=$('[data-fin-slip]'),clearNostro=$('[data-fin-clear-nostro]');
 let form=blankForm(),draft=null,dirty=false,edits=0,broken=null,pause=null,busy=false,refused=null,selection=noChoice();
 let converter=false,fee='',feeEdits=0,quoted=null,quoting=null,asked=0;
 // The bank owner: "We now register an incoming transfer so AVISPay PLC is the receiver", and "There is missing a function: Debit.
 // This is when we have authorisation for debiting an external connected account".
 let direction='OUTGOING',registered=false,converted=null,clearing=null;
 // Transact (the bank owner: "When the transaction is filled, then add a button for press Transact for the transaction executed"):
 // the message as it passed Validate XML (passed, its edit), the Peer Server chosen above it, 4-Eyes, and what became of it.
 let passed=-1,peer=null,fourEyes=false,transacted=null,number=null;
 let accounts={bookingAccounts:[],nostroAccounts:[],tokenWallets:[]},allDraftRows=[];

 // A choice the XML holds that the list does not offer is shown as a choice of its own: the form shows what the XML says.
 function choose(select,value){
  for(const extra of select.querySelectorAll('[data-fin-extra]'))extra.remove();
  if(![...select.options].some(option=>option.value===value)){const extra=root.createElement('option');extra.value=value;extra.textContent=value||'—';extra.dataset.finExtra='';select.append(extra);}
  select.value=value;
  if(select===settlementSelect&&direction!=='INCOMING'&&selection.nostroAccountId){
   const selected=[...select.options].find(item=>item.value===value&&item.dataset.nostroAccountId===selection.nostroAccountId);
   if(selected)selected.selected=true;
  }
 }
 // The amount is shown the European way (1.234,56); the message keeps it as 1234.56. An amount typed another way stays as it was
 // typed, red, while the message has none (take), until it is written right or another message is opened (start, open).
 const amountInput=inputs.find(input=>input.dataset.finField==='amount');
 const settlementSelect=inputs.find(input=>input.dataset.finField==='settlementAccount');
 function paint(){for(const input of inputs){const value=form[input.dataset.finField]??'';
  if(input.tagName==='SELECT')choose(input,value);
  else if(input!==amountInput){if(input.value!==value)input.value=value;}
  else if(plainNumber(input.value)!==value&&(value||plainNumber(input.value)!==null||!input.value.trim())){input.value=value?european(value):'';input.removeAttribute('aria-invalid');}}}
 const clearAmount=()=>{if(amountInput){amountInput.value='';amountInput.removeAttribute('aria-invalid');}};
 const write=()=>{xml.value=buildFinMessage(form);};
 const label=input=>input.getAttribute('aria-label')||input.closest('label')?.querySelector('span')?.textContent||input.dataset.finField;
 // The check's findings under the XML, a field's own with that field's name, and the fields they name marked where they are.
 function show(kind,text,errors=[],field=null){
  verdict.dataset.state=kind;verdict.textContent=text;
  const named=new Set(field?[field]:[]);
  problems.replaceChildren(...errors.map(error=>{
   const name=/^([A-Za-z]+): /.exec(error)?.[1],input=inputs.find(input=>input.dataset.finField===name);if(input)named.add(name);
   const item=root.createElement('li');item.textContent=input?label(input)+error.slice(name.length):error;return item;
  }));
  problems.hidden=!errors.length;
  for(const input of inputs)if(named.has(input.dataset.finField))input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');
  if(named.has('bankFeeBps'))feeInput.setAttribute('aria-invalid','true');else feeInput.removeAttribute('aria-invalid');
 }
 const coins=()=>converted?[european(converted.quantity)+' '+converted.asset]:[];
 const closed=()=>{const n=number?'#'+number+' · ':'';return direction==='OUTGOING'?n+'Transacted · '+(transacted||'SENDING'):direction==='DEBIT'?n+['Debit',transacted||'SENDING',...coins()].join(' · ')
  :converted?n+['Incoming converted','ACSC',...coins()].join(' · '):n+'Incoming booked · ACSC';};
 function paintState(){
  const n=number?'#'+number+' · ':'';
  state.textContent=registered?closed():draft?(dirty?n+'Draft · changes not saved':n+'Draft saved · revision '+draft.revision):(dirty?'New message · not saved':'New message');
  list.value=draft?.draftId||'';
  paintAdvice();
 }
 // The transaction advice (Slip) can be printed once a draft is open; the NOSTRO clearing is run by hand while a purchase's money
 // waits on its Suspense account (the bank owner: "until the clearing is at the NOSTRO is executed").
 // The PDF proof printer is on at all times (the bank owner: "Remove that check"); the NOSTRO clearing shows while a purchase waits.
 function paintAdvice(){slipButton.hidden=false;clearNostro.hidden=!(clearing&&clearing.status==='PENDING');}
 // Transact works an outgoing message or a Debit that passed Validate XML as it stands, with its Common or Suspense account and its
 // NOSTRO chosen, to a Peer Server chosen; PIN 1 and PIN 2 while 4-Eyes is on.
 function paintTransact(){
  transact.hidden=direction==='INCOMING'||registered;pinBox.hidden=transact.hidden||!fourEyes;
  transact.disabled=busy||transact.hidden||passed!==edits||!!broken||!selection.bookingAccountId||!selection.nostroAccountId||!peer;
 }
 // Registered, an incoming transfer is not saved or registered again; transacted, an outgoing message or a Debit is not saved or sent
 // again. The mandate is a Debit's.
 function paintDirection(){
  turn.value=direction;turn.disabled=type.disabled=settlementSelect.disabled=registered;register.hidden=direction!=='INCOMING'||registered;keep.hidden=registered;mandate.hidden=direction!=='DEBIT';
  paintTransact();paintConverter();
 }
 // For an incoming transfer and a Debit, where money comes in: the FIAT Converter, off at first, and the bank fee. Off, the transfer
 // is booked less the fee; on, it is converted at the live rate shown under the accounts into the Suspense wallet of the "+" wallet's
 // holder, the fee taken in the coin.
 function paintConverter(){
  const inflow=direction!=='OUTGOING';
  converterRow.hidden=!inflow;converterSwitch.setAttribute('aria-pressed',String(converter));converterSwitch.disabled=registered;walletChoice.hidden=!converter;
  feeRow.hidden=!inflow;feeInput.disabled=registered;if(feeInput.value!==fee)feeInput.value=fee;feeMoney.textContent=feeTaken();
  paintRate();
 }
 // The money the fee takes from the amount written, to the cent (half to even, as the server books it), in the message's currency.
 function feeTaken(){
  const now=normalizeForm(form);if(!fee||!amountOf(now.amount))return now.currency;
  const [whole,fraction='']=now.amount.split('.'),scaled=BigInt(whole+fraction.padEnd(5,'0'))*BigInt(fee),unit=10n**7n,rest=scaled%unit;
  let cents=scaled/unit;if(rest*2n>unit||rest*2n===unit&&cents%2n===1n)cents++;
  return european((cents/100n)+'.'+String(cents%100n).padStart(2,'0'))+' '+now.currency;
 }
 // The live rate, as Tab 2's converter writes it (fin-converter.mjs): one unit of the message's currency in the wallet's asset and,
 // with the amount written, what the transfer converts to - as it would be converted now; a transfer converted already shows its
 // tokens in its state.
 const liveRate=()=>converter&&direction!=='OUTGOING'&&!registered&&!!selection.tokenWalletId;
 const quoteKey=()=>{const now=normalizeForm(form);return [selection.tokenWalletId,now.currency,amountOf(now.amount)?now.amount:''].join('|');};
 function paintRate(){
  const shown=liveRate()&&quoted?.key===quoteKey();
  rateRow.hidden=!shown;if(!shown)return;
  rateRow.dataset.state=quoted.error?'error':'live';
  rateRow.textContent=quoted.error||'1 '+quoted.currency+' = '+balance(quoted.rate,8)+' '+quoted.asset+' · '+quoted.source
   +(quoted.quantity?' · '+balance(quoted.amount)+' '+quoted.currency+' → '+european(quoted.quantity)+' '+quoted.asset:'')
   +(quoted.gas&&quoted.gas.amount?' · gas '+european(quoted.gas.amount)+' '+quoted.currency+' (our node)':quoted.gas&&quoted.gas.source&&!quoted.gas.amount?' · gas: '+quoted.gas.source:'');
 }
 async function requote(){
  view.clearTimeout(quoting);quoting=null;
  if(!liveRate()){quoted=null;paintRate();return;}
  const now=normalizeForm(form),key=quoteKey(),ask=++asked,amount=amountOf(now.amount)?now.amount:'';
  let result;
  try{result=await request('GET','/api/fin-terminal/quote?'+new URLSearchParams({tokenWalletId:selection.tokenWalletId,currency:now.currency,...(amount?{amount}:{})}));}
  catch(error){result={error:error?.message||'No live rate now.'};}
  if(ask!==asked)return;
  quoted={...result,key,currency:now.currency,amount};paintRate();
 }
 // Quoted again a moment after the wallet, the currency or the amount changed.
 function track(){
  if(liveRate()&&quoted?.key!==quoteKey()){view.clearTimeout(quoting);quoting=view.setTimeout(()=>void requote(),PAUSE);}
  paintRate();
 }
 function changed(){edits++;dirty=true;refused=null;show('unchecked','XSD: not checked');paintState();paintTransact();paintConverter();track();}
 converterSwitch.addEventListener('click',()=>{
  if(busy||registered)return;
  converter=!converter;
  if(!converter)selection={...selection,tokenWalletId:''};
  paintChoices();changed();
 });
 // The "+" wallet, the accounts and the Bank Fee chosen are remembered for the peers' transfers bought at once (the bank owner:
 // "Switch on the fee selector" - the % drives the automatic purchase too, src/fin-terminal.mjs, rememberIncoming).
 function rememberIncoming(){if(direction==='OUTGOING')return;void request('POST','/api/fin-terminal/incoming-wallet',
  {tokenWalletId:selection.tokenWalletId||null,bookingAccountId:selection.bookingAccountId||null,nostroAccountId:selection.nostroAccountId||null,
   bankFeeBps:fee?Number(fee):null}).catch(()=>{});}
 // The bank fee is kept with the draft; the message stays as it is written.
 feeInput.addEventListener('change',()=>{fee=feeInput.value;feeEdits++;dirty=true;refused=null;feeInput.removeAttribute('aria-invalid');paintState();paintConverter();rememberIncoming();});
 const charged=()=>direction!=='OUTGOING'&&fee?{bankFeeBps:Number(fee)}:{};
 const feeOf=kept=>Number.isInteger(kept?.bankFeeBps)?String(kept.bankFeeBps):'';
 // Switched on, the FIAT Converter needs its "+" wallet: the money is not booked as cash instead.
 function walletChosen(){
  if(converter&&direction!=='OUTGOING'&&!selection.tokenWalletId)throw Object.assign(new Error('Select a "+" wallet, or switch the FIAT Converter off.'),{code:'FIN_TOKEN_WALLET',field:'tokenWalletId'});
 }

 // The Common and Suspense accounts and the NOSTRO accounts in the message's currency; the "+" wallets, AG and AGi among them
 // (the server lists them so). A choice a draft keeps that the lists no longer hold is shown as not available.
 const option=(value,text,enabled=true)=>{const item=root.createElement('option');item.value=value;item.textContent=text;item.disabled=!enabled;return item;};
 // The bank fee's percentages: none, or 0.05% to 10% in steps of 0.05% (basis points).
 feeInput.replaceChildren(option('','—'),...Array.from({length:200},(_,step)=>option(String((step+1)*5),((step+1)*5/100).toFixed(2).replace('.',',')+' %')));
 // The Authority Country's country and reporting code are chosen from their lists (fin-message.mjs), each with its name; a code
 // the XML holds that the lists do not offer is shown as a choice of its own (choose).
 const regions=(()=>{try{return new Intl.DisplayNames(['en'],{type:'region'});}catch{return null;}})();
 const named=(code,name)=>name&&name!==code?code+' · '+name:code;
 const countryItems=COUNTRIES.map(code=>[code,regions?.of(code)]);
 for(const [field,items] of [['regulatoryCountry',countryItems],['regulatoryCode',REPORTING_CODES],['debtorCountry',countryItems],['creditorCountry',countryItems]])
  $('[data-fin-field="'+field+'"]')?.replaceChildren(option('','—'),...items.map(([code,name])=>option(code,named(code,name))));
 // The NOSTRO accounts a message can go with: incoming, any - it is where the bank books what arrived; outgoing and for a Debit,
 // one whose number the message can name as its settlement account (review finding).
 const usable=()=>accounts.nostroAccounts.filter(account=>direction==='INCOMING'||account.settles!==false);
 // The currencies the bank's NOSTRO and Common/Suspense accounts hold, to choose the message's from (the bank owner: "The currency is
 // the welcome to be processed and that is the selector for showing the available NOSTRO and Common - Suspens accounts"); a message
 // in another, an incoming one written so, shows its own (choose).
 const currencies=$('[data-fin-field="currency"]');
 function paintCurrencies(){
  const held=[...new Set([...accounts.bookingAccounts,...accounts.nostroAccounts].map(account=>account.currency).filter(Boolean))].sort();
  if(currencies.dataset.held!==held.join()){currencies.replaceChildren(...held.map(code=>option(code,code)));currencies.dataset.held=held.join();}
  choose(currencies,form.currency??'');
 }
 function paintChoices(){
  paintCurrencies();
  const currency=normalizeForm(form).currency,lists={
   bookingAccountId:accounts.bookingAccounts.filter(account=>account.currency===currency).map(account=>[account.accountId,[account.label,account.iban,account.currency].join(' · ')]),
   nostroAccountId:usable().filter(account=>account.currency===currency).map(account=>[account.accountId,[account.institution,account.account,account.currency].join(' · ')+(account.active?'':' · inactive'),account.active]),
   tokenWalletId:accounts.tokenWallets.map(wallet=>[wallet.accountId,[wallet.holder,wallet.currency,wallet.network].filter(Boolean).join(' · ')])};
  for(const select of choices){
   const name=select.dataset.finChoice,items=lists[name];
   select.replaceChildren(option('',name==='tokenWalletId'?'+ Wallet':'—'),...items.map(([value,text,enabled])=>option(value,text,enabled!==false)));
   if(selection[name]&&!items.some(([value])=>value===selection[name]))select.append(option(selection[name],'Not available'));
   select.value=selection[name];
  }
  // The Settlement Account shows the NOSTRO accounts as a selector (the bank owner: "Add the settlement account the Nostro selector").
  const nostros=usable().filter(account=>account.currency===currency);
  settlementSelect.replaceChildren(option('','—'),...nostros.map(account=>{
   const item=option(account.account,[account.institution,account.account,account.currency].join(' · '),account.active!==false);
   item.dataset.nostroAccountId=account.accountId;
   return item;
  }));
  choose(settlementSelect,form.settlementAccount??'');
 }
 // A chosen account writes the message's fields it stands for. Outgoing, the Common or Suspense account is the debtor's account
 // at the bank and the NOSTRO account the account the transfer settles through (INDA, SttlmAcct). The NOSTRO never writes a bank's
 // BIC (the bank owner: "the nostro is selected by the currency not by the BIC"): the sender and the receiver are the Peer
 // Server's banks, as Transact checks.
 // Incoming, the Common or Suspense account is the creditor's, AVISPay PLC's, and its bank the receiver; the NOSTRO account is
 // where the bank books what arrived, and writes nothing: the message stays as its sender wrote it. A Debit, the Common or
 // Suspense account is the creditor's; the NOSTRO account is the account the money is cleared through (INDA, SttlmAcct).
 const fills={
  bookingAccountId:id=>{const account=accounts.bookingAccounts.find(item=>item.accountId===id);return account&&(direction==='OUTGOING'
   ?{debtorName:account.institution,debtorIban:account.iban,debtorAgentBic:account.bic}
   :{creditorName:account.institution,creditorIban:account.iban,creditorAgentBic:account.bic,...(direction==='INCOMING'?{receiverBic:account.bic}:{})});},
  nostroAccountId:id=>{const account=accounts.nostroAccounts.find(item=>item.accountId===id);return account&&(direction==='INCOMING'?{}:{settlement:'INDA',settlementAccount:account.account});},
  tokenWalletId:()=>null};
 // The fields that name a chosen account: written otherwise, the message no longer goes with that account (review finding).
 const binds={OUTGOING:{bookingAccountId:['debtorIban','debtorAgentBic'],nostroAccountId:['settlement','settlementAccount']},
  INCOMING:{bookingAccountId:['creditorIban','creditorAgentBic','receiverBic'],nostroAccountId:[]},
  DEBIT:{bookingAccountId:['creditorIban','creditorAgentBic'],nostroAccountId:['settlement','settlementAccount']}};
 // The fields a chosen account wrote that are let go with it: all but the settlement method.
 const wrote={OUTGOING:{bookingAccountId:['debtorName','debtorIban','debtorAgentBic'],nostroAccountId:['settlementAccount']},
  INCOMING:{bookingAccountId:['creditorName','creditorIban','creditorAgentBic','receiverBic'],nostroAccountId:[]},
  DEBIT:{bookingAccountId:['creditorName','creditorIban','creditorAgentBic'],nostroAccountId:['settlementAccount']}};
 const bound=(name,now=normalizeForm(form))=>{
  const fill=selection[name]&&fills[name](selection[name]);if(!fill)return null;
  const filled=normalizeForm({...form,...fill});
  return binds[direction][name].filter(field=>field in fill).every(field=>filled[field]===now[field])?fill:false;
 };
 // The fields a chosen account wrote that still say so, emptied.
 const unwritten=(name,now)=>{
  const fill=bound(name,now),clear={};
  if(fill)for(const field of wrote[direction][name])if(field in fill&&normalizeForm({...form,...fill})[field]===now[field])clear[field]='';
  return clear;
 };
 // The NOSTRO chosen by default (the bank owner: "the nostro is selected by the currency not by the BIC and default we are using
 // Tunisia"): for a new message, and for another currency, the currency's only NOSTRO account or, of several, the one at the
 // Tunisian bank (defaultNostro) - as if chosen by hand. One chosen or let go by hand stays so.
 function preselect(){
  const account=registered||selection.nostroAccountId?null:defaultNostro(usable(),normalizeForm(form).currency);
  if(!account)return false;
  selection={...selection,nostroAccountId:account.accountId};form={...form,...fills.nostroAccountId(account.accountId)};
  return true;
 }
 // The settlement account is written by the NOSTRO account chosen only (the bank owner: "Nostro accounts are registered and must
 // select via the listed NOSTROS"): none chosen, what the former one wrote that still says so goes with it.
 function chooseAccount(name,value){
  if(selection[name]===value)return;
  const clear=name==='nostroAccountId'&&!value?unwritten(name,normalizeForm(form)):{};
  selection={...selection,[name]:value};
  // The bank owner: "This must be an automatic, instant a purchase of AG or converted selected crypto" - the "+" wallet and the
  // accounts beside it are kept for the peers' transfers converted at once (src/fin-terminal.mjs, rememberIncoming).
  if(direction!=='OUTGOING')rememberIncoming();
  const fill=value&&fills[name](value);
  if(fill||Object.keys(clear).length){form={...form,...clear,...fill};paint();broken=null;write();}
  changed();
 }
 for(const select of choices)select.addEventListener('change',()=>chooseAccount(select.dataset.finChoice,select.value));
 // After the form changed: in another currency, the accounts chosen in the former one are let go, and the fields they wrote
 // that still say so are emptied (review finding); a chosen account whose fields were written otherwise is let go.
 function rebind(before){
  let clear={};const now=normalizeForm(form),was=JSON.stringify(selection),moved=now.currency!==normalizeForm(before).currency;
  if(moved)for(const name of ['bookingAccountId','nostroAccountId']){clear={...clear,...unwritten(name,now)};selection={...selection,[name]:''};}
  for(const name of Object.keys(binds[direction]))if(bound(name,now)===false)selection={...selection,[name]:''};
  // Outgoing and for a Debit, the settlement account is the chosen NOSTRO account's only (the bank owner: "must select via the
  // listed NOSTROS"): one the XML writes without it goes (review finding). Incoming, it is the sender's.
  if(direction!=='INCOMING'&&!selection.nostroAccountId&&now.settlementAccount)clear={...clear,settlementAccount:''};
  if(Object.keys(clear).length){form={...form,...clear};paint();write();}
  if(moved&&preselect()){paint();write();}
  if(moved||JSON.stringify(selection)!==was)paintChoices();
 }
 // Turned to another direction, the chosen accounts go to the other side: what they wrote on the side they leave is emptied
 // where it still says so, and they write the side they take; one whose fields were written otherwise is let go. A Debit is a
 // direct debit (pacs.003) under the debtor's mandate, the other directions credit transfers (pacs.008): the message type goes with
 // the direction, and a Debit's mandate with it.
 function turnTo(next){
  if(next===direction)return;
  const now=normalizeForm(form);let clear={messageType:next==='DEBIT'?PACS003:PACS008,...(direction==='DEBIT'?{mandateId:'',mandateSignatureDate:''}:{})};
  for(const name of ['bookingAccountId','nostroAccountId']){if(bound(name,now)===false)selection={...selection,[name]:''};else clear={...clear,...unwritten(name,now)};}
  direction=next;
  // Outgoing, the money leaves: no conversion and no bank fee.
  if(next==='OUTGOING'){converter=false;fee='';selection={...selection,tokenWalletId:''};}
  // A NOSTRO the message cannot name goes when it is no longer incoming (review finding).
  if(selection.nostroAccountId&&accounts.nostroAccounts.some(account=>account.accountId===selection.nostroAccountId)&&
   !usable().some(account=>account.accountId===selection.nostroAccountId))selection={...selection,nostroAccountId:''};
  for(const name of ['bookingAccountId','nostroAccountId'])if(selection[name])clear={...clear,...fills[name](selection[name])};
  form={...form,...clear};broken=null;paint();paintChoices();write();paintDirection();changed();
 }
 turn.addEventListener('change',()=>turnTo(['INCOMING','DEBIT'].includes(turn.value)?turn.value:'OUTGOING'));
 // The form writes the XML; the message type chosen, the direction it goes with.
 const take=event=>{
  // "Only European form must be accepted in all the banking": an amount not written 1.234,56 leaves the message without one.
  const field=event.target?.dataset?.finField,value=field==='amount'?plainNumber(event.target.value)??'':event.target.value;
  // It turns red once the field is left (change), not while it is still being typed.
  if(field==='amount'){if(value||!event.target.value.trim())event.target.removeAttribute('aria-invalid');else if(event.type==='change')event.target.setAttribute('aria-invalid','true');}
  if(event.target===settlementSelect&&direction!=='INCOMING'){
   const item=settlementSelect.selectedOptions[0];
   if(!registered&&item&&!item.disabled&&(item.dataset.nostroAccountId||!value)){
    const nostro=$('[data-fin-choice="nostroAccountId"]');
    nostro.value=item.dataset.nostroAccountId||'';
    chooseAccount('nostroAccountId',nostro.value);
   }
   return;
  }
  if(!field||form[field]===value)return;
  if(field==='messageType'){turnTo(event.target.value===PACS003?'DEBIT':direction==='DEBIT'?'OUTGOING':direction);paint();return;}
  if(event.target.tagName==='SELECT')choose(event.target,event.target.value);
  const before=form;form={...form,[field]:value};broken=null;write();rebind(before);changed();
 };
 const sheet=$('[data-fin-form]');
 sheet.addEventListener('input',take);sheet.addEventListener('change',take);sheet.addEventListener('submit',event=>event.preventDefault());
 // The XML writes the form, a moment after the last key; XML that does not read leaves the form as it is and says why.
 function read(){
  view.clearTimeout(pause);pause=null;
  const result=readFinMessage(xml.value,view.DOMParser),expected=direction==='DEBIT'?PACS003:PACS008;
  if(!result.error&&result.form.messageType!==expected)result.error='The message type is '+expected+'.';
  if(result.error){broken=result.error;show('broken','XML: '+result.error);return;}
  broken=null;
  if(same(result.form,form)){if(verdict.dataset.state==='broken')show('unchecked','XSD: not checked');return;}
  const before=form;form=result.form;paint();rebind(before);changed();
 }
 const flush=()=>{if(pause!==null)read();};
 xml.addEventListener('input',()=>{view.clearTimeout(pause);pause=view.setTimeout(read,PAUSE);});
 // Leaving the XML sets it out again as the form gives it.
 xml.addEventListener('blur',()=>{flush();if(!broken)write();});

 const when=iso=>{const date=new Date(iso);return Number.isNaN(date.getTime())?'':date.toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});};
 const choice=(value,text)=>{const option=root.createElement('option');option.value=value;option.textContent=text;return option;};
 const incoming=row=>row.direction==='INCOMING',debit=row=>row.direction==='DEBIT';
 const draftStatus=row=>incoming(row)?['·',row.registered?(row.conversion?'Incoming converted':'Incoming booked'):'Incoming']
  :debit(row)?['·','Debit',...(row.transacted?[row.transacted]:[])]:row.registered?['·','Transacted',...(row.transacted?[row.transacted]:[])]:[];
 function paintListing(){
  const filter=listingFilter?listingFilter.value:'all';
  const visible=filter==='all'?allDraftRows:filter==='transacted'?allDraftRows.filter(row=>row.transacted||row.registered):allDraftRows.filter(row=>!row.transacted&&!row.registered);
  list.replaceChildren(choice('','New message'),...visible.map(row=>choice(row.draftId,[...(row.number?[row.number,'·']:[]),row.schemaValid?'XSD ✓':'XSD ✗',...draftStatus(row),
   '·',row.amount?balance(row.amount):'—',row.currency,'·',(incoming(row)||debit(row)?row.debtorName:row.creditorName)||'—','·',when(row.updatedAt)].join(' '))));
  list.value=draft?.draftId||'';
 }
 async function listDrafts(){
  const q=searchInput?searchInput.value.trim():'';
  let rows;try{rows=(await request('GET','/api/fin-terminal/drafts'+(q?'?q='+encodeURIComponent(q):'')))?.rows;}catch{return;}
  allDraftRows=Array.isArray(rows)?rows:[];
  paintListing();
 }
 if(listingFilter)listingFilter.addEventListener('change',paintListing);
 if(searchInput){let t;searchInput.addEventListener('input',()=>{view.clearTimeout(t);t=view.setTimeout(listDrafts,300);});}
 // One action at a time; a refusal is shown with its reason and its field. The button pressed shows it is pressed until its action
 // is done (the bank owner: "all buttons must be interactive, showing that they are pressed").
 async function act(work,pressed=null){
  if(busy)return false;busy=true;for(const control of controls)control.disabled=true;pressed?.setAttribute('aria-busy','true');
  try{return await work();}
  catch(error){
   show('error',error?.message||'This action could not be completed.',[],error?.field);
   if(['FIN_DRAFT_CHANGED','FIN_DRAFT_NOT_FOUND'].includes(error?.code))void listDrafts();
   return false;
  }
  finally{busy=false;for(const control of controls)control.disabled=false;pressed?.removeAttribute('aria-busy');paintTransact();}
 }
 async function check(){
  flush();const at=edits;
  const result=await request('POST','/api/fin-terminal/validate',{form,xml:xml.value,...(draft?{draftId:draft.draftId}:{})});
  // Changed while it was checked, the message shown is not the one checked: its verdict is not shown (review finding).
  if(edits!==at)return;
  passed=result.valid?at:-1;
  show(result.valid?'passed':'failed',result.valid?'XSD: PASSED':'XSD: FAILED',Array.isArray(result.errors)?result.errors:[]);
 }
 // A draft keeps the form; saved again it carries the revision it was opened at. What is written while it saves stays.
 async function save(){
  flush();
  if(broken)throw Object.assign(new Error('XML: '+broken),{code:'FIN_MESSAGE_INVALID'});
  const at=edits,typed=feeEdits,{draft:saved}=await request('POST','/api/fin-terminal/drafts',{form,selection,direction,...charged(),...(draft?{draftId:draft.draftId,revision:draft.revision}:{})});
  draft={draftId:saved.draftId,revision:saved.revision};number=saved.number||null;
  // A bank fee typed while it saved is not saved yet (review finding).
  if(edits===at){form=whole(saved.form);selection=chosen(saved.selection);dirty=feeEdits!==typed;paint();paintChoices();xml.value=saved.xml;}
  await listDrafts();paintState();
  return saved;
 }
 // Registered, the incoming transfer is kept as the server has it; what was written meanwhile is shown, not kept.
 async function registerIncoming(){
  flush();
  if(broken)throw Object.assign(new Error('XML: '+broken),{code:'FIN_MESSAGE_INVALID'});
  walletChosen();
  const at=edits,typed=feeEdits,{draft:kept}=await request('POST','/api/fin-terminal/incoming',{form,selection,...charged(),...(draft?{draftId:draft.draftId,revision:draft.revision}:{})});
  draft={draftId:kept.draftId,revision:kept.revision};registered=kept.registered===true;converted=kept.conversion||null;clearing=kept.clearing||null;number=kept.number||null;
  if(edits===at){form=whole(kept.form);selection=chosen(kept.selection);converter=!!selection.tokenWalletId;if(feeEdits===typed)fee=feeOf(kept);dirty=false;paint();paintChoices();xml.value=kept.xml;show('passed','XSD: PASSED');}
  await listDrafts();paintState();paintDirection();
 }
 // Transacted, the message is kept as the bank has it and closed: what was written meanwhile is shown, not kept. Pressed again, it
 // is refused (the bank owner: "Multiple pressing are not generating duplicated a transaction"). The PINs leave the page at once.
 async function transactMessage(){
  flush();
  if(broken)throw Object.assign(new Error('XML: '+broken),{code:'FIN_MESSAGE_INVALID'});
  walletChosen();
  const body={form,selection,direction,...charged(),...(draft?{draftId:draft.draftId,revision:draft.revision}:{}),...(fourEyes?{pin1:pins[0].value,pin2:pins[1].value}:{})};
  for(const input of pins)input.value='';
  const at=edits,typed=feeEdits,to=peer;let result;
  try{result=await request('POST','/api/fin-terminal/peers/'+encodeURIComponent(to)+'/transact',body);}
  catch(error){if(['FIN_PIN','FIN_PIN_MISSING'].includes(error?.code))onRefused();throw error;}
  const kept=result.draft;draft={draftId:kept.draftId,revision:kept.revision};registered=kept.registered===true;converted=kept.conversion||null;clearing=kept.clearing||null;number=kept.number||null;
  transacted=kept.transacted||result.wire?.status||result.debit?.status||null;
  if(edits===at){form=whole(kept.form);selection=chosen(kept.selection);converter=!!selection.tokenWalletId;if(feeEdits===typed)fee=feeOf(kept);dirty=false;paint();paintChoices();xml.value=kept.xml;show('passed','XSD: PASSED');}
  await listDrafts();paintState();paintDirection();onTransacted(to,result);
  // After a completed transaction, reset to a fresh form so old data does not linger (the bank owner: "remove the registered data
  // from the previous transaction"). The transacted message stays in the Drafts list and can be recalled as a new draft.
  start();await listDrafts();
 }
 const chosen=kept=>Object.fromEntries(CHOICES.map(name=>[name,typeof kept?.[name]==='string'?kept[name]:'']));
 function start(){
  form=blankForm(new Date());selection=noChoice();draft=null;dirty=false;broken=null;refused=null;direction='OUTGOING';registered=false;converted=null;
  converter=false;fee='';quoted=null;clearing=null;
  passed=-1;transacted=null;number=null;preselect();clearAmount();paint();paintChoices();write();show('unchecked','XSD: not checked');paintState();paintDirection();
 }
 async function open(draftId){
  const {draft:loaded}=await request('GET','/api/fin-terminal/drafts/'+encodeURIComponent(draftId));
  form=whole(loaded.form);selection=chosen(loaded.selection);draft={draftId:loaded.draftId,revision:loaded.revision};dirty=false;broken=null;refused=null;
  direction=['INCOMING','DEBIT'].includes(loaded.direction)?loaded.direction:'OUTGOING';registered=loaded.registered===true;converted=loaded.conversion||null;clearing=loaded.clearing||null;
  converter=!!selection.tokenWalletId;fee=feeOf(loaded);quoted=null;
  passed=-1;transacted=loaded.transacted||null;number=loaded.number||null;clearAmount();paint();paintChoices();xml.value=loaded.xml;paintState();paintDirection();track();await check();
 }
 async function listAccounts(){
  let listed;try{listed=(await request('GET','/api/fin-terminal/accounts'))?.accounts;}catch{return;}
  accounts={bookingAccounts:[],nostroAccounts:[],tokenWallets:[],...Object.fromEntries(Object.entries(listed||{}).filter(([,rows])=>Array.isArray(rows)))};
  // A new message nothing is written in yet takes the default NOSTRO now; one already written stays as it is written.
  if(!draft&&!dirty&&preselect()){paint();write();}
  paintChoices();
 }
 // Another message replaces this one only once this one is kept: it is saved as a draft first - a registered incoming transfer
 // is kept already. Refused, it stays with the reason shown; asked for the same again without a change in between, the other
 // message is opened as asked.
 async function go(target){
  if(dirty&&!registered&&refused!==target){try{await save();}catch(error){refused=target;throw error;}}
  if(target)await open(target);else start();
 }
 list.addEventListener('change',()=>{const target=list.value;list.value=draft?.draftId||'';void act(()=>go(target));});
 const fresh=$('[data-fin-new]'),validate=$('[data-fin-validate]');
 fresh.addEventListener('click',()=>void act(()=>go(''),fresh));
 $('[data-fin-new-uetr]').addEventListener('click',()=>{form={...form,uetr:newUetr()};paint();broken=null;write();changed();});
 keep.addEventListener('click',()=>void act(async()=>{await save();await check();},keep));
 validate.addEventListener('click',()=>void act(check,validate));
 register.addEventListener('click',()=>void act(registerIncoming,register));
 // Prints the open draft's advice (with its booking), or a proof of the current message as it stands - at all times.
 slipButton.addEventListener('click',()=>void act(async()=>{
  flush();
  const {name,pdf}=await request('POST','/api/fin-terminal/slip',draft?.draftId?{draftId:draft.draftId}:{form,selection,direction});
  const bytes=Uint8Array.from(view.atob(pdf),character=>character.charCodeAt(0));
  // The advice opens in its own free-floating window with a print option, not as a download (the bank owner: "convert into free
  // floating popup window without address bar ... here must be the print option"; "drafts must be printed").
  await openPdfWindow(root,new Blob([bytes],{type:'application/pdf'}),{title:name?name.replace(/\.pdf$/i,''):'FIN transaction advice'});
 },slipButton));
 clearNostro.addEventListener('click',()=>void act(async()=>{
  if(!draft?.draftId)return;
  const {draft:updated}=await request('POST','/api/fin-terminal/nostro-clearing',{draftId:draft.draftId});
  clearing=updated.clearing||null;converted=updated.conversion||converted;number=updated.number||null;paintState();await listDrafts();
 },clearNostro));
 transact.addEventListener('click',()=>{if(!transact.disabled)void act(transactMessage,transact);});

 // The live rate is read again every 15 seconds while it is shown, as Tab 2's converter reads its rates.
 return {start(){start();void listDrafts();void listAccounts();view.setInterval(()=>{if(!busy&&!rateRow.hidden)void requote();},LOOK);},listDrafts,
  // The Peer Server chosen above the composer (fin-peer.mjs), and the 4-Eyes switch with the PINs' holders (fin-access.mjs).
  peer(chosen){peer=chosen?.profileId||null;paintTransact();},
  access(state){
   fourEyes=state?.fourEyes?.on===true;
   for(const [index,input] of pins.entries()){const holder=state?.pins?.[index]?.holder;input.placeholder='PIN '+(index+1)+(holder?' · '+holder:'');}
   paintTransact();
  }};
}
