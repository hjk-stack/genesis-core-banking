import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {abiqMod97} from '../src/avispay-core-accounts.mjs';
let server,browser,base;const calls=[],reads=[];
const issued25=serial=>{const bban='AVIP978'+String(serial).padStart(14,'0');return 'TN'+String(98-abiqMod97(bban+'TN00')).padStart(2,'0')+bban;};
const common={account_id:'11111111-1111-4111-8111-111111111111',account_type:'COMMON',display_name:'Common settlement fixture',account_reference:issued25(900001),abiq_iban:issued25(900001),sub_account_code:'COMMON-FIXTURE',currency_code:'EUR',available_balance:'90',locked_balance:'0'},suspense={...common,account_id:'22222222-2222-4222-8222-222222222222',account_type:'SUSPENSE',display_name:'Suspense review fixture',account_reference:issued25(900002),abiq_iban:issued25(900002),sub_account_code:'SUSPENSE-FIXTURE',available_balance:'10'};
const personal={account_id:'33333333-3333-4333-8333-333333333333',account_reference:'TN62AVIP000978000011000102',credit:'1000',debit:'0',reference_id:'Opening fixture',user_id:'2',full_name:'Frontend fixture',account_type:'PERSONAL',account_role:'CUSTOMER',abiq_iban:'TN62AVIP000978000011000102',wallet_scope:'FUNDING',status:'ACTIVE',currency_code:'EUR',available_balance:'1000',locked_balance:'0'},business={...personal,account_id:'44444444-4444-4444-8444-444444444444',account_reference:'TN89AVIP000978000011000101',user_id:'1',account_type:'BUSINESS',account_role:'INSTITUTION',full_name:'AVISPay PLC',abiq_iban:'TN89AVIP000978000011000101'};
const custody={...business,account_id:'55555555-5555-4555-8555-555555555555',account_reference:issued25(900003),abiq_iban:issued25(900003),wallet_scope:'CUSTODY'},margin={...business,account_id:'66666666-6666-4666-8666-666666666666',account_reference:issued25(900004),abiq_iban:issued25(900004),wallet_scope:'MARGIN'};
const security={security_id:'77777777-7777-4777-8777-777777777777',name:'Funding source fixture',short_name:'FUNDING EUR',currency_code:'EUR',denomination:'1000',quote_basis:'PERCENT',reference_price:'98'};
const nostroCash={cash_account_id:'99999999-9999-4999-8999-999999999991',institution_name:'Existing NOSTRO Bank',
 bank_address:'1 Original Street, New York, USA',account_name:'AVISPay PLC',aba:'021000021',bank_reference:'ORIGINAL-REF',
 institution_type:'CORRESPONDENT_BANK',bic_code:'CHASUS33XXX',iban_or_account_no:'EXT-0001',
 currency_code:'USD',available_balance:'20',locked_balance:'0',bank_connectors:'',card_gateways:''};
const intermediary={intermediary_id:'99999999-9999-4999-8999-999999999992',
 cash_account_id:nostroCash.cash_account_id,bank_name:'Global Transit Bank',bank_address:'45 London Road, UK',
 account_name:'AVISPay PLC intermediary',aba:'021000021',reference:'INTERMEDIARY-REF',
 bic_code:'CHASUS33XXX',account_number:'TRANSIT-001',
 parent_bank_name:nostroCash.institution_name,parent_currency:'USD',parent_account:nostroCash.iban_or_account_no};
nostroCash.intermediaries=[{
 intermediaryId:intermediary.intermediary_id,bankName:intermediary.bank_name,bankAddress:intermediary.bank_address,
 accountName:intermediary.account_name,aba:intermediary.aba,reference:intermediary.reference,
 bic:intermediary.bic_code,accountNumber:intermediary.account_number
}];
const posRequestAt=new Date(Date.now()-60_000).toISOString(),posExpiresAt=new Date(Date.now()+59*60_000).toISOString();
const posFixtures=[
 {terminal_id:'11TNCON12',merchant_id:'AVISPAY-WEB-POS',terminal_type:'WEB_POS',status:'ACTIVE',activation_state:'REQUESTED',checkout_kind:'MILESTONE',checkout_reference:'AVIS-TN-12',checkout_title:'Tunisia · Road development',requested_at:posRequestAt,expires_at:posExpiresAt,approved_at:null,expired_at:null},
 {terminal_id:'11ITCON01',merchant_id:'AVISPAY-WEB-POS',terminal_type:'WEB_POS',status:'ACTIVE',activation_state:'CLOSED',checkout_kind:'MILESTONE',checkout_reference:'AVIS-IT-01',checkout_title:'Italy · Kickoff',requested_at:null,expires_at:null,approved_at:null,expired_at:null}
];
async function assertRowIban(row,account){
 assert.equal((await row.locator('.account-number').innerText()).replace(/\s/g,''),account.abiq_iban);
 assert.equal(await row.getByRole('button',{name:'Show movements for '+account.abiq_iban,exact:true}).count(),1);
}
async function assertDetailIban(dialog,account){
 const field=dialog.locator('dt').filter({hasText:/^ABIQ IBAN$/});assert.equal(await field.count(),1);
 assert.equal(await field.evaluate(el=>el.nextElementSibling.textContent.replace(/\s/g,'')),account.abiq_iban);
 assert.doesNotMatch(await dialog.innerText(),/COMMON-FIXTURE|SUSPENSE-FIXTURE/);
}
before(async()=>{
 server=http.createServer(async(req,res)=>{
  const respond=data=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
  if(['/admin','/customer'].includes(req.url)){res.setHeader('set-cookie','fixture-role='+req.url.slice(1)+'; Path=/');res.setHeader('content-type','text/html');return res.end(await readFile(new URL('../index.html',import.meta.url)));}
  const admin=req.headers.cookie?.includes('fixture-role=admin');
  if(req.url==='/api/session')return respond({username:'fixture',csrf:'isolated',admin,customerUserId:admin?null:'2',canSwitchWorkspace:false});
  if(req.url.startsWith('/api/abiq/generator?'))return respond({
   countries:['TN','IT'],currencies:[
    {currency:'EUR',series:'00001',currencyBlock:'000978'},
    {currency:'579',label:'Custodial account',series:'00015',currencyBlock:'000579'}],
   customerNumbers:req.url.endsWith('holder=AVIP')?['1000101']:[],reusable:[],recent:[]
  });
  if(req.url.startsWith('/api/views/')){const view=req.url.split('/').at(-1);reads.push(view);const fixtures={accounts:admin?[business,personal]:[personal],accountsummaries:admin?[business,custody,margin,personal]:[personal],customers:[business,personal],backofficeaccounts:[common,suspense],nostroclearing:[nostroCash],nostrointermediaries:[intermediary],nostromovements:[],securities:[security],portfolio:[{currency_code:'AG',network:'ETHEREUM',available_balance:admin?'15.000000000000000000':'7.000000000000000000',locked_balance:'0'}],ledger:[{account_holder:'SHOULD NOT RENDER'}],transactions:[{reference_id:'SHOULD NOT RENDER'}],terminals:posFixtures};return respond({rows:fixtures[view]||[]});}
  if(req.method==='GET'&&(req.url.startsWith('/api/backoffice-accounts/')||req.url.startsWith('/api/accounts/'))){const id=req.url.split('/')[3].split('?')[0],account=[common,suspense,personal,business,custody,margin].find(a=>a.account_id===id),older=req.url.includes('?before='),entry={entry_id:older?'1':'2',journal_id:'fixture-journal',event_type:'OPENING',created_at:'2026-11-14T12:00:00Z',reference_id:older?'Earlier statement entry':'Selected account entry',direction:'CREDIT',amount:'100',running_balance:'100'};if(req.url.includes('/movements/'))return respond({account,entry});return respond({account,totals:{incoming:'100',outgoing:'10'},entries:[entry],nextCursor:older?null:'2'});}
  if(req.method==='POST'&&req.url.startsWith('/api/')){let raw='';for await(const chunk of req)raw+=chunk;calls.push({path:req.url,body:JSON.parse(raw)});if(req.url==='/api/terminals/activation'){
   const input=JSON.parse(raw),terminal=posFixtures.find(r=>r.terminal_id===input.terminalId);
   if(!terminal){res.statusCode=404;return respond({code:'TERMINAL_NOT_FOUND'})}
   terminal.activation_state=input.active?'ACTIVE':'CLOSED';
   terminal.approved_at=input.active?new Date().toISOString():null;
   if(!input.active){terminal.requested_at=null;terminal.expires_at=null}
   return respond({terminalId:terminal.terminal_id,state:terminal.activation_state,requestedAt:terminal.requested_at,approvedAt:terminal.approved_at,expiresAt:terminal.expires_at,expiredAt:terminal.expired_at});
  }return respond({id:'fixture'});}
  if(['/european-number.mjs','/wallet-trading-scroller.mjs','/wallet-trading-scroller.css','/approved-robot.mjs','/crypto-workspace.mjs','/rolling-converter-admin.mjs','/security-optic.mjs','/crypto-basket.mjs','/treasury-source.mjs','/trading-panel.mjs','/trading-testing.mjs','/trading-live.mjs','/index-advice.mjs','/crypto.css','/app.mjs','/open-account-register.mjs','/frontend-users.mjs','/abiq-generator.mjs','/abiq-number.mjs','/portfolio.mjs','/nostro-clearing.mjs','/custody-connections.mjs','/checkout-ip.mjs','/fin-terminal-switch.mjs','/nostro-clearing.mjs','/exchange-intent.mjs','/accounts.mjs','/cards.mjs','/payment-wizard.mjs','/card-message.mjs','/styles.css'].includes(req.url.split('?')[0])){const asset=req.url.split('?')[0];res.setHeader('content-type',asset.endsWith('.css')?'text/css':'text/javascript');return res.end(await readFile(new URL('../public'+asset,import.meta.url)));}
  res.writeHead(404);res.end();
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
});
after(async()=>{await browser?.close();if(server)await new Promise(r=>server.close(r));});
test('iPad POS register keeps the visible glass approval switch immediately next to its terminal ID',async()=>{
 const page=await browser.newPage({viewport:{width:834,height:1112}});
 try{
  await page.goto(base+'/admin#pos');
  const row=page.locator('[data-pos-terminal="11TNCON12"]');
  await row.waitFor();
  const id=await row.locator('.account-number').boundingBox();
  const control=await row.getByRole('switch',{name:'Activate POS 11TNCON12'}).boundingBox();
  assert.ok(id&&control,'the terminal and switch are both rendered');
  assert.ok(control.x>id.x&&control.x<id.x+id.width+32,'POS approval is directly beside the terminal number');
  assert.ok(control.x+control.width<=834,'the POS switch is visible without horizontal scrolling on iPad');
 }finally{await page.close()}
});
test('POS terminal register identifies the exact checkout and shows each blinking blue approval switch',async()=>{
 const page=await browser.newPage({viewport:{width:1180,height:950}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#pos');
  await page.getByRole('heading',{name:'POS terminals',exact:true}).waitFor();
  const pending=page.locator('[data-pos-terminal="11TNCON12"]'),closed=page.locator('[data-pos-terminal="11ITCON01"]');
  await pending.waitFor();
  assert.equal(await page.locator('[data-pos-register] summary').getAttribute('aria-label'),null);
  assert.equal(await page.getByRole('columnheader',{name:'Checkout / origin'}).count(),1);
  assert.equal(await page.getByRole('columnheader',{name:'Request & expiry (local time)'}).count(),1);
  assert.match(await pending.innerText(),/Tunisia · Road development/);
  assert.match(await pending.innerText(),/AVIS-TN-12/);
  assert.match(await pending.innerText(),/Requested:/);
  assert.match(await pending.innerText(),/Expires:/);
  const blue=pending.getByRole('switch',{name:'Activate POS 11TNCON12'});
  assert.equal(await blue.getAttribute('data-state'),'REQUESTED');
  assert.equal(await blue.evaluate(el=>getComputedStyle(el).animationName),'pos-request-pulse');
  assert.equal(await blue.evaluate(el=>getComputedStyle(el).width),'116px','administrator Liquid Glass switch has touch-sized chrome shell');
  assert.equal(await blue.locator('.pos-liquid-knob').evaluate(el=>getComputedStyle(el).width),'63px','three-state glass capsule is visible');
  assert.match(await blue.evaluate(el=>getComputedStyle(el,'::before').backgroundImage),/linear-gradient/,'glass control has recessed track');
  assert.match(await blue.locator('.pos-liquid-knob').evaluate(el=>getComputedStyle(el).backgroundImage),/linear-gradient/,'capsule is colored by its bank state');
  assert.equal(await closed.getByRole('switch',{name:'Activate POS 11ITCON01'}).getAttribute('data-state'),'CLOSED');
  await blue.click();
  await pending.getByRole('switch',{name:'Close POS 11TNCON12'}).waitFor();
  assert.equal(await pending.getByRole('switch',{name:'Close POS 11TNCON12'}).getAttribute('data-state'),'ACTIVE');
  assert.equal(calls.at(-1).path,'/api/terminals/activation');
  assert.deepEqual(calls.at(-1).body,{terminalId:'11TNCON12',active:true});
  await pending.getByRole('switch',{name:'Close POS 11TNCON12'}).click();
  await pending.getByRole('switch',{name:'Activate POS 11TNCON12'}).waitFor();
  assert.equal(await pending.getByRole('switch',{name:'Activate POS 11TNCON12'}).getAttribute('data-state'),'CLOSED');
  assert.deepEqual(errors,[]);
 }finally{await page.close()}
});
// The bank owner: "There must be about 50 connections to activate the payment checkout from all the towers. The Switch from all the
// checkouts was connected to the payments for accepting and activating", and "Yes re-install all".
test('Payments carries the checkouts\' POS switches above the IP-to-IP requests and they switch there as on the POS page',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#payments');
  const register=page.locator('#panels [data-pos-register]');await register.waitFor();await page.locator('[data-checkout-ip-register]').waitFor();
  assert.ok(await register.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector('[data-checkout-ip-register]'))&Node.DOCUMENT_POSITION_FOLLOWING)),'above the IP-to-IP requests');
  assert.equal(await register.evaluate(el=>el.open),true);
  assert.equal(await register.locator('[data-pos-terminal]').count(),posFixtures.length);
  const row=register.locator('[data-pos-terminal="11ITCON01"]');
  await row.getByRole('switch',{name:'Activate POS 11ITCON01'}).click();
  await row.getByRole('switch',{name:'Close POS 11ITCON01'}).waitFor();
  assert.deepEqual(calls.at(-1),{path:'/api/terminals/activation',body:{terminalId:'11ITCON01',active:true}});
  assert.equal(new URL(page.url()).hash,'#payments');
  await row.getByRole('switch',{name:'Close POS 11ITCON01'}).click();
  await row.getByRole('switch',{name:'Activate POS 11ITCON01'}).waitFor();
  assert.deepEqual(errors,[]);
 }finally{await page.close()}
 const customer=await browser.newPage();
 try{
  await customer.goto(base+'/customer#payments');await customer.locator('#panels[aria-busy="false"]').waitFor();
  assert.equal(await customer.locator('[data-pos-register]').count(),0,'a customer has no checkout switches');
 }finally{await customer.close()}
});
for(const [name,viewport] of [['phone',{width:390,height:844}],['iPad',{width:834,height:1112}],['PC',{width:1440,height:900}]])test('the checkouts\' POS switches on Payments fit the '+name,async()=>{
 const page=await browser.newPage({viewport});
 try{
  await page.goto(base+'/admin#payments');
  const register=page.locator('#panels [data-pos-register]');await register.locator('[data-pos-terminal]').first().waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the page does not run out sideways');
  const box=await register.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=viewport.width+1,'the register stays on the screen');
  const toggle=await register.getByRole('switch',{name:'Activate POS 11ITCON01'}).boundingBox();assert.ok(toggle.width>=44&&toggle.height>=44,'the switch takes a finger');
  if(process.env.PAYMENTS_SWITCH_SHOTS)await page.screenshot({path:process.env.PAYMENTS_SWITCH_SHOTS+'/payments-switches-'+name+'.png'});
 }finally{await page.close()}
});
test('on Payments a checkout\'s new request appears by itself and its sixty minutes end there as on the POS page',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 let rows=[{...posFixtures[1],terminal_id:'18ITCON01',activation_state:'CLOSED',checkout_reference:'AVIS-KF-M01',checkout_title:'Kinetic Fusion · Milestone 1',requested_at:null,expires_at:null,approved_at:null,expired_at:null}];
 await page.route('**/api/views/terminals',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({rows})}));
 try{
  await page.goto(base+'/admin#payments');
  const row=page.locator('#panels [data-pos-terminal="18ITCON01"]');await row.waitFor();
  assert.equal(await row.getAttribute('data-pos-request-state'),'CLOSED');
  // The buyer taps the POS at the checkout: the bank's next look (every seven seconds) shows the request waiting.
  rows=[{...rows[0],activation_state:'REQUESTED',requested_at:new Date().toISOString(),expires_at:new Date(Date.now()+12000).toISOString()}];
  await page.locator('#panels [data-pos-terminal="18ITCON01"][data-pos-request-state="REQUESTED"]').waitFor({timeout:15000});
  assert.equal(await page.locator('[data-pending-count]').getAttribute('data-pending-count'),'1');
  // Its sixty minutes (here twelve seconds) end on Payments too.
  await page.locator('#panels [data-pos-terminal="18ITCON01"] .pos-activation-label',{hasText:'Request expired'}).waitFor({timeout:20000});
  assert.equal(await page.locator('[data-pending-count]').getAttribute('data-pending-count'),'0');
 }finally{await page.close()}
});
test('Accounts & ABIQ selects country and currency and derives the series',async()=>{
 const page=await browser.newPage();
 try{
  await page.goto(base+'/admin#accounts');
  await page.getByRole('button',{name:'Generate ABIQ number',exact:true}).click();
  const dialog=page.locator('dialog.abiq-generator');
  await dialog.waitFor({state:'visible'});
  const country=dialog.getByLabel('Country',{exact:true}),currency=dialog.getByLabel('Currency',{exact:true});
  assert.equal(await country.inputValue(),'');assert.equal(await currency.inputValue(),'');
  await country.selectOption('IT');await currency.selectOption('EUR');
  assert.equal(await dialog.locator('output[name=series]').textContent(),'00001');
  await dialog.getByLabel('ABIQ holder short name').fill('AVIP');
  await dialog.getByText(/^IT\d{2}AVIP000978 000011000101$/).waitFor();
  await currency.selectOption('579');
  assert.equal(await dialog.locator('output[name=series]').textContent(),'00015');
  await dialog.getByText(/^IT\d{2}AVIP000579 000151000101$/).waitFor();
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
 }finally{await page.close();}
});
test('former ledger URL opens portfolio without customer accounts or journal tracing',async()=>{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));reads.length=0;
 try{await page.goto(base+'/admin#ledger');await page.getByRole('heading',{name:'Coins Holdings',exact:true}).waitFor();assert.equal(new URL(page.url()).hash,'#portfolio');assert.equal(await page.getByRole('heading',{name:'Portfolio management',exact:true}).count(),1);assert.equal(await page.getByText('AG',{exact:true}).count(),1);
  assert.equal(await page.locator('nav a[href="#ledger"]').count(),0);assert.equal(await page.getByText('SHOULD NOT RENDER').count(),0);for(const view of ['accounts','accountsummaries','customers','ledger','transactions'])assert.equal(reads.includes(view),false,view);assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
for(const width of [1440,390])test('backoffice account selector and statements work at '+width+'px',async()=>{
 const page=await browser.newPage({viewport:{width,height:950}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{await page.goto(base+'/admin#accounts');await page.getByLabel('Account type',{exact:true}).selectOption('COMMON');await page.getByRole('button',{name:'Open Common Account',exact:true}).waitFor();assert.equal(await page.locator('[data-account-holder]').count(),0);assert.equal(await page.getByRole('button',{name:'Open Suspense Account',exact:true}).count(),0);
  const group=page.locator('.account-group-dialog');await page.getByRole('button',{name:'Open Common Account',exact:true}).click();await group.getByText(common.display_name,{exact:true}).waitFor();assert.equal(await group.locator('[data-account-row="'+personal.account_id+'"]').count(),0);assert.equal(await group.getByText(suspense.display_name,{exact:true}).count(),0);
  assert.equal(await group.getByRole('columnheader',{name:'ABIQ IBAN',exact:true}).count(),1);await assertRowIban(group.locator('[data-account-row="'+common.account_id+'"]'),common);assert.doesNotMatch(await group.innerText(),/COMMON-FIXTURE|SUSPENSE-FIXTURE/);const window=await group.boundingBox();assert.ok(window.x>=0&&window.x+window.width<=width);
  await page.getByRole('button',{name:'View statement',exact:true}).click();await page.getByRole('heading',{name:'Common Account statement',exact:true}).waitFor();await assertDetailIban(page.locator('.account-statement-dialog'),common);await page.getByText('Selected account entry',{exact:true}).waitFor();await page.getByRole('button',{name:'Load older entries',exact:true}).click();await page.getByText('Earlier statement entry',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Load older entries',exact:true}).isVisible(),false);
  const bounds=await page.locator('.account-statement-dialog').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width);await page.getByRole('button',{name:'Close account statement'}).click();assert.equal(await page.locator('.account-statement-dialog').evaluate(e=>e.childElementCount),0);await group.getByRole('button',{name:'Close Common Account'}).click();assert.equal(await group.evaluate(e=>e.childElementCount),0);
  await page.getByLabel('Account type',{exact:true}).selectOption('SUSPENSE');await page.getByRole('button',{name:'Open Suspense Account',exact:true}).click();await group.getByText(suspense.display_name,{exact:true}).waitFor();await assertRowIban(group.locator('[data-account-row="'+suspense.account_id+'"]'),suspense);assert.doesNotMatch(await group.innerText(),/COMMON-FIXTURE|SUSPENSE-FIXTURE/);await page.keyboard.press('Escape');assert.equal(await group.evaluate(e=>e.childElementCount),0);
  await page.getByRole('button',{name:'Open account',exact:true}).click();const form=page.locator('#action-form');assert.equal(await form.getByLabel('Account type',{exact:true}).inputValue(),'SUSPENSE');await form.getByLabel('Account name / holder').fill('New suspense fixture');await form.getByLabel('Currency',{exact:true}).selectOption('EUR');await form.getByRole('button',{name:'Open account',exact:true}).click();await page.getByText('Saved successfully.',{exact:true}).waitFor();assert.equal(calls.at(-1).path,'/api/accounts/open');assert.equal(calls.at(-1).body.accountType,'SUSPENSE');
  await page.getByRole('button',{name:'Open Suspense Account',exact:true}).click();await group.getByRole('button',{name:'View statement',exact:true}).click();await page.getByRole('heading',{name:'Suspense Account statement',exact:true}).waitFor();await assertDetailIban(page.locator('.account-statement-dialog'),suspense);await page.keyboard.press('Escape');assert.equal(await group.evaluate(e=>e.open),true);await page.keyboard.press('Escape');await page.locator('#signout').click();await page.locator('#signin').waitFor({state:'visible'});assert.equal(await page.locator('.account-statement-dialog').evaluate(e=>e.childElementCount),0);assert.equal(await group.evaluate(e=>e.childElementCount),0);assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
test('customer account summary excludes backoffice controls and has its own portfolio',async()=>{
 const page=await browser.newPage();try{await page.goto(base+'/customer#accounts');await page.getByRole('heading',{name:'My accounts',exact:true}).waitFor();assert.equal(await page.locator('#account-type-filter').count(),0);assert.equal(await page.getByRole('button',{name:'View statement',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Move to suspense',exact:true}).count(),0);
  await page.locator('nav a[href="#portfolio"]').click();await page.getByRole('heading',{name:'Coins Holdings',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Purchase assets',exact:true}).count(),1);assert.equal(await page.getByText('7,00',{exact:true}).count(),1);
 }finally{await page.close();}
});
for(const width of [1440,390])test('collapsible accounts show credit/debit/reference and floating account/movement details at '+width+'px',async()=>{
 const page=await browser.newPage({viewport:{width,height:950}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#accounts');await page.getByRole('heading',{name:'Account holders',exact:true}).waitFor();assert.equal(await page.locator('[data-account-row]').count(),0);
  await page.getByRole('button',{name:'Open accounts of '+business.full_name,exact:true}).click();const holder=page.locator('.account-group-dialog');await holder.getByRole('heading',{name:business.full_name,exact:true}).waitFor();assert.equal(await holder.locator('[data-account-row="'+personal.account_id+'"]').count(),0);
  assert.equal(await holder.getByRole('columnheader',{name:'ABIQ code',exact:true}).count(),0);
  for(const label of ['ABIQ IBAN','Credit','Debit','Reference'])assert.ok(await holder.getByRole('columnheader',{name:label,exact:true}).count()>0);
  const row=holder.locator('[data-account-row="'+business.account_id+'"]'),group=holder.locator('.account-group').filter({has:page.locator('[data-account-row="'+business.account_id+'"]')});
  await group.locator('summary').click();assert.equal(await group.getAttribute('open'),null);await group.locator('summary').click();
  await assertRowIban(row,business);
  for(const account of [custody,margin]){
   const scopedRow=page.locator('[data-account-row="'+account.account_id+'"]'),purpose=account.wallet_scope==='CUSTODY'?'Custody':'Margin';await assertRowIban(scopedRow,account);assert.equal(await scopedRow.getByRole('cell',{name:'Business · '+purpose,exact:true}).count(),1);
   await scopedRow.getByRole('button',{name:'View details',exact:true}).click();const scopedDialog=page.locator('.account-statement-dialog');await scopedDialog.getByRole('heading',{name:'Account details',exact:true}).waitFor();await assertDetailIban(scopedDialog,account);assert.equal(await scopedDialog.locator('dt').filter({hasText:/^Account purpose$/}).evaluate(el=>el.nextElementSibling.textContent),purpose);
   const bounds=await scopedDialog.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width);await scopedDialog.getByRole('button',{name:'Close account statement'}).click();
  }
  await row.getByRole('button',{name:'View details',exact:true}).click();await page.getByRole('heading',{name:'Account details',exact:true}).waitFor();
  const dialog=page.locator('.account-statement-dialog'),bounds=await dialog.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width);await assertDetailIban(dialog,business);
  await dialog.getByRole('button',{name:'View movement',exact:true}).click();await page.getByRole('heading',{name:'Movement details',exact:true}).waitFor();await page.getByText('fixture-journal',{exact:true}).waitFor();assert.equal(await page.locator('dialog.account-statement-dialog[open]').count(),1);assert.equal(await page.locator('dialog[open]').count(),2);await assertDetailIban(dialog,business);
  await page.getByRole('button',{name:'Back to account',exact:true}).click();await page.getByRole('heading',{name:'Account details',exact:true}).waitFor();await page.getByRole('button',{name:'Close account statement'}).click();
  await row.getByRole('button',{name:'Show movements for '+business.account_reference,exact:true}).click();
  const movements=page.locator('[data-movements-for="'+business.account_id+'"]');await movements.locator('.account-movements').waitFor();await movements.getByRole('button',{name:'View movement',exact:true}).click();await page.getByRole('heading',{name:'Movement details',exact:true}).waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('dialog.account-statement-dialog[open]').count(),0);assert.equal(await holder.evaluate(e=>e.open),true);
  await row.getByRole('button',{name:'Show movements for '+business.account_reference,exact:true}).click();assert.equal(await movements.isVisible(),false);assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
for(const width of [1440,390])for(const side of ['Buy','Sell'])test(side+' security selects funding accounts and excludes custody/margin at '+width+'px',async()=>{
 const page=await browser.newPage({viewport:{width,height:950}}),errors=[];page.on('pageerror',e=>errors.push(e.message));const start=calls.length;
 try{
  await page.goto(base+'/admin#portfolio');await page.locator('.view-header').getByRole('button',{name:side,exact:true}).click();const dialog=page.locator('#portfolio-dialog');await dialog.getByLabel('Security · Green Bond / registered securities').selectOption(security.security_id);await dialog.getByRole('button',{name:'Next',exact:true}).click();
  const source=dialog.getByLabel(side==='Buy'?'Debit account / holding':'Credit account / holding');assert.deepEqual(await source.locator('option').evaluateAll(options=>options.map(o=>o.value).filter(Boolean)),[business.account_id,personal.account_id]);await source.selectOption(business.account_id);await dialog.getByText('Available balance: 1.000,00 EUR',{exact:true}).waitFor();assert.equal(await source.locator('option:checked').innerText(),business.full_name+' · '+business.abiq_iban+' · 1.000,00 EUR');
  assert.equal(await source.locator('option[value="'+custody.account_id+'"], option[value="'+margin.account_id+'"]').count(),0);assert.equal(calls.slice(start).some(call=>call.path.includes('/portfolio/orders/')),false);await dialog.getByRole('button',{name:'Close portfolio window'}).click();assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

test('a late POS lookup stays out of Crypto and market lookup cannot delay receiving',async()=>{
 const page=await browser.newPage();
 const response=(route,status,json)=>route.fulfill({status,json});
 let terminalRoute,marketRoute;
 const terminalRequest=new Promise(resolve=>{terminalRoute=resolve;});
 const marketRequest=new Promise(resolve=>{marketRoute=resolve;});
 const wallet={account_id:'funding-wallet',currency_code:'ETH',user_id:'1',wallet_scope:'FUNDING',network:'ETHEREUM',address_id:'address-one',available_balance:'0',locked_balance:'0'};
 try{
  await page.goto(base+'/admin#pos');
  await page.getByRole('heading',{name:'POS terminals'}).waitFor();
  await page.route('**/api/views/terminals',route=>terminalRoute(route));
  await page.route('**/api/views/cryptomarkets',route=>marketRoute(route));
  await page.route('**/api/views/cryptowallets',route=>response(route,200,{rows:[wallet]}));
  await page.route('**/api/crypto/wallet',route=>response(route,200,{address_id:wallet.address_id,network:wallet.network,public_address:'receiving-fixture',qr:'data:image/png;base64,AA=='}));
  await page.getByRole('button',{name:'Authorize',exact:true}).click();
  const terminals=await terminalRequest;
  await page.locator('nav a[href="#wallets"]').click();
  const markets=await marketRequest;
  await page.getByRole('button',{name:'Receive ETH',exact:true}).click();
  await page.locator('dialog[open] code').filter({hasText:'receiving-fixture'}).waitFor();
  await response(terminals,503,{code:'POS_READ',message:'POS terminals could not be loaded.'});
  await response(markets,503,{code:'MARKET_READ',message:'Market prices could not be loaded.'});
  await page.locator('[data-market-read-error]').filter({hasText:'Market prices could not be loaded.'}).waitFor({state:'attached'});
  assert.equal(await page.locator('#notice').isHidden(),true);
  assert.equal(await page.locator('#crypto-wallet-desk [data-crypto-error]').textContent(),'');
  assert.equal(await page.getByText('POS terminals could not be loaded.',{exact:true}).count(),0);
  assert.equal(await page.locator('dialog[open]').count(),1);
  assert.equal(await page.locator('dialog[open]').evaluate(el=>el.parentElement.tagName),'BODY');
 }finally{await page.close();}
});

// The bank owner: Open account → Currency "Securities" with "Quality selector (Stock,Bonds, Futures, CDs, Commodity others) short
// description, ID, ISIN/Cusip, counted units, issuing pice, denomination, market price total, price".
for(const width of [390,834,1440])test('Open account opens a securities account with its Quality, prices in % for bonds and the bank\'s total at '+width+'px',async()=>{
 const page=await browser.newPage({viewport:{width,height:950}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#accounts');await page.getByRole('heading',{name:'Account holders',exact:true}).waitFor();
  await page.getByRole('button',{name:'Open account',exact:true}).click();const form=page.locator('#action-form');
  await form.getByLabel('Account type',{exact:true}).selectOption('BUSINESS');await form.getByLabel('Account holder register',{exact:true}).selectOption(business.user_id);
  await form.getByLabel('Currency',{exact:true}).selectOption('SECURITIES');
  for(const label of ['Quality','Short description','ID','ISIN / CUSIP','Counted units','Denomination','Price currency','Issuing price','Market price'])assert.equal(await form.getByLabel(label,{exact:true}).isVisible(),true,label);
  await form.getByLabel('Quality',{exact:true}).selectOption('BONDS');
  await form.getByLabel('Short description',{exact:true}).fill('Fixture green bond 2031');await form.getByLabel('ID',{exact:true}).fill('FGB-2031');await form.getByLabel('ISIN / CUSIP',{exact:true}).fill('US0378331005');
  await form.getByLabel('Counted units',{exact:true}).fill('1.000');await form.getByLabel('Denomination',{exact:true}).fill('1.000');
  await form.getByLabel('Issuing price (%)',{exact:true}).fill('100');await form.getByLabel('Market price (%)',{exact:true}).fill('98,5');
  assert.equal(await form.locator('output[name=total]').textContent(),'985.000,00 EUR');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the page needs no sideways scrolling');
  const dialog=await page.locator('#form-dialog').boundingBox();assert.ok(dialog.x>=0&&dialog.x+dialog.width<=width,'the form fits the screen');
  const start=calls.length;await form.getByRole('button',{name:'Open account',exact:true}).click();await page.getByText('Saved successfully.',{exact:true}).waitFor();
  assert.equal(calls.length,start+1);assert.equal(calls.at(-1).path,'/api/accounts/open');
  assert.deepEqual(calls.at(-1).body,{userId:business.user_id,accountType:'BUSINESS',securities:{quality:'BONDS',description:'Fixture green bond 2031',identifier:'FGB-2031',
   isinCusip:'US0378331005',quantity:'1000',denomination:'1000',currency:'EUR',issuingPrice:'100',marketPrice:'98.5'}});
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
test('the banking form shows server validation beside its field and accepts a corrected retry',async()=>{
 const page=await browser.newPage();let attempts=0;
 try{
  await page.route('**/api/accounts/open',route=>++attempts===1
   ?route.fulfill({status:422,json:{code:'INVALID_FIELD',field:'fullName',message:'Check the account holder.'}})
   :route.fulfill({json:{accounts:[]}}));
  await page.goto(base+'/admin#accounts');
  await page.getByRole('button',{name:'Open account',exact:true}).click();
  const dialog=page.locator('#form-dialog'),name=dialog.getByLabel('Account name / holder',{exact:true});
  await dialog.getByLabel('Account type',{exact:true}).selectOption('BUSINESS');
  await dialog.getByLabel('Account holder register',{exact:true}).selectOption('NEW');
  await name.fill('First holder');await dialog.locator('[name=currency]').selectOption('EUR');
  await dialog.getByRole('button',{name:'Open account',exact:true}).click();
  await dialog.locator('#action-field-error').waitFor();assert.equal(await name.getAttribute('aria-invalid'),'true');
  assert.equal(await name.locator('..').getByRole('alert').textContent(),'Check the account holder.');
  assert.equal(await page.locator('#notice').isHidden(),true);
  await name.fill('Updated holder');assert.equal(await name.getAttribute('aria-invalid'),null);
  await dialog.getByRole('button',{name:'Open account',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(attempts,2);
 }finally{await page.close();}
});


test('NOSTRO creation uses one floating desk with intermediary details below the bank and one submit',async()=>{
 const page=await browser.newPage({viewport:{width:1080,height:980}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#accounts');
  await page.getByRole('button',{name:'Open NOSTRO',exact:true}).click();
  const main=page.locator('.account-group-dialog [data-nostro-register]');
  await main.waitFor();
  assert.equal(await page.getByRole('button',{name:'Register intermediary bank',exact:true}).count(),0);
  assert.equal(await page.locator('[data-intermediary-register]').count(),0);
  assert.equal(await page.getByRole('heading',{name:'Intermediary bank register',exact:true}).count(),0);
  assert.match(await main.innerText(),/Global Transit Bank/);
  assert.match(await main.innerText(),/INTERMEDIARY-REF/);
  assert.equal(await main.locator('[data-nostro-row="'+nostroCash.cash_account_id+'"] [data-nostro-intermediary="'+intermediary.intermediary_id+'"]').count(),1);
  await page.getByRole('button',{name:'Close NOSTRO',exact:true}).click();
  await page.getByRole('button',{name:'Register NOSTRO',exact:true}).click();
  const dialog=page.locator('#form-dialog');
  await dialog.waitFor({state:'visible'});
  assert.equal(await dialog.evaluate(el=>el.parentElement.tagName),'BODY');
  const primary=dialog.locator('fieldset.nostro-primary-fields'),incoming=dialog.locator('fieldset.incoming-intermediary-fields');
  assert.equal(await primary.count(),1);assert.equal(await incoming.count(),1);
  assert.equal(await dialog.locator('fieldset').evaluateAll(fs=>fs[0].getBoundingClientRect().top<fs[1].getBoundingClientRect().top),true);
  assert.equal(await dialog.getByRole('button',{name:'Register NOSTRO',exact:true}).count(),1);
  assert.equal(await incoming.locator('input[required]').count(),0);
  await primary.getByLabel('Bank name',{exact:true}).fill('New NOSTRO Bank');
  await primary.getByLabel('Account class',{exact:true}).selectOption('CORRESPONDENT_BANK');
  await primary.getByLabel('Bank BIC',{exact:true}).fill('CHASUS33XXX');
  await primary.getByLabel('External account number',{exact:true}).fill('NEW-SETTLEMENT-01');
  await primary.getByLabel('Currency',{exact:true}).selectOption('USD');
  await primary.getByLabel('Bank address',{exact:true}).fill('1 Bank Road, USA');
  await primary.getByLabel('Account name',{exact:true}).fill('AVISPay PLC');
  await primary.getByLabel('Reference',{exact:true}).fill('NOSTRO-REF-01');
  await incoming.getByLabel('Intermediary bank name',{exact:true}).fill('Receiving Intermediary');
  await incoming.getByLabel('Intermediary bank address',{exact:true}).fill('2 Transit Street, USA');
  await incoming.getByLabel('Intermediary account name',{exact:true}).fill('AVISPay PLC Incoming');
  await incoming.getByLabel('Intermediary reference',{exact:true}).fill('INT-REF-01');
  const start=calls.length;
  await dialog.getByRole('button',{name:'Register NOSTRO',exact:true}).click();
  await page.getByText('Saved successfully.',{exact:true}).waitFor();
  const writes=calls.slice(start);
  assert.equal(writes.length,1);
  assert.equal(writes[0].path,'/api/correspondents');
  assert.equal(writes[0].body.institutionName,'New NOSTRO Bank');
  assert.equal(writes[0].body.intermediary.bankName,'Receiving Intermediary');
  assert.equal(writes[0].body.intermediary.reference,'INT-REF-01');
  assert.equal(writes[0].body.intermediary.accountName,'AVISPay PLC Incoming');
  assert.equal(writes[0].body.intermediaryBankName,undefined);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
test('editing a registered NOSTRO manages its existing intermediary in the same floating window',async()=>{
 const page=await browser.newPage({viewport:{width:1080,height:980}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/admin#accounts');
  await page.getByRole('button',{name:'Open NOSTRO',exact:true}).click();
  const main=page.locator('.account-group-dialog [data-nostro-register]');
  await main.waitFor();
  await main.getByRole('button',{name:'Edit NOSTRO & intermediary'}).click();
  const dialog=page.locator('#form-dialog');
  await dialog.getByLabel('Bank name',{exact:true}).waitFor();
  // The NOSTRO bank, its custody connections - shown only once "Custodial" is chosen in its currency list - and the intermediary.
  assert.equal(await dialog.locator('fieldset').count(),3);
  assert.equal(await dialog.locator('[data-custody]').isHidden(),true);
  assert.equal(await dialog.getByLabel('Bank name',{exact:true}).inputValue(),'Existing NOSTRO Bank');
  assert.equal(await dialog.getByLabel('Incoming intermediary selection',{exact:true}).inputValue(),'');
  assert.equal(await dialog.getByLabel('Intermediary bank name',{exact:true}).inputValue(),'');
  assert.equal(await dialog.getByLabel('Intermediary bank name',{exact:true}).isDisabled(),true);
  await dialog.getByLabel('Incoming intermediary selection',{exact:true}).selectOption(intermediary.intermediary_id);
  assert.equal(await dialog.getByLabel('Intermediary bank name',{exact:true}).inputValue(),'Global Transit Bank');
  assert.equal(await dialog.getByLabel('Intermediary reference',{exact:true}).inputValue(),'INTERMEDIARY-REF');
  await dialog.getByLabel('Bank address',{exact:true}).fill('New Main Bank Street');
  await dialog.getByLabel('Intermediary bank address',{exact:true}).fill('New Transit Street');
  const start=calls.length;
  await dialog.getByRole('button',{name:'Save NOSTRO & intermediary',exact:true}).click();
  await page.getByText('Saved successfully.',{exact:true}).waitFor();
  const writes=calls.slice(start);
  assert.equal(writes.length,1);
  assert.equal(writes[0].path,'/api/correspondents/details');
  assert.equal(writes[0].body.cashAccountId,nostroCash.cash_account_id);
  assert.equal(writes[0].body.bankAddress,'New Main Bank Street');
  assert.equal(writes[0].body.intermediary.intermediaryId,intermediary.intermediary_id);
  assert.equal(writes[0].body.intermediary.bankAddress,'New Transit Street');
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
