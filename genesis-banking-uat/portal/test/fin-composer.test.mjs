import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {migrate} from '../src/migrate.mjs';
import {AccountManagement} from '../src/account-management.mjs';
import {suspenseAccount} from '../src/crypto-suspense.mjs';
import {FinTerminal} from '../src/fin-terminal.mjs';
import {createBankServer} from '../server.mjs';
import {finTerminalOwner} from './helpers/fin-example.mjs';
import {startFinTerminal} from '../public/fin-terminal.mjs';
import {buildFinMessage,normalizeForm} from '../public/fin-message.mjs';
import {exampleForm} from './helpers/fin-example.mjs';
import {european,plainNumber} from '../public/european-number.mjs';

// Requested by the bank owner with the FinTerminal ISO 20022 specification, screen 1 "FIN - ISO 20022 Composer": "live two-way
// XML synchronization", XSD validation, the UETR made and a duplicate refused, drafts. The window talks to the real bank server.
const admin={id:'fin-composer-admin',username:'fin-composer',admin:true};
let pool,db,server,base,cookie,commonEur,commonUsd,nostroEur,nostroUsd,walletUsdc,walletEurc;
const sent=[];
before(async()=>{
 if(process.env.TEST_DATABASE_URL){const url=new URL(process.env.TEST_DATABASE_URL);assert.equal(url.pathname,'/avispay_ci');
  pool=new pg.Pool({connectionString:url.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();let connections=Promise.resolve();pool={query:(...args)=>db.query(...args),connect:async()=>{
  const previous=connections;let release;connections=new Promise(resolve=>{release=resolve});await previous;
  return {query:(...args)=>db.query(...args),exec:(...args)=>db.exec(...args),release};
 }};}
 const connection=await pool.connect();try{await migrate(connection)}finally{connection.release()}
 // Step 3's accounts: Common accounts in euros and dollars, a NOSTRO account in each, and Suspense wallets.
 const bank=new AccountManagement(pool,{directory:{env:{}}});
 [commonEur,commonUsd]=(await bank.openAccount(admin,{accountType:'COMMON',fullName:'Example Common',currencies:['EUR','USD']},randomUUID())).managedAccounts;
 nostroEur=await bank.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName:'Example NOSTRO',bic:'EXMPCHZZXXX',accountNumber:'NOSTRO-EXAMPLE-1',currency:'EUR'},randomUUID());
 nostroUsd=await bank.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName:'Example Dollar NOSTRO',bic:'EXMPUS33XXX',accountNumber:'NOSTRO-EXAMPLE-2',currency:'USD'},randomUUID());
 // The "+" wallets: the bank's Suspense wallets (src/crypto-suspense.mjs), with the bank's receiving address on their chain.
 walletUsdc=await suspenseAccount(pool,{currency:'USDC',network:'ETHEREUM'});walletEurc=await suspenseAccount(pool,{currency:'EURC',network:'SOLANA'});
 await suspenseAccount(pool,{currency:'AG',network:'ETHEREUM'});
 for(const [network,address] of [['ETHEREUM','0x2222222222222222222222222222222222222222'],['SOLANA','ExampleSolanaComposerAddress44444444444444']])
  await pool.query('INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,$1,$2,true)',[network,address]);
 server=createBankServer({pool,authenticate:async()=>admin,finTerminalAccess:async()=>finTerminalOwner,secureCookies:false});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:admin.username,password:'fixture'})});
 assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
});
after(async()=>{await new Promise(resolve=>server.close(resolve));if(db)await db.close();else await pool.end();});

const until=async(ready,what='the composer')=>{const end=Date.now()+8000;while(!ready()){if(Date.now()>end)assert.fail('waited for '+what);await new Promise(resolve=>setTimeout(resolve,20));}};
async function composer(){
 const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
 const dom=new JSDOM(html,{url:base+'/fin-terminal'}),doc=dom.window.document;
 // The window's own requests, as the browser sends them: the bank's sign-in cookie, from its own address.
 let held=null,holding='/api/fin-terminal/validate';
 const fetcher=async(path,init={})=>{
  sent.push({path,method:init.method||'GET',headers:init.headers||{}});
  if(held&&path===holding)await held;
  return fetch(base+path,{...init,headers:{...init.headers,cookie,origin:base}});
 };
 const terminal=await startFinTerminal({root:doc,fetcher,windowApi:dom.window});
 const $=selector=>doc.querySelector(selector),field=name=>$('[data-fin-field="'+name+'"]');
 // No action under way: Transact is not counted, as it waits for a message to transact (paintTransact).
 const idle=()=>![...doc.querySelectorAll('.fin-actions button:not([data-fin-transact])')].some(button=>button.disabled);
 const page={dom,doc,$,field,terminal,xml:$('[data-fin-xml]'),verdict:()=>$('[data-fin-xsd]').textContent,state(){
   const status=$('[data-fin-draft-state]').textContent;
   const list=$('[data-fin-drafts]');
   if(!list.value)return status;
   const number=list.selectedOptions[0].textContent.split(' · ')[0];
   assert.match(number,/^\d{8}-\d{4}-\d{4,}$/);
   const prefix='#'+number+' · ';
   assert.ok(status.startsWith(prefix),status);
   return status.slice(prefix.length);
  },
  errors:()=>[...doc.querySelectorAll('[data-fin-errors] li')].map(item=>item.textContent),
  type(name,value){const input=field(name);input.value=value;input.dispatchEvent(new dom.window.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));},
  // The amount as a person types it, the European way (1.250.000,00); the message keeps 1250000.00.
  fill(form){for(const [name,value] of Object.entries(form)){const typed=name==='amount'&&value?european(value):value;if(name!=='uetr'&&field(name).value!==typed)page.type(name,typed);}},
  // The form's own message: every field as written, the amount as the message keeps it.
  form:()=>Object.fromEntries([...doc.querySelectorAll('[data-fin-field]')].map(input=>[input.dataset.finField,input.dataset.finField==='amount'?plainNumber(input.value)??'':input.value])),
  async writeXml(text){page.xml.value=text;page.xml.dispatchEvent(new dom.window.Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,360));},
  async press(selector){await until(idle);$(selector).click();await new Promise(resolve=>setTimeout(resolve,0));await until(idle,selector);},
  // The schema check - or another request named - waits until released: what happens while it is under way.
  holdChecks(path='/api/fin-terminal/validate'){let release;holding=path;held=new Promise(resolve=>{release=resolve});return ()=>{held=null;release();};},
  idle:()=>until(idle),
  pick(name,value){const select=$('[data-fin-choice="'+name+'"]');select.value=value;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}));},
  async choose(draftId){await until(idle);const list=$('[data-fin-drafts]');list.value=draftId;list.dispatchEvent(new dom.window.Event('change',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));await until(idle,'the draft');},
  close(){dom.window.close();}};
 await until(()=>!$('[data-fin-terminal]').hidden&&page.xml.value,'the terminal');
 return page;
}
const uetrOf=xml=>/<UETR>([^<]*)<\/UETR>/.exec(xml)?.[1];

// The bank owner: "The currency is the welcome to be processed and that is the selector for showing the available NOSTRO and Common -
// Suspens accounts".
test('Currency is chosen from the currencies the NOSTRO and Common/Suspense accounts hold, showing that currency\'s accounts; a message in another shows its own',async()=>{
 const page=await composer();try{
  const currency=page.field('currency'),texts=name=>[...page.$('[data-fin-choice="'+name+'"]').options].slice(1).map(item=>item.textContent);
  await until(()=>currency.options.length>1,'the currencies');
  assert.deepEqual([currency.tagName,[...currency.options].map(item=>item.value),currency.value],['SELECT',['EUR','USD'],'EUR']);
  assert.ok(texts('bookingAccountId').length&&texts('bookingAccountId').every(text=>text.endsWith(' · EUR')));
  page.type('currency','USD');
  assert.match(page.xml.value,/Ccy="USD"/);
  assert.ok(texts('bookingAccountId').length&&texts('bookingAccountId').every(text=>text.endsWith(' · USD')));
  assert.ok(texts('nostroAccountId').length&&texts('nostroAccountId').every(text=>text.includes(' · USD')));
  // A message written in a currency no account holds keeps it, shown as it is: no account to choose in it.
  await page.writeXml(page.xml.value.replace(/Ccy="USD"/,'Ccy="JPY"'));
  assert.deepEqual([currency.value,currency.querySelector('[data-fin-extra]')?.value,texts('bookingAccountId'),texts('nostroAccountId')],['JPY','JPY',[],[]]);
 }finally{page.close();}
});

test('a new message: its own UETR and message ID, the spec\'s defaults, and its XML beside it',async()=>{
 const page=await composer();try{
  const uetr=page.field('uetr').value;
  assert.match(uetr,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);assert.equal(page.field('uetr').readOnly,true);
  assert.equal(uetrOf(page.xml.value),uetr);assert.match(page.field('businessMessageId').value,/^FT\d{14}[A-Z0-9]{4}$/);
  // Its NOSTRO by default (the bank owner: "the nostro is selected by the currency not by the BIC and default we are using
  // Tunisia"): here the only one in euros, the message settled through it.
  await until(()=>page.$('[data-fin-choice="nostroAccountId"]').value===nostroEur.id,'the default NOSTRO');
  assert.deepEqual(['messageType','priority','currency','chargeBearer','settlement','settlementAccount','endToEndId'].map(name=>page.field(name).value),
   ['pacs.008.001.08','HIGH/URGP','EUR','SHAR','INDA','NOSTRO-EXAMPLE-1','NOTPROVIDED']);
  assert.equal(page.verdict(),'XSD: not checked');assert.equal(page.state(),'New message');
  // Every field of the form is written in the XML from the start, the form and the XML the same message.
  assert.equal(page.xml.value,buildFinMessage(page.form()));
  // One press makes a new UETR, in the form and in the XML.
  page.$('[data-fin-new-uetr]').click();
  assert.notEqual(page.field('uetr').value,uetr);assert.equal(uetrOf(page.xml.value),page.field('uetr').value);
  // Only what is real: with no peer bank registered here, no connection or session is shown (screen A, step 4), and nothing is
  // dispatched - Execute & Dispatch (step 3b, fin-cash-wire.test.mjs) waits for a peer server; the 4-Eyes switch has its own (3a,
  // fin-terminal-access.test.mjs).
  assert.equal(page.$('[data-fin-peer-link]').textContent,'Peer link: NOT CONNECTED');
  assert.doesNotMatch(page.doc.body.textContent,/(?<!NOT )CONNECTED|mTLS|PEER_ACK|UNLOCKED|pacs\.008 SENT|NOSTRO & Core Synced/i);
  const wirePeer=page.$('[data-fin-wire-peer]');await until(()=>wirePeer.querySelectorAll('optgroup').length===3,'the Cash Wire panel');
  assert.equal(page.$('[data-fin-wire-send]').disabled,true);assert.deepEqual([wirePeer.value,wirePeer.selectedOptions[0]?.textContent],['','None registered']);
  assert.deepEqual([...wirePeer.querySelectorAll('optgroup')].map(group=>group.label+': '+group.textContent),['IP-to-IP: None registered','API: None registered','ISO 20022: None registered']);
 }finally{page.close();}
});

test('the form and the XML are kept in step both ways: typed in one, it is in the other',async()=>{
 const page=await composer();try{
  page.fill(exampleForm());
  assert.equal(page.xml.value,buildFinMessage({...exampleForm(),uetr:page.field('uetr').value,businessMessageId:page.field('businessMessageId').value,createdAt:page.field('createdAt').value}));
  assert.equal(page.state(),'New message · not saved');
  // Typed in the XML, a moment later in the form.
  await page.writeXml(page.xml.value.replace('>1250000.00<','>990.50<').replace('<Nm>Example Creditor SARL</Nm>','<Nm>Another Creditor &amp; Co</Nm>'));
  assert.equal(page.field('amount').value,'990,50');assert.equal(page.field('creditorName').value,'Another Creditor & Co');
  // A choice the list does not have is shown as it is in the XML.
  await page.writeXml(page.xml.value.replace('<ChrgBr>SHAR</ChrgBr>','<ChrgBr>OTHR</ChrgBr>'));
  assert.equal(page.field('chargeBearer').value,'OTHR');
  page.type('chargeBearer','DEBT');assert.match(page.xml.value,/<ChrgBr>DEBT<\/ChrgBr>/);assert.equal(page.field('chargeBearer').querySelector('[data-fin-extra]'),null);
  // XML that does not read leaves the form as it is and says why; written right again, it goes on.
  const good=page.xml.value;
  await page.writeXml(good.replace('</Envelope>',''));
  assert.match(page.verdict(),/^XML: /);assert.equal(page.field('amount').value,'990,50');
  await page.writeXml(good.replace('>990.50<','>991.00<'));
  assert.equal(page.verdict(),'XSD: not checked');assert.equal(page.field('amount').value,'991,00');
  // Left, the XML is set out again as the form gives it; written in small letters, the codes are in capitals.
  await page.writeXml(page.xml.value.replace(/<BICFI>EXMPDEFFXXX<\/BICFI>/g,'<BICFI>exmpdeffxxx</BICFI>').replace(/\n\s+/g,''));
  page.xml.dispatchEvent(new page.dom.window.Event('blur'));
  assert.equal(page.xml.value,buildFinMessage(page.form()));
  assert.match(page.xml.value,/<BICFI>EXMPDEFFXXX<\/BICFI>/);
 }finally{page.close();}
});

test('Validate XML: the official schemas\' findings, and a field\'s own finding at that field',async()=>{
 const page=await composer();try{
  page.fill(exampleForm());
  await page.press('[data-fin-validate]');
  assert.equal(page.verdict(),'XSD: PASSED');assert.deepEqual(page.errors(),[]);assert.equal(page.$('[data-fin-xsd]').dataset.state,'passed');
  page.type('senderBic','BAD');page.type('amount','0,00');const iban=exampleForm().debtorIban;page.type('debtorIban',iban.slice(0,-1)+((Number(iban.at(-1))+1)%10));
  assert.equal(page.verdict(),'XSD: not checked');
  await page.press('[data-fin-validate]');
  assert.equal(page.verdict(),'XSD: FAILED');
  assert.ok(page.errors().includes('Interbank Settlement Amount: The amount is a number above zero with at most five decimals.'),page.errors().join('\n'));
  assert.ok(page.errors().some(error=>/^AppHdr: Element 'BICFI': \[facet 'pattern'\] The value 'BAD'/.test(error)),page.errors().join('\n'));
  // Any account number is taken (the bank owner: "Accept all account numbers"): an IBAN whose check digits do not match is no finding.
  assert.ok(!page.errors().some(error=>/Sender Account|IBAN/.test(error)),page.errors().join('\n'));
  assert.equal(page.field('amount').getAttribute('aria-invalid'),'true');assert.equal(page.field('debtorIban').hasAttribute('aria-invalid'),false);
  // Only part of a message - the transfer without its header - is no message (reported directly: "XSD: PASSED" for a part).
  page.type('senderBic','EXMPDEFFXXX');page.type('debtorIban',iban);page.type('amount',european(exampleForm().amount));const whole=page.xml.value;
  await page.writeXml(whole.slice(whole.indexOf('<Document'),whole.indexOf('</Document>')+'</Document>'.length));
  await page.press('[data-fin-validate]');
  assert.equal(page.verdict(),'XSD: FAILED');
  assert.deepEqual(page.errors(),["XML: Element 'Document': Not the message's envelope. Expected is ( Envelope ), with the AppHdr and the Document inside."]);
  // Every change asks the window's own requests to carry the bank's CSRF token.
  assert.ok(sent.filter(request=>request.method==='POST').every(request=>request.headers['x-csrf-token']));
 }finally{page.close();}
});

// The bank owner's amendments: "Remove LEI register ... instead must be address", "Authority Country both fields must be selectors",
// "Reporting codes are a selector", "Accept all account numbers".
test('addresses instead of LEIs, any account number, and the Authority Country\'s two selectors: every country and the 26 reporting codes',async()=>{
 const page=await composer();try{
  const label=name=>page.field(name).closest('label').querySelector('span').textContent;
  assert.deepEqual(['debtorIban','creditorIban','intermediaryAddress','debtorStreet','creditorStreet'].map(label),
   ['Sender Account','Beneficiary Account','Intermediary Agent Address','Street N°','Street N°']);
  assert.equal(page.doc.querySelector('[data-fin-field$="Lei"]'),null);
  const country=page.field('regulatoryCountry'),code=page.field('regulatoryCode');
  assert.deepEqual([country.tagName,code.tagName,country.options.length,code.options.length],['SELECT','SELECT',251,27]);
  assert.deepEqual([...code.options].slice(0,3).map(option=>option.textContent),['—','SALA · Salary Payment','PENS · Pension Payment']);
  assert.equal(code.options[26].textContent,'OTHR · Other');
  assert.deepEqual(['CH','TN','XK'].map(value=>[...country.options].find(option=>option.value===value).textContent),['CH · Switzerland','TN · Tunisia','XK · Kosovo']);
  page.fill({...exampleForm(),regulatoryCountry:'CH',regulatoryCode:'TREA',creditorIban:'0012-345678-90'});
  const flat=page.xml.value.replace(/\n\s*/g,'');
  assert.ok(flat.includes('<Authrty><Ctry>CH</Ctry></Authrty><Dtls><Cd>TREA</Cd>'),flat);
  assert.ok(flat.includes('<CdtrAcct><Id><Othr><Id>0012-345678-90</Id></Othr></Id></CdtrAcct>'),flat);
  assert.ok(flat.includes('<Dbtr><Nm>Example Debtor GmbH</Nm><PstlAdr><StrtNm>Examplestrasse 2</StrtNm><PstCd>8000</PstCd><TwnNm>Example Town</TwnNm><Ctry>CH</Ctry></PstlAdr></Dbtr>'),flat);
  await page.press('[data-fin-validate]');assert.equal(page.verdict(),'XSD: PASSED',page.errors().join('\n'));
  // A code the XML holds that the list does not offer is shown as it is.
  await page.writeXml(page.xml.value.replace('<Cd>TREA</Cd>','<Cd>INF</Cd>'));
  assert.deepEqual([code.value,code.selectedOptions[0].textContent],['INF','INF']);
 }finally{page.close();}
});

test('the settlement account is the chosen NOSTRO\'s only: selected by either control and gone with it; the Receiver BIC is never the NOSTRO\'s',async()=>{
 // The bank owner: "Nostro accounts are registered and must select via the listed NOSTROS and no need any further check", and "the
 // nostro is selected by the currency not by the BIC".
 const page=await composer();try{
  const nostro=page.$('[data-fin-choice="nostroAccountId"]'),values=()=>['receiverBic','settlement','settlementAccount'].map(name=>page.field(name).value);
  await until(()=>nostro.value===nostroEur.id,'the default NOSTRO');
  const settlement=page.field('settlementAccount');
  assert.equal(settlement.tagName,'SELECT');
  assert.deepEqual([...settlement.options].map(item=>item.value),['','NOSTRO-EXAMPLE-1']);
  assert.deepEqual(values(),['','INDA','NOSTRO-EXAMPLE-1']);
  page.type('settlementAccount','');
  assert.equal(nostro.value,'');
  assert.doesNotMatch(page.xml.value,/<SttlmAcct>/);
  page.type('settlementAccount','NOSTRO-EXAMPLE-1');
  assert.equal(nostro.value,nostroEur.id);
  assert.match(page.xml.value,/<Id>NOSTRO-EXAMPLE-1<\/Id>/);
  // Another settlement method written lets the NOSTRO go with its account; chosen again, it writes them, the Receiver BIC as written.
  page.fill(exampleForm());assert.deepEqual([nostro.value,...values()],['','SMPLFRPPXXX','CLRG/TGT','']);
  page.pick('nostroAccountId',nostroEur.id);
  assert.deepEqual(values(),['SMPLFRPPXXX','INDA','NOSTRO-EXAMPLE-1']);
  page.pick('nostroAccountId','');
  assert.deepEqual(values(),['SMPLFRPPXXX','INDA','']);assert.doesNotMatch(page.xml.value,/NOSTRO-EXAMPLE-1|<SttlmAcct>/);
  assert.equal(page.state(),'New message · not saved');
  // Written in the XML instead, another settlement account lets the NOSTRO go and goes with it (review finding).
  page.pick('nostroAccountId',nostroEur.id);
  await page.writeXml(page.xml.value.replace('<Id>NOSTRO-EXAMPLE-1</Id>','<Id>NOSTRO-OTHER-9</Id>'));
  assert.deepEqual([nostro.value,page.field('settlementAccount').value],['','']);assert.doesNotMatch(page.xml.value,/NOSTRO-OTHER-9|<SttlmAcct>/);
  // Written without any NOSTRO chosen, it does not stay either.
  await page.writeXml(page.xml.value.replace('<SttlmMtd>INDA</SttlmMtd>','<SttlmMtd>INDA</SttlmMtd><SttlmAcct><Id><Othr><Id>NOSTRO-OTHER-9</Id></Othr></Id></SttlmAcct>'));
  assert.equal(page.field('settlementAccount').value,'');assert.doesNotMatch(page.xml.value,/NOSTRO-OTHER-9/);
 }finally{page.close();}
});

test('a check that answers after the message was changed is not shown as this message\'s (review finding)',async()=>{
 const page=await composer();try{
  page.fill(exampleForm());
  const release=page.holdChecks();
  page.$('[data-fin-validate]').click();await new Promise(resolve=>setTimeout(resolve,50));
  // Written while the check is under way: the message shown is no longer the one checked.
  page.type('amount','2,00');assert.equal(page.verdict(),'XSD: not checked');
  release();await page.idle();
  assert.equal(page.verdict(),'XSD: not checked');assert.equal(page.$('[data-fin-xsd]').dataset.state,'unchecked');
  await page.press('[data-fin-validate]');assert.equal(page.verdict(),'XSD: PASSED');
 }finally{page.close();}
});

test('drafts: saved, saved again with its revision, listed, opened again - and a message is kept before another replaces it',async()=>{
 const page=await composer();try{
  page.fill(exampleForm());
  await page.press('[data-fin-save]');
  assert.equal(page.state(),'Draft saved · revision 1');assert.equal(page.verdict(),'XSD: PASSED');
  const list=page.$('[data-fin-drafts]'),draftId=list.value,uetr=page.field('uetr').value;
  assert.match(draftId,/^[0-9a-f-]{36}$/);assert.match(list.selectedOptions[0].textContent,/^\d{8}-\d{4}-\d{4,} · XSD ✓ · 1\.250\.000,00 EUR · Example Creditor SARL · .+$/);
  page.type('amount','2.000,00');assert.equal(page.state(),'Draft · changes not saved');
  await page.press('[data-fin-save]');assert.equal(page.state(),'Draft saved · revision 2');
  await page.press('[data-fin-new]');
  assert.equal(page.state(),'New message');assert.equal(list.value,'');assert.equal(page.field('amount').value,'');assert.notEqual(page.field('uetr').value,uetr);
  // Written and not saved: choosing the draft keeps this message as a draft of its own first.
  page.fill({...exampleForm(),creditorName:'Second Creditor'});
  await page.choose(draftId);
  assert.equal(page.state(),'Draft saved · revision 2');assert.equal(page.field('uetr').value,uetr);assert.equal(page.field('amount').value,'2.000,00');
  assert.equal(page.verdict(),'XSD: PASSED');
  const rows=(await pool.query('SELECT form FROM avis_core_v2.fin_terminal_drafts ORDER BY created_at')).rows.map(row=>row.form.creditorName);
  assert.deepEqual(rows.slice(-2),['Example Creditor SARL','Second Creditor']);
  assert.equal(list.options.length,3);
 }finally{page.close();}
});

test('a UETR another payment or draft already has is refused with its reason at its field; a new UETR saves',async()=>{
 const page=await composer();try{
  page.fill(exampleForm());await page.press('[data-fin-save]');
  const taken=page.field('uetr').value,draftId=page.$('[data-fin-drafts]').value;
  await page.press('[data-fin-new]');page.fill(exampleForm());
  // The UETR written in the XML is the form's UETR.
  await page.writeXml(page.xml.value.replace(/<UETR>[^<]+<\/UETR>/,'<UETR>'+taken+'</UETR>'));
  assert.equal(page.field('uetr').value,taken);
  await page.press('[data-fin-save]');
  assert.equal(page.verdict(),'This UETR is already used by another payment or draft. Make a new UETR.');
  assert.equal(page.field('uetr').getAttribute('aria-invalid'),'true');assert.equal(page.state(),'New message · not saved');
  // A message that cannot be kept is not replaced by another; asked for that other once more, it is.
  await page.choose(draftId);
  assert.equal(page.state(),'New message · not saved');assert.equal(page.field('uetr').value,taken);assert.match(page.verdict(),/already used/);
  await page.choose(draftId);
  assert.equal(page.state(),'Draft saved · revision 1');assert.equal(page.$('[data-fin-drafts]').value,draftId);assert.equal(page.field('uetr').getAttribute('aria-invalid'),null);
  // Made new with one press, the UETR saves.
  await page.press('[data-fin-new]');page.fill(exampleForm());
  await page.writeXml(page.xml.value.replace(/<UETR>[^<]+<\/UETR>/,'<UETR>'+taken+'</UETR>'));
  page.$('[data-fin-new-uetr]').click();assert.notEqual(page.field('uetr').value,taken);assert.equal(uetrOf(page.xml.value),page.field('uetr').value);
  await page.press('[data-fin-save]');assert.equal(page.state(),'Draft saved · revision 1');assert.equal(page.verdict(),'XSD: PASSED');
  assert.notEqual(page.$('[data-fin-drafts]').value,draftId);
 }finally{page.close();}
});

test('Accounts: a Common or Suspense account and a NOSTRO account write the message\'s fields and are kept with the draft; an outgoing message has no FIAT Converter',async()=>{
 const page=await composer();try{
  const select=name=>page.$('[data-fin-choice="'+name+'"]'),texts=name=>[...select(name).options].map(item=>item.textContent);
  const chosen=()=>['bookingAccountId','nostroAccountId'].map(name=>select(name).value);
  await until(()=>select('bookingAccountId').options.length>1,'the accounts');
  // In euros: the euro accounts. The money leaves: no conversion and no bank fee.
  assert.deepEqual(texts('bookingAccountId'),['—','Example Common · '+commonEur.abiqIban+' · EUR']);
  assert.deepEqual(texts('nostroAccountId'),['—','Example NOSTRO · NOSTRO-EXAMPLE-1 · EUR']);
  assert.deepEqual(['[data-fin-converter-row]','[data-fin-rate]','[data-fin-fee-row]'].map(part=>page.$(part).hidden),[true,true,true]);
  page.fill(exampleForm());
  page.pick('bookingAccountId',commonEur.id);
  const account=(await new FinTerminal(pool).accounts(admin)).bookingAccounts.find(item=>item.accountId===commonEur.id);
  assert.deepEqual(['debtorName','debtorIban','debtorAgentBic'].map(name=>page.field(name).value),[account.institution,account.iban,account.bic]);
  assert.ok(page.xml.value.includes('<IBAN>'+account.iban+'</IBAN>'));
  page.type('settlementAccount','NOSTRO-EXAMPLE-1');
  assert.equal(select('nostroAccountId').value,nostroEur.id);
  assert.deepEqual(['receiverBic','settlement','settlementAccount'].map(name=>page.field(name).value),['SMPLFRPPXXX','INDA','NOSTRO-EXAMPLE-1']);
  assert.ok(page.xml.value.replace(/\n\s*/g,'').includes('<SttlmInf><SttlmMtd>INDA</SttlmMtd><SttlmAcct><Id><Othr><Id>NOSTRO-EXAMPLE-1</Id></Othr></Id></SttlmAcct></SttlmInf>'));
  assert.equal(page.state(),'New message · not saved');
  await page.press('[data-fin-save]');assert.equal(page.state(),'Draft saved · revision 1');assert.equal(page.verdict(),'XSD: PASSED');
  const draftId=page.$('[data-fin-drafts]').value;
  // A new message has the NOSTRO by default only; nothing is written in it, so the draft opened next replaces it as it is.
  await page.press('[data-fin-new]');assert.deepEqual([...chosen(),page.state()],['',nostroEur.id,'New message']);
  await page.choose(draftId);assert.deepEqual(chosen(),[commonEur.id,nostroEur.id]);
  // A field that names a chosen account, written otherwise, lets that account go; the other stays (review finding).
  page.type('debtorAgentBic','EXMPDEFFXXX');assert.deepEqual(chosen(),['',nostroEur.id]);
  await page.writeXml(page.xml.value.replace('<Id>NOSTRO-EXAMPLE-1</Id>','<Id>NOSTRO-OTHER-9</Id>'));assert.deepEqual(chosen(),['','']);
  page.pick('bookingAccountId',commonEur.id);page.pick('nostroAccountId',nostroEur.id);assert.deepEqual(chosen(),[commonEur.id,nostroEur.id]);
  // Another currency: the accounts chosen in euros are let go with the fields they wrote, the dollar ones are offered and the
  // dollar NOSTRO chosen by default (review finding).
  page.type('currency','USD');
  assert.deepEqual(chosen(),['',nostroUsd.id]);
  assert.deepEqual(['debtorName','debtorIban','debtorAgentBic','receiverBic','settlementAccount','settlement'].map(name=>page.field(name).value),['','','','SMPLFRPPXXX','NOSTRO-EXAMPLE-2','INDA']);
  assert.doesNotMatch(page.xml.value,/NOSTRO-EXAMPLE-1|EXMPCHZZXXX/);
  assert.deepEqual(texts('bookingAccountId'),['—','Example Common · '+commonUsd.abiqIban+' · USD']);
  assert.deepEqual(texts('nostroAccountId'),['—','Example Dollar NOSTRO · NOSTRO-EXAMPLE-2 · USD']);
 }finally{page.close();}
});

// The bank owner: "We now register an incoming transfer so AVISPay PLC is the receiver".
test('Incoming: the chosen account is the creditor; the NOSTRO is where the bank books it and writes nothing in the message; registered, the transfer is kept as it is',async()=>{
 const page=await composer();try{
  const select=name=>page.$('[data-fin-choice="'+name+'"]'),turn=page.$('[data-fin-direction]'),register=page.$('[data-fin-register]'),save=page.$('[data-fin-save]');
  const values=names=>names.map(name=>page.field(name).value);
  await until(()=>select('bookingAccountId').options.length>1,'the accounts');
  assert.deepEqual([turn.value,register.hidden],['OUTGOING',true]);
  page.fill(exampleForm());page.pick('bookingAccountId',commonEur.id);page.pick('nostroAccountId',nostroEur.id);
  const account=(await new FinTerminal(pool).accounts(admin)).bookingAccounts.find(item=>item.accountId===commonEur.id);
  // Turned to incoming, the chosen accounts go to the other side; what they wrote as the debtor's is emptied for the sender's own.
  // The NOSTRO stays chosen and lets go of the settlement account it wrote: the sender and its settlement are the sender's.
  turn.value='INCOMING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));
  assert.equal(register.hidden,false);
  assert.deepEqual(values(['creditorName','creditorIban','creditorAgentBic','receiverBic']),[account.institution,account.iban,account.bic,account.bic]);
  assert.deepEqual(values(['senderBic','settlement','settlementAccount']),['EXMPDEFFXXX','INDA','']);
  assert.deepEqual(values(['debtorName','debtorIban','debtorAgentBic']),['','','']);
  assert.deepEqual([select('bookingAccountId').value,select('nostroAccountId').value],[commonEur.id,nostroEur.id]);
  page.fill({debtorName:'Example Debtor GmbH',debtorIban:exampleForm().debtorIban,debtorAgentBic:'EXMPDEFFXXX'});
  await page.press('[data-fin-register]');
  assert.deepEqual([page.state(),page.verdict()],['Incoming booked · ACSC','XSD: PASSED']);
  assert.deepEqual([register.hidden,save.hidden,turn.disabled],[true,true,true]);
  const list=page.$('[data-fin-drafts]'),draftId=list.value;
  assert.match(list.selectedOptions[0].textContent,/^\d{8}-\d{4}-\d{4,} · XSD ✓ · Incoming booked · 1\.250\.000,00 EUR · Example Debtor GmbH · /);
  // A new message is outgoing again; the registered transfer opens as it was kept.
  await page.press('[data-fin-new]');
  assert.deepEqual([turn.value,turn.disabled,register.hidden,save.hidden],['OUTGOING',false,true,false]);
  await page.choose(draftId);
  assert.deepEqual([turn.value,page.state(),register.hidden,save.hidden],['INCOMING','Incoming booked · ACSC',true,true]);
  assert.deepEqual(values(['creditorIban','senderBic','settlement']),[account.iban,'EXMPDEFFXXX','INDA']);
 }finally{page.close();}
});

test('the bank serves the composer\'s programs from its own address under its own policy',async()=>{
 for(const file of ['fin-composer.mjs','fin-message.mjs']){
  const response=await fetch(base+'/'+file);assert.equal(response.status,200,file);assert.match(response.headers.get('content-type'),/^text\/javascript/);
  assert.match(response.headers.get('content-security-policy'),/script-src 'self'; style-src 'self'/);
  assert.equal(await response.text(),await readFile(new URL('../public/'+file,import.meta.url),'utf8'));
 }
 assert.equal(normalizeForm(exampleForm()).debtorIban,exampleForm().debtorIban);
});

// The bank owner: "the nostro is selected by the currency not by the BIC and default we are using Tunisia".
test('the NOSTRO by default: the currency\'s only one, or of several the one at the Tunisian bank - none of several elsewhere; one let go by hand stays let go',async()=>{
 const bank=new AccountManagement(pool,{directory:{env:{}}});
 const nostro=(institutionName,bic,accountNumber,currency)=>bank.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName,bic,accountNumber,currency},randomUUID());
 await nostro('Example Pound NOSTRO','EXMPGB2LXXX','NOSTRO-EXAMPLE-GBP-1','GBP');const tunis=await nostro('Example Tunis NOSTRO','EXMPTNTTXXX','NOSTRO-EXAMPLE-GBP-2','GBP');
 await nostro('Example Franc NOSTRO','EXMPCHZZXXX','NOSTRO-EXAMPLE-CHF-1','CHF');await nostro('Example Other Franc NOSTRO','EXMPDEFFXXX','NOSTRO-EXAMPLE-CHF-2','CHF');
 const long=await nostro('Example Krone NOSTRO','EXMPNOKKXXX','NOSTRO-'+'0'.repeat(40),'NOK');
 const page=await composer();try{
  const select=page.$('[data-fin-choice="nostroAccountId"]'),values=()=>[select.value,...['receiverBic','settlement','settlementAccount'].map(name=>page.field(name).value)];
  await until(()=>select.value===nostroEur.id,'the default NOSTRO');
  // In pounds, of two the one at the Tunisian bank: the message settled through it, the Receiver BIC as written.
  page.type('receiverBic','SMPLFRPPXXX');page.type('currency','GBP');
  assert.deepEqual(values(),[tunis.id,'SMPLFRPPXXX','INDA','NOSTRO-EXAMPLE-GBP-2']);
  // In Swiss francs, two and none in Tunisia: none is chosen.
  page.type('currency','CHF');assert.deepEqual(values(),['','SMPLFRPPXXX','INDA','']);
  // Back in euros, the one there; let go by hand, it stays let go.
  page.type('currency','EUR');assert.equal(select.value,nostroEur.id);
  page.pick('nostroAccountId','');page.type('amount','10,00');assert.equal(select.value,'');
  // A NOSTRO whose number a message cannot name as its settlement account: offered for an incoming transfer only, and let go when the
  // message turns outgoing (review finding).
  const turn=page.$('[data-fin-direction]'),offered=()=>[...select.options].map(option=>option.value).filter(Boolean);
  page.type('currency','NOK');assert.deepEqual([select.value,offered()],['',[]]);
  turn.value='INCOMING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));assert.deepEqual(offered(),[long.id]);
  page.pick('nostroAccountId',long.id);assert.equal(page.field('settlementAccount').value,'');
  turn.value='OUTGOING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));assert.deepEqual([select.value,offered()],['',[]]);
 }finally{page.close();}
});

// The bank owner: "missing the button with clear statement for "FIAT Converter" activation and then the wallet selector is active and
// calls the wallets they are in the crypto section wallet scroller operative", "install a second row below the selected accounts
// the live change rate", ""+Wallet" add AG and AGi", and on the Bank Fee: "Her must be set the % fee".
test('FIAT Converter: for an incoming transfer and a Debit, off at first with the Bank fee in percent; switched on, the Suspense wallets, AG among them, and the live rate under the accounts, the fee kept',async()=>{
 const page=await composer();try{
  const $=page.$,turn=$('[data-fin-direction]'),row=$('[data-fin-converter-row]'),button=$('[data-fin-convert-switch]'),wallet=$('[data-fin-choice="tokenWalletId"]');
  const rate=$('[data-fin-rate]'),feeRow=$('[data-fin-fee-row]'),fee=$('[data-fin-fee]');
  const seen=()=>({converter:!row.hidden,pressed:button.getAttribute('aria-pressed'),wallets:!wallet.hidden,rate:rate.hidden?null:rate.textContent,fee:!feeRow.hidden});
  const turnTo=value=>{turn.value=value;turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));};
  await until(()=>wallet.options.length>1,'the wallets');
  // Outgoing, the money leaves: none of it.
  assert.deepEqual(seen(),{converter:false,pressed:'false',wallets:false,rate:null,fee:false});
  // The wallets offered: the Suspense wallets, AG among them, by coin and chain (the bank owner: "But remove the Name AVISPay").
  assert.deepEqual([...wallet.options].map(item=>item.textContent),['+ Wallet','AG · ETHEREUM','EURC · SOLANA','USDC · ETHEREUM']);
  for(const direction of ['INCOMING','DEBIT']){
   turnTo(direction);
   assert.deepEqual(seen(),{converter:true,pressed:'false',wallets:false,rate:null,fee:true},direction);
  }
  // The fee in percent: none, or 0.05% to 10% in steps of 0.05%; beside it the money it takes, once the amount is written.
  assert.deepEqual([fee.tagName,fee.options.length,fee.options[0].textContent,fee.options[1].textContent,fee.options[200].textContent,$('[data-fin-fee-money]').textContent],
   ['SELECT',201,'—','0,05 %','10,00 %','EUR']);
  // Switched on: the "+" wallet beside it, the fee kept; the live rate under the accounts with what the amount converts to.
  turnTo('INCOMING');fee.value='100';fee.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));
  button.click();
  assert.deepEqual([seen(),fee.value],[{converter:true,pressed:'true',wallets:true,rate:null,fee:true},'100']);
  // On without its wallet, the transfer is not registered as cash instead: nothing is sent.
  const before=sent.length;await page.press('[data-fin-register]');
  assert.equal(page.verdict(),'Select a "+" wallet, or switch the FIAT Converter off.');
  assert.deepEqual(sent.slice(before).filter(request=>request.method==='POST').map(request=>request.path),[]);
  page.type('amount','1.000,00');page.pick('tokenWalletId',walletEurc);
  await until(()=>!rate.hidden,'the live rate');
  assert.equal(rate.textContent,'1 EUR = 1 EURC · MiCA 1:1 · 1.000,00 EUR → 999,5000 EURC');
  assert.equal($('[data-fin-fee-money]').textContent,'10,00 EUR');
  page.type('amount','250,00');
  await until(()=>!rate.hidden&&rate.textContent.endsWith('249,8750 EURC'),'the new amount quoted');
  assert.equal($('[data-fin-fee-money]').textContent,'2,50 EUR');
  // Switched off: no wallet and no rate; the Bank fee again. Outgoing: none of it.
  button.click();
  assert.deepEqual([seen(),wallet.value],[{converter:true,pressed:'false',wallets:false,rate:null,fee:true},'']);
  turnTo('OUTGOING');assert.deepEqual(seen(),{converter:false,pressed:'false',wallets:false,rate:null,fee:false});
 }finally{page.close();}
});

// The bank owner: "bank fees is taken from the amount ... and booked into the treasury wallets or account", and on the Bank Fee:
// "Her must be set the % fee".
test('Bank fee: chosen in percent for an incoming transfer, the money it takes beside it, kept with its draft and booked - the chosen account the amount less the fee, the Treasury account the fee',async()=>{
 const page=await composer();try{
  const select=name=>page.$('[data-fin-choice="'+name+'"]'),turn=page.$('[data-fin-direction]'),fee=page.$('[data-fin-fee]'),money=page.$('[data-fin-fee-money]');
  const chooseFee=value=>{fee.value=value;fee.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));};
  await until(()=>select('bookingAccountId').options.length>1,'the accounts');
  page.fill(exampleForm());page.pick('bookingAccountId',commonEur.id);page.pick('nostroAccountId',nostroEur.id);
  turn.value='INCOMING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));
  page.fill({debtorName:'Example Debtor GmbH',debtorIban:exampleForm().debtorIban,debtorAgentBic:'EXMPDEFFXXX',amount:'2500.00'});
  chooseFee('50');assert.deepEqual([fee.value,money.textContent,page.state()],['50','12,50 EUR','New message · not saved']);
  await page.press('[data-fin-save]');const draftId=page.$('[data-fin-drafts]').value;
  assert.deepEqual((({bankFee,bankFeeBps})=>[bankFee,bankFeeBps])(await new FinTerminal(pool).draft(admin,draftId)),['12.50',50]);
  await page.press('[data-fin-new]');assert.equal(fee.value,'');
  await page.choose(draftId);assert.deepEqual([fee.value,money.textContent],['50','12,50 EUR']);
  await page.press('[data-fin-register]');
  assert.deepEqual([page.state(),fee.disabled],['Incoming booked · ACSC',true]);
  const booked=(await pool.query(`SELECT e.direction,e.amount::numeric(20,2)::text AS amount,a.owner_type FROM avis_core_v2.fin_terminal_drafts d
   JOIN avis_core_v2.ledger_entries e ON e.journal_id=d.registered_journal_id JOIN avis_core_v2.ledger_accounts a USING(account_id)
   WHERE d.draft_id=$1 ORDER BY e.direction DESC,e.amount DESC`,[draftId])).rows.map(row=>[row.direction,row.amount,row.owner_type]);
  assert.deepEqual(booked,[['DEBIT','2500.00','CORRESPONDENT_NOSTRO'],['CREDIT','2487.50','COMMON_POOL'],['CREDIT','12.50','TREASURY']]);
 }finally{page.close();}
});

// The bank owner: "when the crypto converter is active then nothing will arrive at the NOSTRO instead will be the wallet loaded", and
// "just booking into suspense. The conversion is another step and will be done probably manually".
test('converted: an incoming transfer registered with the FIAT Converter on is booked into the Suspense wallet chosen, for its debtor; then it shows its tokens, no live rate',async()=>{
 const page=await composer();try{
  const select=name=>page.$('[data-fin-choice="'+name+'"]'),turn=page.$('[data-fin-direction]'),button=page.$('[data-fin-convert-switch]'),rate=page.$('[data-fin-rate]');
  await until(()=>select('bookingAccountId').options.length>1&&select('tokenWalletId').options.length>1,'the accounts');
  page.fill(exampleForm());page.pick('bookingAccountId',commonEur.id);page.pick('nostroAccountId',nostroEur.id);
  turn.value='INCOMING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));
  page.fill({debtorName:'Example Debtor GmbH',debtorIban:exampleForm().debtorIban,debtorAgentBic:'EXMPDEFFXXX'});
  button.click();page.pick('tokenWalletId',walletEurc);
  await until(()=>!rate.hidden,'the live rate');
  assert.equal(rate.textContent,'1 EUR = 1 EURC · MiCA 1:1 · 1.250.000,00 EUR → 1.249.375,0000 EURC');
  await page.press('[data-fin-register]');
  assert.equal(page.state(),'Incoming converted · ACSC · 1.249.375,0000 EURC');
  assert.deepEqual([rate.hidden,button.getAttribute('aria-pressed'),button.disabled,select('tokenWalletId').value],[true,'true',true,walletEurc]);
  assert.equal((await pool.query('SELECT available_balance::numeric(38,4)::text AS b FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[walletEurc])).rows[0].b,'1249375.0000');
  assert.deepEqual((await pool.query(`SELECT client_label,quantity::numeric(38,4)::text AS q,state FROM avis_core_v2.crypto_suspense_bookings WHERE account_id=$1`,[walletEurc])).rows
   .map(row=>[row.client_label,row.q,row.state]),[['Example Debtor GmbH','1249375.0000','OPEN']]);
 }finally{page.close();}
});

// A bank fee chosen while the draft saves is not saved yet (review finding): the draft says so, and the fee chosen stays.
test('Bank fee chosen while the draft saves: the draft shows its changes are not saved, and saved again it keeps the fee chosen',async()=>{
 const page=await composer();try{
  const turn=page.$('[data-fin-direction]'),fee=page.$('[data-fin-fee]');
  const chooseFee=value=>{fee.value=value;fee.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));};
  turn.value='INCOMING';turn.dispatchEvent(new page.dom.window.Event('change',{bubbles:true}));
  page.type('amount','100,00');chooseFee('100');
  const release=page.holdChecks('/api/fin-terminal/drafts');
  page.$('[data-fin-save]').click();await new Promise(resolve=>setTimeout(resolve,20));
  chooseFee('200');release();await page.idle();
  assert.deepEqual([page.state(),fee.value],['Draft · changes not saved','200']);
  const draftId=page.$('[data-fin-drafts]').value;
  assert.equal((await new FinTerminal(pool).draft(admin,draftId)).bankFee,'1.00');
  await page.press('[data-fin-save]');
  assert.deepEqual([page.state(),(await new FinTerminal(pool).draft(admin,draftId)).bankFee],['Draft saved · revision 2','2.00']);
 }finally{page.close();}
});

// The bank owner: "we have as well a mismatch between US and European dots and commas in figures and for monies writing" and "Only
// European form must be accepted in all the banking".
test('the amount is typed only the European way; a US form or a point as the decimal sign writes no amount and is red once left',async()=>{
 const page=await composer();try{
  const amount=page.field('amount'),left=()=>amount.dispatchEvent(new page.dom.window.Event('change',{bubbles:true})),inXml=()=>/<IntrBkSttlmAmt Ccy="EUR">([^<]*)</.exec(page.xml.value)[1];
  page.fill(exampleForm());
  assert.deepEqual([amount.value,amount.getAttribute('inputmode'),inXml()],['1.250.000,00','decimal','1250000.00']);
  for(const typed of ['1,250,000.00','1250000.00','1.250.000.5','12,50.5']){
   page.type('amount','1.250.000,00');page.type('amount',typed);assert.equal(amount.hasAttribute('aria-invalid'),false,typed+' is not red while it is typed');left();
   assert.deepEqual([amount.value,amount.getAttribute('aria-invalid'),inXml()],[typed,'true',''],typed);
  }
  // Painted again meanwhile, by a choice, the amount stays as typed and red.
  page.pick('nostroAccountId','');assert.deepEqual([amount.value,amount.getAttribute('aria-invalid'),inXml()],['12,50.5','true','']);
  // Without dots or with them, the decimals after a comma.
  for(const [typed,kept] of [['1250000,5','1250000.5'],['50.000.000','50000000'],['50000000','50000000'],['0,25','0.25']]){
   page.type('amount',typed);left();assert.deepEqual([amount.hasAttribute('aria-invalid'),inXml()],[false,kept],typed);
  }
  await page.press('[data-fin-validate]');assert.equal(page.verdict(),'XSD: PASSED',page.errors().join('\n'));
  // Written right in the XML meanwhile, the XML's amount is shown, no longer red.
  page.type('amount','1.5');left();await page.writeXml(page.xml.value.replace('<IntrBkSttlmAmt Ccy="EUR"></IntrBkSttlmAmt>','<IntrBkSttlmAmt Ccy="EUR">990.50</IntrBkSttlmAmt>'));
  assert.deepEqual([amount.value,amount.hasAttribute('aria-invalid'),inXml()],['990,50',false,'990.50']);
  // A new message starts without it.
  page.type('amount','1.5');left();await page.press('[data-fin-new]');
  assert.deepEqual([amount.value,amount.hasAttribute('aria-invalid'),inXml()],['',false,'']);
 }finally{page.close();}
});
