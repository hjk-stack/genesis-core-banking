import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

// The bank owner: "the frontend users registration are an extra tile containing all the users in a scroller as there will be
// thousands of users registered and each user must be connected to the Contact incubator and its Bio verification and the accounts
// what the user has and status (private, business, etc.) and the cards a user has issued and the shop data a user has (if any) and a
// restriction button ... or accepted without documents and special trucking tools for unbanked people with account limits selectable".
let server,browser,base,running=0;const calls=[],reads=[];
const controls=()=>({restriction:'OPEN',acceptedWithoutDocuments:false,limitCurrency:'EUR',maxBalance:'2000',maxTransfer:'2000',maxMonth:'2000'});
const plainUser=n=>({key:'p:fixture-'+String(n).padStart(3,'0'),name:'Fixture User '+String(n).padStart(3,'0'),email:'user'+n+'@example.test',status:['PRIVATE','BUSINESS','VIP','INSTITUTE'][n%4],
 registeredAt:'2026-02-01T09:00:00.000Z',member:{status:'active'},contact:null,bio:null,accounts:[],cards:[],shops:[],documents:0,controls:controls()});
const gold={...plainUser(0),key:'p:gold-member',name:'Anna Gold Fixture',email:'gold@example.test',status:'GOLD',
 contact:{name:'Gold Fixture Member',organization:'Fixture Holdings',emails:['office@example.test'],phones:['+10000000001'],street:'',postalCode:'',city:'Fixture City',region:'',country:'Tunisia'},
 bio:{state:'operative',missing:[],screening:'clear',decision:null,profile:null,documentTypes:{id:'passport',address:'utility-bill'},scan:null,documents:2},
 accounts:[{number:'QB-1',type:'private',typeLabel:'Private account',currency:'EUR',balance:'1230.50',status:'active',openedAt:'2026-02-02T09:00:00.000Z'}],
 cards:[{last4:'1234',kind:'gold',kindLabel:'Gold card',state:'active',blocked:'',accountNumber:'QB-1',currency:'EUR',orderedAt:null,deliveredAt:null}],
 shops:[{number:'07-01',name:'Fixture Shop',buildingName:'07 Fixture Hall',status:'active',ownShop:false,plan:{name:'Basic',period:'month',paidUntil:'2026-12-31',active:true}}],documents:2};
const users=[gold,...Array.from({length:120},(_,i)=>plainUser(i+1))].sort((a,b)=>a.name.toLowerCase()<b.name.toLowerCase()?-1:1);
const status=()=>({running:running>0,total:users.length,refreshedAt:new Date().toISOString(),last:{users:users.length,documents:2,error:null}});
before(async()=>{
 server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://fixture'),respond=(data,code=200)=>{res.statusCode=code;res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
  if(['/admin','/customer'].includes(url.pathname)){res.setHeader('set-cookie','fixture-role='+url.pathname.slice(1)+'; Path=/');res.setHeader('content-type','text/html');return res.end(await readFile(new URL('../index.html',import.meta.url)));}
  const admin=req.headers.cookie?.includes('fixture-role=admin');
  if(url.pathname==='/api/session')return respond({username:'fixture',csrf:'isolated',admin,customerUserId:admin?null:'2',canSwitchWorkspace:false});
  if(url.pathname.startsWith('/api/frontend-users'))reads.push(url.pathname+url.search);
  if(url.pathname.startsWith('/api/frontend-users')&&!admin)return respond({code:'FORBIDDEN'},403);
  if(url.pathname==='/api/frontend-users/status'){const s=status();if(running>0)running--;return respond(s);}
  if(url.pathname==='/api/frontend-users'){
   const q=(url.searchParams.get('q')||'').toLowerCase(),found=users.filter(u=>!q||(u.name+' '+u.email).toLowerCase().includes(q));
   const start=url.searchParams.get('after')?found.findIndex(u=>u.key===url.searchParams.get('after'))+1:0,page=found.slice(start,start+50);
   return respond({total:found.length,rows:page,next:start+50<found.length?page.at(-1).key:null});
  }
  if(url.pathname==='/api/frontend-users/user')return respond({...users.find(u=>u.key===url.searchParams.get('key')),documents:[
   {kind:'id',position:0,file_name:'passport.pdf',content_type:'application/pdf',size:16,copied_at:'2026-11-30T08:00:00.000Z'},
   {kind:'address',position:0,file_name:'bill.png',content_type:'image/png',size:8,copied_at:'2026-11-30T08:00:00.000Z'}]});
  if(url.pathname==='/api/frontend-users/document'){res.setHeader('content-type','application/pdf');return res.end('%PDF-1.4 fixture');}
  if(url.pathname.startsWith('/api/views/'))return respond({rows:url.pathname.endsWith('/fxrates')?[{currency_code:'USD',units_per_eur:'1.100000000000000000',source:'ECB',source_date:'2026-11-27'}]:[]});
  if(req.method==='POST'&&url.pathname.startsWith('/api/')){
   let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');calls.push({path:url.pathname,body});
   if(url.pathname==='/api/frontend-users/refresh'){running=2;return respond({running:true,refreshId:'fixture'});}
   if(url.pathname==='/api/frontend-users/controls'){const u=users.find(v=>v.key===body.key);Object.assign(u.controls,body);delete u.controls.key;return respond({id:body.key,key:body.key,restriction:body.restriction});}
   return respond({id:'fixture'});
  }
  if(['/european-number.mjs','/wallet-trading-scroller.mjs','/wallet-trading-scroller.css','/approved-robot.mjs','/crypto-workspace.mjs','/rolling-converter-admin.mjs','/security-optic.mjs','/crypto-basket.mjs','/treasury-source.mjs','/trading-panel.mjs','/trading-testing.mjs','/trading-live.mjs','/index-advice.mjs','/crypto.css','/app.mjs','/open-account-register.mjs','/frontend-users.mjs','/abiq-generator.mjs','/abiq-number.mjs','/portfolio.mjs','/nostro-clearing.mjs','/custody-connections.mjs','/checkout-ip.mjs','/fin-terminal-switch.mjs','/exchange-intent.mjs','/accounts.mjs','/cards.mjs','/payment-wizard.mjs','/card-message.mjs','/styles.css'].includes(url.pathname)){
   res.setHeader('content-type',url.pathname.endsWith('.css')?'text/css':'text/javascript');return res.end(await readFile(new URL('../public'+url.pathname,import.meta.url)));
  }
  res.writeHead(404);res.end();
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
});
const until=async(check,ms=5000)=>{const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('timed out');await new Promise(r=>setTimeout(r,25));}};
after(async()=>{await browser?.close();if(server)await new Promise(r=>server.close(r));});
const openWindow=async page=>{
 await page.goto(base+'/admin#accounts');
 const tile=page.getByRole('button',{name:'Open Frontend users',exact:true});await tile.waitFor();
 await tile.click();const dialog=page.locator('dialog.frontend-users-dialog[open]');await dialog.waitFor();
 await page.waitForFunction(()=>document.querySelectorAll('dialog.frontend-users-dialog [data-fu-user]').length===50);
 return {tile,dialog};
};

// A screen taller than fifty users is never left with fifty: the next fifty come without a scroll (CI of PR #190 stopped at fifty).
test('on a screen taller than fifty users the next fifty come without a scroll',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:16000}});
 try{
  await page.goto(base+'/admin#accounts');
  await page.getByRole('button',{name:'Open Frontend users',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('dialog.frontend-users-dialog [data-fu-user]').length>=100,null,{timeout:15000});
  const keys=await page.locator('dialog.frontend-users-dialog [data-fu-user]').evaluateAll(rows=>rows.map(r=>r.dataset.fuUser));
  assert.equal(new Set(keys).size,keys.length,'each user once');
 }finally{await page.close();}
});
test('the tile opens every user in one scroller, fifty more as it nears its end, found by search, with all that is known of each',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 try{
  const {tile,dialog}=await openWindow(page);
  assert.match(await tile.innerText(),/Frontend users[\s\S]*121 users[\s\S]*Refreshed/);
  assert.match(await dialog.locator('[data-fu-summary]').innerText(),/^121 users · Refreshed /);
  for(const shown of [100,121]){
   await dialog.evaluate(d=>{d.scrollTop=d.scrollHeight;});
   await page.waitForFunction(n=>document.querySelectorAll('dialog.frontend-users-dialog [data-fu-user]').length===n,shown);
  }
  assert.equal(await dialog.locator('[data-fu-count]').innerText(),'121 users');
  await dialog.getByRole('searchbox',{name:'Search users'}).fill('gold fixture');
  await page.waitForFunction(()=>document.querySelectorAll('dialog.frontend-users-dialog [data-fu-user]').length===1);
  const row=dialog.locator('[data-fu-user="p:gold-member"]'),fact=async label=>(await row.locator('dt',{hasText:label}).evaluate(dt=>dt.nextElementSibling.innerText)).trim();
  assert.equal(await dialog.locator('[data-fu-count]').innerText(),'1 user');
  assert.equal(await row.locator('.fu-status').innerText(),'GOLD');
  assert.equal(await fact('Contact incubator'),'Fixture Holdings · Fixture City, Tunisia · +10000000001 · office@example.test');
  assert.equal(await fact('Bio verification'),'Verified · 2 documents');
  assert.equal(await fact('Accounts'),'QB-1 · Private account · 1.230,50 EUR');
  assert.equal(await fact('Cards'),'•••• 1234 · Gold card · active');
  assert.equal(await fact('Shop'),'Fixture Shop · 07-01 · 07 Fixture Hall · Basic');
  // The documents of the Bio verification, each in its own window from the bank's protected storage.
  await row.getByRole('button',{name:'Documents'}).click();
  await row.getByRole('button',{name:'Identity document · passport.pdf'}).click();
  const viewer=page.locator('dialog.frontend-document-dialog[open]');await viewer.waitFor();
  assert.match(await viewer.locator('iframe').getAttribute('src'),/^blob:/);
  await viewer.getByRole('button',{name:'Close Identity document'}).click();await viewer.waitFor({state:'detached'}).catch(()=>{});
  assert.equal(await page.locator('dialog.frontend-document-dialog[open]').count(),0);
  assert.ok(reads.includes('/api/frontend-users/document?key=p%3Agold-member&kind=id&position=0'));
  // ↻ reads avis.land again; the window follows it and shows the copy anew.
  const before=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/frontend-users?')).length);
  await dialog.getByRole('button',{name:'Refresh from avis.land'}).click();
  await page.waitForFunction(()=>document.querySelector('dialog.frontend-users-dialog [data-fu-refresh]').disabled);
  await page.waitForFunction(()=>!document.querySelector('dialog.frontend-users-dialog [data-fu-refresh]').disabled,null,{timeout:15000});
  await page.waitForFunction(n=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/frontend-users?')).length>n,before,{timeout:15000});
  assert.equal(calls.filter(c=>c.path==='/api/frontend-users/refresh').length,1);
  await dialog.getByRole('button',{name:'Close Frontend users'}).click();
  assert.equal(await page.locator('dialog.frontend-users-dialog[open]').count(),0);
 }finally{await page.close();}
});

test('the restriction and "Accepted without documents" are kept at once, the limits in their currency at the bank\'s rate',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 try{
  const {dialog}=await openWindow(page);
  const row=dialog.locator('[data-fu-user="p:fixture-001"]');
  await row.getByRole('combobox',{name:'Restriction of Fixture User 001'}).selectOption('BLOCKED_MONEY');
  await page.waitForFunction(()=>document.querySelector('[data-fu-user="p:fixture-001"]').dataset.restriction==='BLOCKED_MONEY');
  assert.deepEqual(calls.at(-1),{path:'/api/frontend-users/controls',body:{key:'p:fixture-001',restriction:'BLOCKED_MONEY',acceptedWithoutDocuments:false,limitCurrency:'EUR',maxBalance:'2000',maxTransfer:'2000',maxMonth:'2000'}});
  await row.getByRole('checkbox',{name:'Accepted without documents: Fixture User 001'}).check();
  await until(()=>calls.at(-1).body.acceptedWithoutDocuments===true);assert.equal(calls.at(-1).body.restriction,'BLOCKED_MONEY');
  await row.getByRole('button',{name:'Limits · EUR'}).click();
  const field=name=>row.getByRole('textbox',{name,exact:true});
  await field('Maximum balance').waitFor();
  assert.deepEqual([await field('Maximum balance').inputValue(),await field('Maximum per transfer').inputValue(),await field('Maximum per month').inputValue()],['2.000','2.000','2.000']);
  // "Each limit starts at 2.000 €, or the countervalue at the bank's published rate."
  await row.getByRole('combobox',{name:'Limit currency'}).selectOption('USD');
  assert.deepEqual([await field('Maximum balance').inputValue(),await field('Maximum per transfer').inputValue(),await field('Maximum per month').inputValue()],['2.200','2.200','2.200']);
  await field('Maximum per transfer').fill('500,50');
  await row.getByRole('button',{name:'Save limits'}).click();
  await row.getByRole('button',{name:'Limits · USD'}).waitFor();
  assert.deepEqual(calls.at(-1).body,{key:'p:fixture-001',restriction:'BLOCKED_MONEY',acceptedWithoutDocuments:true,limitCurrency:'USD',maxBalance:'2200',maxTransfer:'500.50',maxMonth:'2200'});
  assert.equal(await row.locator('[data-fu-limits-form]').isHidden(),true);
  // A figure in the US form is no figure here: nothing is sent.
  const sent=calls.length;
  await row.getByRole('button',{name:'Limits · USD'}).click();await field('Maximum balance').fill('1,000.50');
  await row.getByRole('button',{name:'Save limits'}).click();await page.waitForTimeout(150);
  assert.equal(calls.length,sent);
 }finally{await page.close();}
});

test('the window and its users fit the phone, the iPad and the PC; a customer has no tile',async()=>{
 const S=process.env.FRONTEND_USERS_SHOTS;
 for(const [name,viewport] of [['phone',{width:390,height:844}],['ipad',{width:834,height:1112}],['pc',{width:1440,height:900}]]){
  const page=await browser.newPage({viewport});
  try{
   if(S)await page.goto(base+'/admin#accounts').then(()=>page.getByRole('button',{name:'Open Frontend users',exact:true}).waitFor()).then(()=>page.screenshot({path:S+'/fu-tile-'+name+'.png'}));
   const {dialog}=await openWindow(page);
   await dialog.locator('[data-fu-user="p:gold-member"]').getByRole('button',{name:/^Limits/}).click();
   await dialog.locator('[data-fu-user="p:gold-member"] [data-fu-limits-form] input').first().waitFor();
   const box=await dialog.boundingBox();
   assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width&&box.y+box.height<=viewport.height,name+': the window stays on the screen');
   assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),name+': nothing runs out sideways');
   const overflow=await dialog.evaluate(d=>{const r=d.getBoundingClientRect();return [...d.querySelectorAll('.fu-row,.fu-row select,.fu-row button,.fu-row input,.fu-facts dd')].filter(e=>{const b=e.getBoundingClientRect();return b.width&&(b.left<r.left-1||b.right>r.right+1);}).length;});
   assert.equal(overflow,0,name+': every user fits its window');
   if(S)await page.screenshot({path:S+'/fu-window-'+name+'.png'});
  }finally{await page.close();}
 }
 const customer=await browser.newPage({viewport:{width:1440,height:900}});
 try{
  const asked=reads.length;
  await customer.goto(base+'/customer#accounts');await customer.locator('#panels[aria-busy="false"]').waitFor();
  assert.equal(await customer.locator('[data-frontend-users]').count(),0);
  assert.equal(reads.length,asked,'a customer\'s page never asks for the users');
 }finally{await customer.close();}
});
