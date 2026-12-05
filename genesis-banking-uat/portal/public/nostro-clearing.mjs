import {showBankDialog} from './bank-dialog.mjs';
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
import {european,plainNumber,FIGURE_FIELD} from './european-number.mjs';
import {CUSTODIAL,CUSTODY_TYPES,custodyType,optionLabel,custodyDetails,PRICE_BASES,ticketTotal,ticketNumber} from './custody-connections.mjs';
// "Only European form must be accepted in all the banking": 1.234.567,89.
const money=value=>european(String(value??'0').replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'));
const intermediaryValue=value=>{
 const text=String(value??'').trim();
 return /^(?:n\/?a|tba|tbd|none|not applicable|not available|not provided|not recorded|unknown|[-—–]+)$/i.test(text)?'':text;
};
const intermediaryKeys=['bankName','bankAddress','accountName','aba','reference','bic','accountNumber'];
const intermediaryNames=['intermediaryBankName','intermediaryBankAddress','intermediaryAccountName','intermediaryAba','intermediaryReference','intermediaryBic','intermediaryAccountNumber'];
const hasIntermediaryDetails=row=>intermediaryKeys.some(key=>intermediaryValue(row[key]));
const intermediarySelections=new WeakMap();
const intermediaryLines=row=>{
 const value=Object.fromEntries(intermediaryKeys.map(key=>[key,intermediaryValue(row[key])]));
 const lines=[[value.bankName,value.bankAddress].filter(Boolean).join(' · '),
  [value.accountName&&'Account: '+value.accountName,value.aba&&'ABA: '+value.aba].filter(Boolean).join(' · '),
  [value.reference&&'Reference: '+value.reference,value.bic&&'BIC: '+value.bic,value.accountNumber&&'Account: '+value.accountNumber].filter(Boolean).join(' · ')];
 return lines.filter(Boolean).map(line=>'<small>'+esc(line)+'</small>').join('');
};

export function intermediaryFields(editing=false){
 const labels=['Intermediary bank name','Intermediary bank address','Intermediary account name','Intermediary ABA (US banks)','Intermediary reference','Intermediary BIC','Intermediary account number'];
 const lengths=[100,300,140,9,140,11,128];
 return '<fieldset class="incoming-intermediary-fields"><legend>Incoming intermediary bank · optional</legend>'+
  (editing?'<label>Incoming intermediary selection<select name="intermediarySelector" aria-label="Incoming intermediary selection"><option value="">No intermediary changes</option><option value="NEW">Add new incoming intermediary</option></select></label>':'')+
  intermediaryNames.map((name,index)=>'<label>'+labels[index]+'<input name="'+name+'" aria-label="'+labels[index]+'" maxlength="'+lengths[index]+'"'+(name==='intermediaryAba'?' pattern="[0-9]{9}" inputmode="numeric"':'')+(editing?' disabled':'')+'></label>').join('')+'</fieldset>';
}

export function bindIntermediaryFields(form,rows=[]){
 const selector=form.elements.namedItem('intermediarySelector');
 if(!selector)return;
 const records=rows;
 selector.innerHTML='<option value="">No intermediary changes</option><option value="NEW">Add new incoming intermediary</option>'+
  records.map(row=>'<option value="'+esc(row.intermediaryId)+'">'+esc([row.bankName,row.reference,row.bic,row.accountNumber,row.accountName,row.bankAddress,row.aba].map(intermediaryValue).filter(Boolean).join(' · ')||row.intermediaryId)+'</option>').join('');
 const populate=()=>{
  const row=records.find(record=>record.intermediaryId===selector.value);
  const original=Object.fromEntries(intermediaryKeys.map(key=>[key,String(row?.[key]??'')]));
  const displayed=Object.fromEntries(intermediaryKeys.map(key=>[key,intermediaryValue(original[key])]));
  intermediaryNames.forEach((name,index)=>{const field=form.elements.namedItem(name);field.value=displayed[intermediaryKeys[index]];field.disabled=!selector.value;});
  intermediarySelections.set(form,{id:row?.intermediaryId||null,original,displayed});
 };
 selector.value='';selector.onchange=populate;populate();
}

export function combinedNostroInput(data,form){
 const input=Object.fromEntries(data),selection=input.intermediarySelector;
 // Custodial is no money currency: the NOSTRO keeps its currency, and the custody connections go as one list. A money currency
 // chosen again switches Custodial off. The typed connection fields themselves are never sent as they are (a broker's key among them).
 for(const name of Object.keys(input))if(name.startsWith('custody-'))delete input[name];
 if(form?.querySelector?.('[data-custody]')){
  if(input.currency===CUSTODIAL){delete input.currency;input.custodial=true;input.custody=custodyConnectionsOf(form);}
  else input.custodial=false;
 }
 const details=Object.fromEntries(intermediaryKeys.map((key,index)=>[key,String(input[intermediaryNames[index]]??'').trim()]));
 for(const name of ['intermediarySelector',...intermediaryNames])delete input[name];
 if(selection==='')return input;
 if(selection&&selection!=='NEW'){
  const saved=intermediarySelections.get(form);
  if(!saved||saved.id!==selection)return input;
  if(intermediaryKeys.every(key=>details[key]===saved.displayed[key]))return input;
  return {...input,intermediary:{intermediaryId:selection,...Object.fromEntries(intermediaryKeys.map(key=>[key,details[key]===saved.displayed[key]?saved.original[key]:details[key]]))}};
 }
 return intermediaryKeys.some(key=>details[key])?{...input,intermediary:details}:input;
}

export function nostroRegisterTable(rows=[]){
 return '<section class="panel" data-nostro-register>'+
  '<div class="panel-header"><h2>NOSTRO Clearing · Settlement network</h2><span>'+rows.length+' registered accounts</span></div>'+
  '<div class="table-wrap"><table class="nostro-register-table"><thead><tr><th>Bank / account details</th><th>External settlement account</th><th>Currency</th><th>Manage</th></tr></thead><tbody>'+
  rows.map(row=>{
   const intermediaries=Array.isArray(row.intermediaries)?row.intermediaries.filter(hasIntermediaryDetails):[];
   const custody=row.custodial&&Array.isArray(row.custody_connections)?row.custody_connections:[];
   return '<tr data-nostro-row="'+esc(row.cash_account_id)+'"><td><strong>'+esc(row.institution_name)+'</strong><small>'+esc(row.institution_type?.replaceAll('_',' '))+'</small>'+
    '<small>'+esc(row.bank_address||'Address not recorded')+'</small>'+
    '<small>Account name: '+esc(row.account_name||'—')+'</small>'+
    '<small>ABA: '+esc(row.aba||'—')+' · Reference: '+esc(row.bank_reference||'—')+'</small>'+
    (intermediaries.length?'<div class="nostro-intermediary-details"><strong>Incoming intermediary bank</strong>'+intermediaries.map(i=>'<div data-nostro-intermediary="'+esc(i.intermediaryId)+'">'+intermediaryLines(i)+'</div>').join('')+'</div>':'')+
    (custody.length?'<div class="nostro-custody-details"><strong>Custody connections</strong>'+custody.map(c=>'<div data-nostro-custody="'+esc(c.connectionId)+'"><small>'+esc(connectionLine(c))+'</small></div>').join('')+'</div>':'')+'</td>'+
    '<td class="account-number">'+esc(row.iban_or_account_no)+'<small>BIC '+esc(row.bic_code||'—')+'</small></td>'+
    '<td>'+(row.custodial?'Custodial<small>'+esc(row.currency_code)+'</small>':esc(row.currency_code))+'</td>'+
    '<td><div class="nostro-management-actions"><button type="button" data-nostro-statements="'+esc(row.cash_account_id)+'">External statements</button> '+
    '<button type="button" data-nostro-edit="'+esc(row.cash_account_id)+'">Edit NOSTRO &amp; intermediary</button> '+
    '<button type="button" data-nostro-mirror="'+esc(row.cash_account_id)+'">Mirror movement</button> '+
    '<button type="button" data-nostro-gateway="'+esc(row.cash_account_id)+'">Card gateway</button> '+
    '<button type="button" data-nostro-bank="'+esc(row.cash_account_id)+'">Bank API / ISO</button>'+
    (custody.some(c=>c.type==='TRADE_TICKET')?' <button type="button" data-nostro-ticket="'+esc(row.cash_account_id)+'">Trade ticket</button>':'')+'</div></td></tr>';
  }).join('')+
  '</tbody></table></div>'+(!rows.length?'<p class="panel-empty">Register a NOSTRO account.</p>':'')+
  '</section>';
}
export function nostroMovementsTable(rows=[]){
 return '<details class="panel" data-nostro-movements><summary class="panel-header"><h2>Internal clearing ledger</h2><span>'+rows.length+' recent entries</span></summary>'+
  '<div class="table-wrap"><table><thead><tr><th>Date / time</th><th>Institution</th><th>Currency</th><th>Flow</th><th>Amount</th><th>Balance after</th><th>External reference</th><th>Rail</th><th>Source / event</th></tr></thead><tbody>'+
  rows.map(row=>'<tr><td>'+esc(row.created_at?new Date(row.created_at).toLocaleString():'')+'</td>'+
   '<td>'+esc(row.institution_name)+'</td><td>'+esc(row.currency_code)+'</td>'+
   '<td>'+esc(row.direction==='DEBIT'?'Incoming':'Outgoing')+'</td><td>'+esc(money(row.amount))+'</td>'+
   '<td>'+esc(money(row.running_balance))+'</td><td>'+esc(row.external_reference||'—')+'</td>'+
   '<td>'+esc(row.rail||'—')+'</td><td>'+esc(row.source)+' · '+esc(row.event_type)+'</td></tr>').join('')+
  '</tbody></table></div></details>';
}

export function intermediaryBankTable(rows=[]){
 rows=rows.filter(row=>hasIntermediaryDetails({bankName:row.bank_name,bankAddress:row.bank_address,accountName:row.account_name,aba:row.aba,reference:row.reference,bic:row.bic_code,accountNumber:row.account_number}));
 return '<section class="panel" data-intermediary-register>'+
  '<div class="panel-header"><h2>Intermediary bank register</h2><span>'+rows.length+' linked intermediary banks</span></div>'+
  '<div class="table-wrap"><table><thead><tr><th>Related NOSTRO bank</th><th>Intermediary bank</th>'+
  '<th>Bank address</th><th>Account name</th><th>ABA</th><th>Reference</th><th>BIC / Account</th><th>Manage</th></tr></thead><tbody>'+
  rows.map(row=>'<tr><td>'+esc(row.parent_bank_name)+'<small>'+esc(row.parent_currency)+' · '+esc(row.parent_account)+'</small></td>'+
   '<td><strong>'+esc(intermediaryValue(row.bank_name))+'</strong></td><td>'+esc(intermediaryValue(row.bank_address))+'</td>'+
   '<td>'+esc(intermediaryValue(row.account_name))+'</td><td>'+esc(intermediaryValue(row.aba))+'</td><td>'+esc(intermediaryValue(row.reference))+'</td>'+
   '<td>'+esc(intermediaryValue(row.bic_code))+'<small>'+esc(intermediaryValue(row.account_number))+'</small></td>'+
   '<td><button type="button" data-intermediary-edit="'+esc(row.intermediary_id)+'">Edit</button></td></tr>').join('')+
  '</tbody></table></div>'+(!rows.length?'<p class="panel-empty">Intermediary banks can be linked to an existing NOSTRO account.</p>':'')+'</section>';
}

const importedDate=value=>value?new Date(value).toLocaleString():'';
const accountDetails=account=>'<dl class="account-detail-fields">'+[
 ['Bank',account.institutionName],['External account',account.accountNumber],['BIC',account.bic],['Currency',account.currency]
].filter(([,value])=>value).map(([label,value])=>'<dt>'+label+'</dt><dd>'+esc(value)+'</dd>').join('')+'</dl>';
const statementRows=rows=>rows.map(row=>'<tr data-nostro-statement-row="'+esc(row.statementId)+'"><td>'+esc(row.reference)+'</td><td>'+esc(importedDate(row.importedAt))+'</td><td>'+esc(row.currency)+'</td><td>'+esc(money(row.openingBalance))+'</td><td>'+esc(money(row.closingBalance))+'</td><td>'+esc(row.entryCount)+'</td><td><button type="button" data-nostro-statement="'+esc(row.statementId)+'">View statement</button></td></tr>').join('');

export function createNostroStatements({api,root=document}){
 let dialog=null,generation=0,returnFocus=null;
 const close=()=>{
  generation++;const own=dialog;dialog=null;
  if(own){if(own.open)own.close();own.remove();}
  if(returnFocus?.isConnected)returnFocus.focus();returnFocus=null;
 };
 function show(){
  if(dialog)return dialog;
  const own=root.createElement('dialog');own.className='account-statement-dialog';own.dataset.nostroStatementDialog='';own.setAttribute('aria-label','External bank statements');
  own.innerHTML='<div class="dialog-heading account-window-handle"><h2>External bank statements</h2><button class="close" type="button" aria-label="Close external bank statements">×</button></div><div class="account-statement-content"><div data-nostro-statement-content></div><p class="form-error" role="alert" data-nostro-statement-error></p></div>';
  own.querySelector('[data-nostro-statement-content]').style.minWidth='0';
  dialog=own;root.body.append(own);own.querySelector('.close').onclick=close;own.oncancel=event=>{event.preventDefault();close();};showBankDialog(own);
  const handle=own.querySelector('.account-window-handle'),view=root.defaultView;
  handle.onpointerdown=event=>{
   if(event.button!==0||event.target.closest('button'))return;
   const box=own.getBoundingClientRect(),x=event.clientX,y=event.clientY;handle.setPointerCapture(event.pointerId);
   handle.onpointermove=move=>{
    if(!handle.hasPointerCapture(move.pointerId))return;
    own.style.margin='0';own.style.left=Math.max(0,Math.min(view.innerWidth-box.width,box.left+move.clientX-x))+'px';own.style.top=Math.max(0,Math.min(view.innerHeight-box.height,box.top+move.clientY-y))+'px';
   };
   const release=move=>{if(handle.hasPointerCapture(move.pointerId))handle.releasePointerCapture(move.pointerId);handle.onpointermove=null;};
   handle.onpointerup=release;handle.onpointercancel=release;
  };
  return own;
 }
 const endpoint=id=>'nostro/'+encodeURIComponent(id)+'/statements';
 const valid=(own,serial)=>dialog===own&&own.isConnected&&generation===serial;
 const fail=(own,error)=>{own.querySelector('[data-nostro-statement-error]').textContent=error.message;};
 function bindStatementRows(own,id){
  own.querySelectorAll('[data-nostro-statement]').forEach(button=>button.onclick=()=>detail(id,button.dataset.nostroStatement));
 }
 async function list(id){
  const own=show(),serial=++generation,content=own.querySelector('[data-nostro-statement-content]');
  content.innerHTML='<p role="status">Loading statements…</p>';own.querySelector('[data-nostro-statement-error]').textContent='';
  try{
   const result=await api(endpoint(id));if(!valid(own,serial))return;
   const rows=result.statements;
   content.innerHTML=accountDetails(result.account)+'<div class="table-wrap"><table><thead><tr><th>Statement reference</th><th>Imported</th><th>Currency</th><th>Opening balance</th><th>Closing balance</th><th>Entries</th><th></th></tr></thead><tbody>'+statementRows(rows)+'</tbody></table></div>'+
    (!rows.length?'<p>No external statements have been imported for this account.</p>':'')+'<button type="button" data-nostro-older>Load older statements</button>';
   let next=result.nextCursor;const older=own.querySelector('[data-nostro-older]');older.hidden=!next;
   older.onclick=async()=>{
    if(!next||older.disabled)return;older.disabled=true;own.querySelector('[data-nostro-statement-error]').textContent='';
    try{
     const page=await api(endpoint(id)+'?before='+encodeURIComponent(next));if(!valid(own,serial))return;
     content.querySelector('tbody').insertAdjacentHTML('beforeend',statementRows(page.statements));next=page.nextCursor;older.hidden=!next;bindStatementRows(own,id);
    }catch(error){if(valid(own,serial))fail(own,error);}finally{if(valid(own,serial))older.disabled=false;}
   };
   bindStatementRows(own,id);
  }catch(error){if(valid(own,serial)){content.replaceChildren();fail(own,error);}}
 }
 async function detail(id,statementId){
  const own=show(),serial=++generation,content=own.querySelector('[data-nostro-statement-content]');
  content.innerHTML='<p role="status">Loading statement…</p>';own.querySelector('[data-nostro-statement-error]').textContent='';
  try{
   const result=await api(endpoint(id)+'/'+encodeURIComponent(statementId));if(!valid(own,serial))return;
   const statement=result.statement;
   content.innerHTML=accountDetails(result.account)+'<dl class="account-detail-fields"><dt>Statement reference</dt><dd>'+esc(statement.reference)+'</dd><dt>Imported</dt><dd>'+esc(importedDate(statement.importedAt))+'</dd></dl>'+
    '<dl class="account-detail-fields"><dt>Opening balance</dt><dd>'+esc(money(statement.openingBalance))+' '+esc(statement.currency)+'</dd><dt>Closing balance</dt><dd>'+esc(money(statement.closingBalance))+' '+esc(statement.currency)+'</dd></dl>'+
    '<div class="table-wrap"><table><thead><tr><th>Bank reference</th><th>Direction</th><th>Amount</th><th>Currency</th></tr></thead><tbody>'+result.entries.map(entry=>'<tr><td>'+esc(entry.bankReference)+'</td><td>'+esc(entry.direction==='CREDIT'?'Incoming (credit)':entry.direction==='DEBIT'?'Outgoing (debit)':entry.direction)+'</td><td>'+esc(money(entry.amount))+'</td><td>'+esc(statement.currency)+'</td></tr>').join('')+'</tbody></table></div><button type="button" data-nostro-back>Back to statements</button>';
   own.querySelector('[data-nostro-back]').onclick=()=>list(id);
  }catch(error){if(valid(own,serial)){content.innerHTML='<button type="button" data-nostro-back>Back to statements</button>';own.querySelector('[data-nostro-back]').onclick=()=>list(id);fail(own,error);}}
 }
 async function open(id,trigger){close();returnFocus=trigger||root.activeElement;return list(id);}
 function bind(container){container.querySelectorAll('[data-nostro-statements]').forEach(button=>button.onclick=()=>open(button.dataset.nostroStatements,button));}
 return {open,close,bind};
}

// Custodial in the NOSTRO window's currency list. The bank owner: "in the currency selector must be "Custodial" added and when that is
// selected then must become below several options including SSI connection and broker API or manually trading ticket creation ...
// Make all possible option selectionable and manually fillable so we can connect all possible options and a + for further gateways
// connections". Below the NOSTRO bank, each connection typed by hand; + adds one, × takes one out. A broker's API key is never shown.
export function custodyFields(){
 return '<fieldset class="custody-connections" data-custody hidden disabled><legend>Custody connections</legend><div data-custody-list></div>'+
  '<button type="button" class="custody-add" data-custody-add aria-label="Add a custody connection">+</button></fieldset>';
}
const choice=(name,label,options,value='',attrs='')=>'<label>'+esc(label)+'<select name="'+name+'" aria-label="'+esc(label)+'"'+attrs+'><option value="">Select…</option>'+
 options.map(([v,t])=>'<option value="'+esc(v)+'"'+(v===value?' selected':'')+'>'+esc(t)+'</option>').join('')+'</select></label>';
function connectionFields(slot,type,details={},hasKey=false){
 const definition=custodyType(type);if(!definition)return '';
 return definition.fields.map(f=>{
  const name='custody-'+slot+'-'+f.key,label=esc(f.label),value=details?.[f.key]??'';
  if(f.kind==='choice')return choice(name,f.label,f.options,value);
  if(f.kind==='secret')return '<label>'+label+'<input name="'+name+'" aria-label="'+label+'" type="password" maxlength="'+f.max+'" autocomplete="new-password"'+(hasKey?' placeholder="••••••••"':'')+'></label>';
  const suggest=f.kind==='suggest'?' list="'+name+'-list"':'',list=f.kind==='suggest'?'<datalist id="'+name+'-list">'+f.options.map(([v])=>'<option value="'+esc(v)+'"></option>').join('')+'</datalist>':'';
  const typing=f.kind==='bic'?' autocapitalize="characters" spellcheck="false"':f.kind==='https'?' inputmode="url" spellcheck="false"':'';
  return '<label>'+label+'<input name="'+name+'" aria-label="'+label+'" maxlength="'+f.max+'" autocomplete="off"'+typing+suggest+' value="'+esc(value)+'">'+list+'</label>';
 }).join('');
}
function connectionBlock(slot,connection={}){
 const saved=Boolean(connection.connectionId);
 return '<div class="custody-connection" data-custody-slot="'+slot+'"'+(saved?' data-connection-id="'+esc(connection.connectionId)+'"':'')+'>'+
  choice('custody-'+slot+'-type','Connection',CUSTODY_TYPES.map(t=>[t.type,t.label]),connection.type||'',saved?' disabled':'')+
  '<div class="custody-connection-fields" data-custody-fields>'+connectionFields(slot,connection.type,connection.details,connection.apiKey)+'</div>'+
  '<button type="button" class="custody-remove" data-custody-remove aria-label="Remove this custody connection">×</button></div>';
}
export function bindCustodyFields(form,record={}){
 const currency=form.elements.namedItem('currency'),fieldset=form.querySelector('[data-custody]');
 if(!currency||!fieldset)return;
 const list=fieldset.querySelector('[data-custody-list]');let next=0;
 const add=(connection={})=>{
  const slot=next++;list.insertAdjacentHTML('beforeend',connectionBlock(slot,connection));
  const block=list.lastElementChild,type=block.querySelector('select');
  type.addEventListener('change',()=>{block.querySelector('[data-custody-fields]').innerHTML=connectionFields(slot,type.value);});
  block.querySelector('[data-custody-remove]').onclick=()=>block.remove();
  return block;
 };
 list.replaceChildren();
 (Array.isArray(record.custody_connections)?record.custody_connections:[]).forEach(add);
 fieldset.querySelector('[data-custody-add]').onclick=()=>add().querySelector('select').focus();
 if(record.custodial)currency.value=CUSTODIAL;
 const sync=()=>{const on=currency.value===CUSTODIAL;fieldset.hidden=fieldset.disabled=!on;if(on&&!list.children.length)add();};
 currency.addEventListener('change',sync);sync();
}
const problemText=(f,type,values)=>type==='TRADE_TICKET'&&f?.key==='address'?({EMAIL:'Enter an e-mail address.',SWIFT:'Enter a BIC: 8 or 11 letters and digits.',PORTAL:'Enter an address that starts with https://.'}[values.deliveryWay]||'At most '+f.max+' characters.'):
 f?.kind==='bic'?'Enter a BIC: 8 or 11 letters and digits.':f?.kind==='https'?'Enter an address that starts with https://.':f?.kind==='choice'?'Choose one.':f?'At most '+f.max+' characters.':'Check this field.';
// The connections as typed, each checked as the bank checks it; a field not right is named, so nothing is sent.
function custodyConnectionsOf(form){
 const custody=[];
 for(const block of form.querySelectorAll('[data-custody] [data-custody-slot]')){
  const slot=block.dataset.custodySlot,type=block.querySelector('select').value,definition=custodyType(type);if(!definition)continue;
  const values=Object.fromEntries(definition.fields.map(f=>[f.key,form.elements.namedItem('custody-'+slot+'-'+f.key)?.value??'']));
  const {details,problem}=custodyDetails(type,values);
  if(problem)throw Object.assign(Error(problemText(definition.fields.find(f=>f.key===problem),type,values)),{field:'custody-'+slot+'-'+problem});
  const apiKey=type==='BROKER_API'?String(values.apiKey||'').trim():'',id=block.dataset.connectionId||null;
  if(!id&&!apiKey&&!Object.keys(details).length)continue;
  custody.push({...(id?{connectionId:id}:{}),type,details:{...details,...(apiKey?{apiKey}:{})}});
 }
 return custody;
}
const connectionLine=connection=>{
 const definition=custodyType(connection.type);if(!definition)return '';
 return [definition.label,...definition.fields.filter(f=>f.kind!=='secret'&&connection.details?.[f.key]).map(f=>f.kind==='choice'?optionLabel(definition,f.key,connection.details[f.key]):connection.details[f.key])].join(' · ');
};

// The trade ticket form of a Custodial NOSTRO (the bank owner: "both with ticket form"): its own desk and SSI for delivery, Buy or
// Sell, ISIN, Qnt, denomination, price and the total the bank works out.
const plainDate=value=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(value??''));return m?m[3]+'.'+m[2]+'.'+m[1]:'';};
const twoDecimals=value=>{const [whole,fraction='']=String(value??'0').split('.');return european(whole+'.'+fraction.replace(/0+$/,'').padEnd(2,'0'));};
export function custodyTicketFields(){
 const figure=(name,label)=>'<label>'+label+'<input name="'+name+'" aria-label="'+label+'" required '+FIGURE_FIELD+'></label>';
 return '<input type="hidden" name="cashAccountId"><div class="custody-ticket-fields">'+
  choice('deskConnectionId','Desk',[],'',' required')+choice('ssiConnectionId','SSI for delivery',[],'',' required')+choice('side','Side',[['BUY','Buy'],['SELL','Sell']],'',' required')+
  '<label>ISIN<input name="isin" aria-label="ISIN" required maxlength="12" pattern="[A-Za-z]{2}[A-Za-z0-9]{9}[0-9]" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>'+
  figure('quantity','Qnt')+figure('denomination','Denomination')+
  '<label>Price basis<select name="priceBasis" aria-label="Price basis" required>'+PRICE_BASES.map(([v,t])=>'<option value="'+v+'">'+esc(t)+'</option>').join('')+'</select></label>'+
  figure('price','Price')+'<label>Total<output name="total" aria-label="Total" data-custody-ticket-total>—</output></label>'+
  '<label>Trade date<input type="date" name="tradeDate" aria-label="Trade date" required></label>'+
  '<label>Settlement date<input type="date" name="settlementDate" aria-label="Settlement date" required></label></div>';
}
export function bindCustodyTicket(form,record,today=new Date()){
 const connections=Array.isArray(record?.custody_connections)?record.custody_connections:[],currency=record?.currency_code||'';
 const fill=(name,type)=>{const field=form.elements.namedItem(name);field.insertAdjacentHTML('beforeend',connections.filter(c=>c.type===type).map(c=>'<option value="'+esc(c.connectionId)+'">'+esc(connectionLine(c))+'</option>').join(''));if(field.options.length===2)field.selectedIndex=1;};
 form.elements.namedItem('cashAccountId').value=record?.cash_account_id||'';
 fill('deskConnectionId','TRADE_TICKET');fill('ssiConnectionId','SSI');
 form.elements.namedItem('tradeDate').value=today.toISOString().slice(0,10);
 const fields=form.querySelector('.custody-ticket-fields'),total=fields.querySelector('[data-custody-ticket-total]'),value=name=>plainNumber(form.elements.namedItem(name).value);
 form.elements.namedItem('denomination').closest('label').firstChild.textContent='Denomination ('+currency+')';
 const show=()=>{
  const basis=form.elements.namedItem('priceBasis').value,q=value('quantity'),d=value('denomination'),p=value('price');
  form.elements.namedItem('price').closest('label').firstChild.textContent=basis==='PERCENT'?'Price (%)':'Price ('+currency+')';
  let shown='—';try{if(q&&d&&p)shown=twoDecimals(ticketTotal(q,d,p,basis,currency))+' '+currency;}catch{}
  total.textContent=shown;
 };
 fields.addEventListener('input',show);fields.addEventListener('change',show);show();
}
export function custodyTicketInput(data){
 const input=Object.fromEntries(data);delete input.total;
 input.isin=String(input.isin??'').replace(/\s+/g,'').toUpperCase();
 return input;
}

// The trade ticket as issued (the bank owner: "The trade ticket must be Bloomberg formatting with Qnt, denomination and total and SSi
// for delivery popup window and printable"): Bloomberg's fixed-width ticket lines, black on white, in its own popup window that
// prints only the ticket. Its top line moves the window; Print and Close sit at its foot, away from the upper corners.
const issuedAt=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?'':plainDate(d.toISOString())+' '+d.toISOString().slice(11,16)+' UTC';};
export function custodyTicketHtml(t){
 const currency=t.currency_code||'',ssi=t.ssi||{},desk=t.desk||{},ssiType=custodyType('SSI'),deskType=custodyType('TRADE_TICKET');
 const lines=list=>'<dl class="custody-ticket-grid">'+list.filter(([,v])=>v).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl>';
 return '<article class="custody-ticket" data-custody-ticket="'+esc(t.ticket_id)+'">'+
  '<p class="custody-ticket-head" data-custody-ticket-handle><strong>TRADE TICKET</strong><span>'+esc(ticketNumber(t.ticket_number))+'</span></p>'+
  '<p class="custody-ticket-line"><strong>'+esc(t.side)+'</strong> <span>'+esc(t.isin)+'</span></p>'+
  lines([['SIDE',t.side],['ISIN',t.isin],['QNT',money(t.quantity)],['DENOMINATION',twoDecimals(t.denomination)+' '+currency],
   ['PRICE',t.price_basis==='PERCENT'?money(t.price)+' %':money(t.price)+' '+currency],['TOTAL',twoDecimals(t.total)+' '+currency],
   ['TRADE DATE',plainDate(t.trade_date)],['SETTLE DATE',plainDate(t.settlement_date)],['NOSTRO',[t.institution_name,currency].filter(Boolean).join(' · ')]])+
  '<h3>SSI FOR DELIVERY</h3>'+lines(ssiType.fields.map(f=>[f.label.toUpperCase(),ssi[f.key]]))+
  '<h3>DESK</h3>'+lines(deskType.fields.map(f=>[f.label.toUpperCase(),f.kind==='choice'&&desk[f.key]?optionLabel(deskType,f.key,desk[f.key]):desk[f.key]]))+
  '<p class="custody-ticket-issued">ISSUED '+esc(issuedAt(t.created_at))+'</p></article>';
}
export function custodyTicketsTable(rows=[]){
 if(!rows.length)return '';
 return '<details class="panel" data-custody-tickets><summary class="panel-header"><h2>Trade tickets</h2><span>'+rows.length+' tickets</span></summary>'+
  '<div class="table-wrap"><table><thead><tr><th>Ticket</th><th>Trade date</th><th>NOSTRO</th><th>Side</th><th>ISIN</th><th>Qnt</th><th>Total</th><th>Settle date</th><th></th></tr></thead><tbody>'+
  rows.map(t=>'<tr><td>'+esc(ticketNumber(t.ticket_number))+'</td><td>'+esc(plainDate(t.trade_date))+'</td><td>'+esc(t.institution_name)+'</td><td>'+esc(t.side)+'</td><td>'+esc(t.isin)+'</td>'+
   '<td>'+esc(money(t.quantity))+'</td><td>'+esc(twoDecimals(t.total)+' '+t.currency_code)+'</td><td>'+esc(plainDate(t.settlement_date))+'</td>'+
   '<td><button type="button" data-custody-ticket-open="'+esc(t.ticket_id)+'">Open</button></td></tr>').join('')+'</tbody></table></div></details>';
}
export function createCustodyTickets({root=document,print}={}){
 let dialog=null,returnFocus=null;
 const close=()=>{const own=dialog;dialog=null;if(own){if(own.open)own.close();own.remove();}if(returnFocus?.isConnected)returnFocus.focus();returnFocus=null;};
 function open(ticket,trigger){
  close();if(!ticket)return null;returnFocus=trigger||root.activeElement;
  const own=root.createElement('dialog');own.className='custody-ticket-dialog';own.dataset.custodyTicketDialog='';own.setAttribute('aria-label','Trade ticket '+ticketNumber(ticket.ticket_number));
  own.innerHTML=custodyTicketHtml(ticket)+'<div class="custody-ticket-actions"><button type="button" data-custody-ticket-print>Print</button><button type="button" data-custody-ticket-close>Close</button></div>';
  dialog=own;root.body.append(own);own.oncancel=event=>{event.preventDefault();close();};
  own.querySelector('[data-custody-ticket-close]').onclick=close;
  const view=root.defaultView;own.querySelector('[data-custody-ticket-print]').onclick=()=>(print||(()=>view.print()))();
  showBankDialog(own);
  const handle=own.querySelector('[data-custody-ticket-handle]');
  handle.onpointerdown=event=>{
   if(event.button!==0)return;
   const box=own.getBoundingClientRect(),x=event.clientX,y=event.clientY;handle.setPointerCapture(event.pointerId);
   handle.onpointermove=move=>{
    if(!handle.hasPointerCapture(move.pointerId))return;
    own.style.margin='0';own.style.left=Math.max(0,Math.min(view.innerWidth-box.width,box.left+move.clientX-x))+'px';own.style.top=Math.max(0,Math.min(view.innerHeight-box.height,box.top+move.clientY-y))+'px';
   };
   const release=move=>{if(handle.hasPointerCapture(move.pointerId))handle.releasePointerCapture(move.pointerId);handle.onpointermove=null;};
   handle.onpointerup=release;handle.onpointercancel=release;
  };
  return own;
 }
 function bind(container,rows){container.querySelectorAll('[data-custody-ticket-open]').forEach(button=>button.onclick=()=>open(rows().find(t=>t.ticket_id===button.dataset.custodyTicketOpen),button));}
 return {open,close,bind};
}
