import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';

// The bank owner, on the NOSTRO & incoming intermediary window: "in the currency selector must be "Custodial" added and when that is
// selected then must become below several options including SSI connection and broker API or manually trading ticket creation ...
// and a + for further gateways connections", "both with ticket form" and "The trade ticket must be Bloomberg formatting with Qnt,
// denomination and total and SSi for delivery popup window and printable". Phone, iPad and PC, with fictitious records only.
let server,browser,base;
const cases=new Map();
const cash='51000000-0000-4000-8000-000000000001';
const ssi={connectionId:'52000000-0000-4000-8000-000000000001',type:'SSI',details:{pset:'TESTGB2LXXX',agentBic:'TESTGB2L',safekeepingAccount:'SAFE-001',market:'Fixture market'},apiKey:false};
const broker={connectionId:'52000000-0000-4000-8000-000000000002',type:'BROKER_API',details:{brokerName:'Fixture Broker',apiAddress:'https://broker.invalid/api'},apiKey:true};
const desk={connectionId:'52000000-0000-4000-8000-000000000003',type:'TRADE_TICKET',details:{deskName:'Fixture desk',deliveryWay:'EMAIL',address:'desk@bank.invalid'},apiKey:false};
const register={cash_account_id:cash,institution_name:'Custody Fixture Bank',institution_type:'CORRESPONDENT_BANK',iban_or_account_no:'CUSTODY-ACCOUNT-01',bic_code:'TESTGB2LXXX',currency_code:'EUR',
 bank_address:'1 Custody Road',account_name:'Custody holder',aba:'',bank_reference:'Securities Custodial',custodial:true,custody_connections:[ssi,broker,desk],intermediaries:[]};
const ticket={ticket_id:'53000000-0000-4000-8000-000000000001',ticket_number:'7',cash_account_id:cash,institution_name:register.institution_name,side:'BUY',isin:'US0378331005',
 quantity:'1000.000000000000000000',denomination:'1000.000000000000000000',price_basis:'PERCENT',price:'101.250000000000000000',total:'1012500.000000000000000000',currency_code:'EUR',
 trade_date:'2026-12-01',settlement_date:'2026-12-03',ssi:ssi.details,desk:desk.details,created_at:'2026-12-01T10:15:00Z'};
const session={admin:true,canSwitchWorkspace:false,username:'Fixture operator',csrf:'fixture-csrf'};

before(async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://fixture.invalid'),json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  try{
   if(url.pathname==='/'){
    const id=url.searchParams.get('case');cases.set(id,{writes:[],unexpected:[]});res.setHeader('set-cookie','custody_fixture='+id+'; SameSite=Strict; Path=/');res.setHeader('content-type','text/html');return res.end(html);
   }
   const id=/(?:^|;\s*)custody_fixture=([^;]+)/.exec(req.headers.cookie||'')?.[1],state=cases.get(id);
   if(url.pathname.startsWith('/api/')&&!state){res.statusCode=400;return json({message:'Missing browser fixture'});}
   if(req.method==='POST'){
    let raw='';for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw);state.writes.push({path:url.pathname,input});
    if(url.pathname==='/api/correspondents/details')return json({cashAccountId:cash,custodial:true});
    if(url.pathname==='/api/custody/tickets')return json({id:'53000000-0000-4000-8000-000000000002',ticket:{...ticket,ticket_id:'53000000-0000-4000-8000-000000000002',ticket_number:'8',trade_date:input.tradeDate,settlement_date:input.settlementDate}});
    if(url.pathname==='/api/logout')return json({});
    state.unexpected.push(url.pathname);res.statusCode=400;return json({message:'Unexpected fixture write'});
   }
   if(url.pathname==='/api/session')return json(session);
   if(url.pathname==='/api/frontend-users/status'){res.statusCode=403;return json({code:'FORBIDDEN'});}
   if(url.pathname.startsWith('/api/views/'))return json({rows:({nostroclearing:[register],custodytickets:[ticket]})[url.pathname.split('/').at(-1)]||[]});
   if(/^\/[a-z][a-z0-9-]*\.(mjs|css)$/.test(url.pathname)){
    res.setHeader('content-type',url.pathname.endsWith('.css')?'text/css':'text/javascript');return res.end(await readFile(new URL('../public'+url.pathname,import.meta.url)));
   }
   if(url.pathname.startsWith('/api/'))state.unexpected.push(url.pathname);
   res.statusCode=404;res.end();
  }catch(error){res.statusCode=500;json({message:error.message});}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
 await mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});

async function fits(locator,width){
 const box=await locator.evaluate(el=>{const r=el.getBoundingClientRect();return {x:r.x,right:r.right,y:r.y,bottom:r.bottom,clientWidth:el.clientWidth,scrollWidth:el.scrollWidth,page:document.documentElement.scrollWidth,height:innerHeight};});
 assert.ok(box.x>=0&&box.right<=width+1,'inside the screen');assert.ok(box.y>=0&&box.bottom<=box.height+1,'inside the screen height');
 assert.ok(box.scrollWidth<=box.clientWidth+1,'no horizontal clipping');assert.ok(box.page<=width+1,'the page fits');
}
async function save(page,state){
 const before=state.writes.length;
 await page.locator('#submit-action').click();await page.waitForFunction(()=>!document.querySelector('#form-dialog').open);assert.equal(state.writes.length,before+1);
 await page.waitForFunction(()=>document.querySelector('#panels')?.getAttribute('aria-busy')==='false');
 return state.writes.at(-1);
}

for(const width of [390,834,1440])test('Custodial NOSTRO, its connections and the printable trade ticket work at '+width+'px',async()=>{
 const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage(),errors=[],external=[];
 page.on('pageerror',error=>errors.push(error.message));
 await context.route('**/*',route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push(route.request().url());return route.abort();});
 try{
  await page.goto(base+'/?case='+width+'#accounts');const state=cases.get(String(width));
  await page.getByRole('button',{name:'Open NOSTRO',exact:true}).click();
  const group=page.locator('.account-group-dialog'),table=group.locator('[data-nostro-register]');await table.waitFor();
  const row=table.locator('tbody tr').first();
  assert.equal(await row.locator('td').nth(2).textContent(),'CustodialEUR');
  assert.deepEqual(await row.locator('[data-nostro-custody]').allTextContents(),['SSI connection · TESTGB2LXXX · TESTGB2L · SAFE-001 · Fixture market','Broker API · Fixture Broker · https://broker.invalid/api','Manual trade ticket · Fixture desk · E-mail · desk@bank.invalid']);
  assert.equal(await row.locator('.nostro-management-actions button').count(),6);assert.equal(await group.locator('[data-custody-tickets]').count(),1);
  await table.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/nostro-custody-register-'+width+'.png'});

  // Edit: Custodial chosen, its connections below; + one more host clearing; saved as one list.
  await row.locator('[data-nostro-edit]').click();const form=page.locator('#action-form'),custody=form.locator('[data-custody]');await custody.waitFor();
  assert.equal(await form.locator('[name=currency]').inputValue(),'CUSTODIAL');assert.equal(await custody.locator('[data-custody-slot]').count(),3);
  assert.equal(await custody.locator('[name="custody-1-apiKey"]').inputValue(),'');
  await custody.locator('[data-custody-add]').click();await form.locator('[name="custody-3-type"]').selectOption('HOST_CLEARING');
  await form.locator('[name="custody-3-clearingHouse"]').fill('DTC');await form.locator('[name="custody-3-participantNumber"]').fill('HOST-1');
  await fits(page.locator('#form-dialog'),width);await custody.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/nostro-custody-connections-'+width+'.png'});
  const edit=await save(page,state);
  assert.equal(edit.path,'/api/correspondents/details');assert.equal(edit.input.custodial,true);assert.equal(Object.hasOwn(edit.input,'currency'),false);
  assert.deepEqual(Object.keys(edit.input).filter(name=>name.startsWith('custody-')),[]);
  assert.deepEqual(edit.input.custody.map(c=>c.type),['SSI','BROKER_API','TRADE_TICKET','HOST_CLEARING']);
  assert.deepEqual(edit.input.custody[1],{connectionId:broker.connectionId,type:'BROKER_API',details:broker.details},'a saved key left empty is not sent');
  assert.deepEqual(edit.input.custody[3],{type:'HOST_CLEARING',details:{clearingHouse:'DTC',participantNumber:'HOST-1'}});

  // The trade ticket form, then the issued ticket in its own popup.
  await group.locator('[data-nostro-ticket]').click();await form.locator('[name=deskConnectionId]').waitFor();
  assert.equal(await form.locator('[name=deskConnectionId]').inputValue(),desk.connectionId);assert.equal(await form.locator('[name=ssiConnectionId]').inputValue(),ssi.connectionId);
  const today=await form.locator('[name=tradeDate]').inputValue(),settle=new Date(Date.parse(today+'T00:00:00Z')+2*86400000).toISOString().slice(0,10);
  await form.locator('[name=side]').selectOption('BUY');await form.locator('[name=isin]').fill('us0378331005');
  await form.locator('[name=quantity]').fill('1.000');await form.locator('[name=denomination]').fill('1.000');await form.locator('[name=price]').fill('101,25');
  await form.locator('[name=settlementDate]').fill(settle);
  assert.equal(await form.locator('[data-custody-ticket-total]').textContent(),'1.012.500,00 EUR');
  await fits(page.locator('#form-dialog'),width);await page.screenshot({path:'test-results/nostro-custody-ticket-form-'+width+'.png'});
  const issued=await save(page,state);
  assert.deepEqual(issued.input,{cashAccountId:cash,deskConnectionId:desk.connectionId,ssiConnectionId:ssi.connectionId,side:'BUY',isin:'US0378331005',
   quantity:'1000',denomination:'1000',priceBasis:'PERCENT',price:'101.25',tradeDate:today,settlementDate:settle});
  const popup=page.locator('[data-custody-ticket-dialog]');await popup.waitFor();await fits(popup,width);
  assert.match(await popup.textContent(),/TRADE TICKET\s*CT 000008/);
  for(const line of ['QNT1.000','DENOMINATION1.000,00 EUR','PRICE101,25 %','TOTAL1.012.500,00 EUR','SSI FOR DELIVERY','PLACE OF SETTLEMENT (BIC)TESTGB2LXXX'])assert.ok((await popup.textContent()).includes(line),line);
  await page.screenshot({path:'test-results/nostro-custody-ticket-'+width+'.png'});
  if(width===1440){
   const handle=await popup.locator('.custody-ticket-head').boundingBox();
   await page.mouse.move(handle.x+40,handle.y+8);await page.mouse.down();await page.mouse.move(handle.x+120,handle.y+40);await page.mouse.up();
   assert.equal(await popup.evaluate(el=>el.style.margin),'0px');await fits(popup,width);
  }
  // Printed, the ticket alone: everything else on the page and the window's own buttons stay off the paper.
  await page.emulateMedia({media:'print'});
  const printed=await page.evaluate(()=>({others:[...document.body.children].filter(el=>!el.matches('.custody-ticket-dialog')).map(el=>getComputedStyle(el).display),
   ticket:getComputedStyle(document.querySelector('.custody-ticket')).display,actions:getComputedStyle(document.querySelector('.custody-ticket-actions')).display,
   height:document.querySelector('.custody-ticket-dialog').scrollHeight,visible:document.querySelector('.custody-ticket-dialog').clientHeight,
   width:document.querySelector('.custody-ticket-dialog').getBoundingClientRect().width,page:document.documentElement.clientWidth}));
  assert.ok(printed.others.length&&printed.others.every(display=>display==='none'),'nothing else prints');
  assert.notEqual(printed.ticket,'none');assert.equal(printed.actions,'none');assert.ok(printed.visible>=printed.height-1,'the whole ticket prints, nothing cut');
  assert.ok(printed.width>=printed.page-1,'printed across the whole page width, never shrunk to a narrow column');
  if(width===1440)await page.pdf({path:'test-results/nostro-custody-ticket.pdf',format:'A4',printBackground:true});
  await page.emulateMedia({media:'screen'});
  await popup.locator('[data-custody-ticket-close]').click();assert.equal(await page.locator('[data-custody-ticket-dialog]').count(),0);

  // An issued ticket opens again from the Trade tickets list.
  await group.locator('[data-custody-tickets] summary').click();await group.locator('[data-custody-ticket-open]').click();
  await popup.waitFor();assert.match(await popup.textContent(),/CT 000007/);await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-custody-ticket-dialog]').count(),0);
  assert.deepEqual(state.unexpected,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 }finally{await context.close();}
});
