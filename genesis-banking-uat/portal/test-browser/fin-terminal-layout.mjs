import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
const openTraces=new WeakMap();
const diagnosticUrl=value=>{
 try{const url=new URL(value);return (url.protocol==='about:'?url.href:url.origin+url.pathname+
  (url.searchParams.has('window')?'?window='+url.searchParams.get('window'):''))+url.hash.slice(0,60);}
 catch{return String(value).slice(0,200);}
};
function watchOpen(context){
 const trace={requests:[],pageerrors:[],failed:[],console:[]},records=new WeakMap();openTraces.set(context,trace);
 const keep=(list,value)=>{list.push(value);if(list.length>100)list.shift();};
 context.on('request',request=>{const record={url:diagnosticUrl(request.url()),method:request.method(),type:request.resourceType()};
  records.set(request,record);keep(trace.requests,record);});
 context.on('response',response=>{const record=records.get(response.request());if(record)record.status=response.status();});
 context.on('requestfailed',request=>keep(trace.failed,{url:diagnosticUrl(request.url()),error:String(request.failure()?.errorText||'').slice(0,300)}));
 context.on('page',page=>{
  page.on('pageerror',error=>keep(trace.pageerrors,String(error.message).slice(0,700)));
  page.on('console',message=>{if(message.type()==='error')keep(trace.console,String(message.text()).slice(0,500));});
 });
}
async function boundedDiagnostic(read){
 let timer;
 try{return await Promise.race([Promise.resolve().then(read).catch(error=>({error:String(error.message).slice(0,300)})),
  new Promise(resolve=>{timer=setTimeout(()=>resolve({error:'diagnostic timed out'}),1500);})]);}
 finally{clearTimeout(timer);}
}
async function openFailure(page,error){
 const trace=openTraces.get(page.context())||{};
 const [surface,pages]=await Promise.all([
  boundedDiagnostic(()=>page.evaluate(()=>{
   const snap=doc=>{
    const main=doc.querySelector('[data-fin-terminal]'),style=main&&doc.defaultView?.getComputedStyle(main);
    return {url:doc.URL,title:doc.title,readyState:doc.readyState,visibility:doc.visibilityState,
     main:main?{hidden:main.hidden,connected:main.isConnected,display:style?.display,visibility:style?.visibility}:null,
     children:[...(doc.body?.children||[])].slice(0,12).map(node=>({tag:node.tagName,id:node.id,hidden:node.hidden,children:node.childElementCount})),
     text:doc.body?.textContent?.slice(0,500)||'',
     styles:[...doc.querySelectorAll('link[rel=stylesheet]')].map(link=>({href:link.href,loaded:!!link.sheet})),
     sheets:[...doc.styleSheets].map(sheet=>sheet.href)};
   };
   const pip=window.documentPictureInPicture?.window,button=document.querySelector('[data-fin-terminal-switch]');
   return {opener:{url:location.href,error:document.querySelector('[data-fin-terminal-error]')?.textContent?.slice(0,700),
    state:button?.dataset.state,busy:button?.getAttribute('aria-busy'),checked:button?.getAttribute('aria-checked')},
    pip:pip?{closed:pip.closed,location:pip.location.href,origin:pip.location.origin,document:snap(pip.document)}:null};
  })),
  Promise.all(page.context().pages().slice(0,6).map(current=>boundedDiagnostic(async()=>({url:diagnosticUrl(current.url()),title:await current.title(),closed:current.isClosed()}))))
 ]);
 const detail={surface,pages,pageerrors:(trace.pageerrors||[]).slice(-8),consoleErrors:(trace.console||[]).slice(-8),
  failedRequests:(trace.failed||[]).slice(-12),requests:(trace.requests||[]).slice(-55)};
 const diagnostics='FIN_OPEN_DIAGNOSTICS '+JSON.stringify(detail).slice(0,14000);
 console.error(diagnostics);
 const failure=new Error(String(error?.message||error)+'\n'+diagnostics);
 failure.name=error?.name||'Error';throw failure;
}

// Preserve Playwright 1.65.1's complete disabled-feature list while disabling
// Chromium's cloud Autofill requests for the isolated browser fixture.
const playwrightDisabledFeatures=[
 'AvoidUnnecessaryBeforeUnloadCheckSync','DestroyProfileOnBrowserClose',
 'HttpsUpgrades','HttpsFirstBalancedModeAutoEnable','LensOverlay','MediaRouter',
 'PaintHolding','ThirdPartyStoragePartitioning','AvoidCorsURLLoaderRestartOnRedirect',
 'TcpPortRandomizationWin','OptimizationHints','NetworkTimeServiceQuerying','AimEnabled',
 'PreconnectToSearch','msForceBrowserSignIn','msEdgeUpdateLaunchServicesPreferredVersion'
].join(',');
const launchChromium=()=>chromium.launch({channel:'chromium',headless:true,
 ignoreDefaultArgs:['--disable-features='+playwrightDisabledFeatures],
 args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
  '--disable-features='+playwrightDisabledFeatures+',AutofillServerCommunication']});
const launchBrowser=()=>process.env.AVIS_TEST_BROWSER==='webkit' ? webkit.launch() : launchChromium();

async function rejectingProxy(origin,blocked) {
 const sockets=new Set(),expected=new Map(),checked=new WeakSet();
 const record=req=>{
  const entry={method:req.method,target:req.method==='CONNECT'?String(req.url).slice(0,200):diagnosticUrl(req.url),status:403};
  const probe=expected.get(req.method+' '+req.url);
  if(probe){probe.push(entry);return;}
  if(blocked.length<100)blocked.push(entry);
  if(blocked.length<=20)console.error('FIN_PROXY_DENIED '+JSON.stringify(entry));
 };
 const server=http.createServer((req,res)=>{record(req);res.writeHead(403,{'content-type':'text/plain','content-length':'0',connection:'close'});res.end();});
 const refuse=(req,socket)=>{record(req);socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');};
 server.on('connect',refuse);server.on('upgrade',refuse);
 server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));});
 server.on('clientError',(_error,socket)=>socket.destroy());
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
 const address='http://127.0.0.1:'+server.address().port;
 return {
  // Subtract Chromium's implicit bypasses before adding the exact fixture origin.
  settings:{server:address,bypass:'<-loopback>,'+origin},
  async verify(context){
   if(checked.has(context.browser()))return;
   const httpProbe=address+'/__fin_proxy_probe__',authority='fin-proxy.invalid:443',httpRecords=[],connectRecords=[];
   expected.set('GET '+httpProbe,httpRecords);expected.set('GET '+address+'/favicon.ico',[]);expected.set('CONNECT '+authority,connectRecords);
   const page=await context.newPage(),navigation={waitUntil:'domcontentloaded',timeout:5000};
   try{
    const direct=await page.goto(origin+'/fin-terminal.css',navigation);
    assert.equal(direct.status(),200,'the exact fixture origin bypasses the rejecting proxy');
    let denied,refused=false;
    try{denied=await page.goto(httpProbe,navigation);}
    catch(error){assert.equal(error?.message?.split('\n')[0],'page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE at '+httpProbe,'only Chromium\'s explicit HTTP refusal is accepted');refused=true;}
    if(!refused)assert.equal(denied?.status(),403,'a different loopback port is refused');
    assert.ok(httpRecords.length>0,'the different-port request reached the proxy in absolute form');
    assert.ok(httpRecords.every(record=>record.status===403),'the proxy recorded explicit HTTP 403 denials');
    await assert.rejects(()=>page.goto('https://fin-proxy.invalid/__fin_proxy_probe__',navigation));
    assert.ok(connectRecords.length>0,'HTTPS is refused by the proxy CONNECT handler');
    console.log('FIN_PROXY_ISOLATION '+JSON.stringify({origin,directStatus:200,httpDenied:httpRecords,connectDenied:connectRecords}));
    checked.add(context.browser());
   }finally{try{await page.close();}finally{expected.clear();}}
  },
  close:()=>new Promise(resolve=>{server.close(resolve);for(const socket of sockets)socket.destroy();})
 };
}

// Requested by the bank owner: "That must be a further SWITCH to be opened in the payments in sovereign admin", the
// FinTerminal ISO 20022 in its own window, "Dark blue and orange is OK".
// signedIn: the bank's own sign-in; required: its AVIS sign-in is missing, which the bank's gate sends to /access/start (gate);
// endsSignIn: signing out ends the AVIS sign-in too, as the bank does (server.mjs /api/logout).
let server,browser,pipBrowser,proxy,base,signedIn=true,required=false,gate=true,endsSignIn=false;
const blockedRequests=[];
const session={admin:true,finTerminal:true,canSwitchWorkspace:false,username:'Fixture operator',csrf:'fixture-csrf'};
async function newContext(options={},external=false){
 // Keep WebKit coverage of direct-page layout/session behavior; the external
 // browser-window cases always exercise the actual full Chromium PiP API.
 const engine=external&&browser.browserType().name()!=='chromium'?(pipBrowser??=await launchChromium()):browser;
 const context=await engine.newContext({...options,serviceWorkers:'block',proxy:proxy.settings});
 try{await proxy.verify(context);}catch(error){await context.close();throw error;}
 watchOpen(context);
 context.setDefaultTimeout(15000);
 return context;
}
// A single blank PDF page for the two bank preview actions.
function samplePdf() {
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>'];
 let body='%PDF-1.4\n';const offsets=[0];
 for(const [index,object] of objects.entries()){offsets.push(body.length);body+=(index+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=body.length;body+='xref\n0 4\n0000000000 65535 f \n';
 for(const offset of offsets.slice(1))body+=String(offset).padStart(10,'0')+' 00000 n \n';
 return Buffer.from(body+'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
}
before(async()=>{
 const appHtml=await readFile(new URL('../index.html',import.meta.url),'utf8');
 server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://fixture.invalid').pathname;
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://assets.coingecko.com https://coin-images.coingecko.com https://avis.land/exchange/converter/art/; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(path==='/'&&required&&gate){res.writeHead(303,{location:'/access/start'});return res.end();}
  if(path==='/access/start'){res.setHeader('content-type','text/html');return res.end('<!doctype html><title>Sign in</title><p>AVIS sign-in</p>');}
  if(path==='/admin'||path==='/'){res.setHeader('content-type','text/html');return res.end(appHtml);}
  if(path==='/fin-terminal'){
   if(!signedIn||required){res.writeHead(signedIn?403:401,{'content-type':'application/json'});return res.end(JSON.stringify({code:signedIn?'BANK_WORKSTATION_REQUIRED':'UNAUTHORIZED'}));}
   if(req.url==='/fin-terminal?window=1')res.setHeader('content-security-policy',res.getHeader('content-security-policy').replace("frame-ancestors 'none'","frame-ancestors 'self'"));
   res.setHeader('content-type','text/html');return res.end(await readFile(new URL('../public/fin-terminal.html',import.meta.url)));
  }
  res.setHeader('content-type','application/json');
  if(path==='/api/fin-terminal/slip')return res.end(JSON.stringify({name:'Advice.pdf',pdf:samplePdf().toString('base64')}));
  if(path==='/api/fin-terminal/peers')return res.end(JSON.stringify({peers:[{profileId:'fixture-peer',protocol:'SWIFT_ISO20022',name:'Fixture peer'}]}));
  if(path==='/api/fin-terminal/peers/fixture-peer/protocol'){res.setHeader('content-type','application/pdf');return res.end(samplePdf());}
  if(['/pdf.min.mjs','/pdf.worker.min.mjs'].includes(path)){res.setHeader('content-type','text/javascript');return res.end(await readFile(new URL('../node_modules/pdfjs-dist/build'+path,import.meta.url)));}
  if(['/three.module.js','/three.core.js'].includes(path)){res.setHeader('content-type','text/javascript');return res.end(await readFile(new URL('../node_modules/three/build'+path,import.meta.url)));}
  if(path==='/api/logout'){signedIn=false;if(endsSignIn)required=true;return res.end('{}');}
  if(required&&path.startsWith('/api/')){res.statusCode=403;return res.end(JSON.stringify({code:'BANK_WORKSTATION_REQUIRED',message:'Use the bank desk on an approved workstation.'}));}
  if(path==='/api/session'){if(!signedIn){res.statusCode=401;return res.end(JSON.stringify({code:'UNAUTHORIZED'}));}return res.end(JSON.stringify(session));}
  if(path==='/api/login'){signedIn=true;return res.end(JSON.stringify(session));}
  if(path.startsWith('/api/views/'))return res.end(JSON.stringify({rows:[]}));
  if(path==='/api/fin-terminal/accounts')return res.end(JSON.stringify({accounts:{bookingAccounts:[],nostroAccounts:[],tokenWallets:[]}}));
  if(path==='/api/fin-terminal/access')return res.end(JSON.stringify({you:{name:session.username,owner:true},pins:[],fourEyes:{on:false}}));
  if(path.startsWith('/api/fin-terminal/'))return res.end('{}');
  res.removeHeader('content-type');
  if(/^\/[a-z][a-z0-9-]*\.(mjs|css)$/.test(path)){
   try{res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');return res.end(await readFile(new URL('../public'+path,import.meta.url)));}catch{res.writeHead(404);return res.end();}
  }
  res.writeHead(404);res.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
 proxy=await rejectingProxy(base,blockedRequests);
 browser=await launchBrowser();
 await mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
});
after(async()=>{
 try{await Promise.all([browser?.close(),pipBrowser?.close()]);}
 finally{try{await proxy?.close();}finally{await new Promise(resolve=>server?.close(resolve));}}
 assert.deepEqual(blockedRequests,[],'browser requests stay on the loopback fixture');
});

for (const width of [320, 390, 1024, 1440]) test('FinTerminal header clears the Mac window controls at '+width+'px', async () => {
 const context=await newContext({viewport:{width,height:900}}),page=await context.newPage();
 try {
  await page.goto(base+'/fin-terminal');
  const bar=page.locator('.fin-terminal-bar');
  await bar.waitFor();
  const geometry=await bar.evaluate(header=>{
   const title=header.querySelector('h1'), range=document.createRange();
   range.selectNodeContents(title);
   const text=range.getBoundingClientRect();
   return {titleLeft:text.left,titleRight:text.right,width:innerWidth,
    toggleRight:header.querySelector('[data-fin-stp]').getBoundingClientRect().right,
    tabsRight:header.querySelector('[role=tablist]').getBoundingClientRect().right};
  });
  assert.ok(geometry.titleLeft >= (width===320 ? 96 : 113), 'clear space for the three top-left window controls');
  for(const end of [geometry.titleRight,geometry.toggleRight,geometry.tabsRight])assert.ok(end<=geometry.width+1);
 } finally { await context.close(); }
});

async function openTerminal(page,button) {
 try{
 assert.equal(await page.evaluate(()=>typeof window.documentPictureInPicture?.requestWindow),'function');
 await page.bringToFront();
 const [terminal]=await Promise.all([page.context().waitForEvent('page'),button.click()]);
 await terminal.locator('[data-fin-terminal]').waitFor();
 await page.waitForFunction(()=>document.querySelector('[data-fin-terminal-switch]')?.getAttribute('aria-busy')==='false');
 assert.equal(await page.evaluate(()=>{
  const child=documentPictureInPicture.window,main=child?.document.querySelector('[data-fin-terminal]');
  return !!child&&child!==window&&main?.ownerDocument===child.document&&main.isConnected;
 }),true);
 assert.equal(await page.locator('iframe,[data-fin-panel],[data-fin-terminal]').count(),0);
 assert.equal(await terminal.locator('iframe').count(),0);
 return terminal;
 }catch(error){return openFailure(page,error);}
}

async function closeTerminal(page,terminal){
 await Promise.all([terminal.waitForEvent('close'),page.evaluate(()=>documentPictureInPicture.window.close())]);
 await page.waitForFunction(()=>!documentPictureInPicture.window&&document.querySelector('[data-fin-terminal-switch]')?.dataset.state==='CLOSED');
}

for(const width of [390,1440])test('the Payments switch opens the FinTerminal in its own window, dark blue with orange, at '+width+'px',async()=>{
 signedIn=true;required=false;gate=true;const context=await newContext({viewport:{width,height:1000}},true),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));context.on('page',tab=>tab.on('pageerror',error=>errors.push(error.message)));
 try{
  await page.goto(base+'/admin#payments');
  const controls=page.locator('[data-fin-terminal-controls]'),button=controls.locator('[data-fin-terminal-switch]');await controls.waitFor();
  assert.equal(await page.locator('[data-ip-admin-controls] [role=switch]').count(),1);
  assert.equal(await button.getAttribute('data-state'),'CLOSED');
  const box=await button.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1,'switch inside the viewport');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
  await page.screenshot({path:'test-results/fin-terminal-switch-'+width+'.png'});
  // On: the terminal in a window of its own, signed in with the bank.
  const terminal=await openTerminal(page,button);
  assert.equal(await button.getAttribute('data-state'),'ACTIVE');assert.equal(context.pages().length,2);assert.equal(new URL(page.url()).hash,'#payments');
  const look=await terminal.evaluate(()=>{
   const body=getComputedStyle(document.body),chosen=getComputedStyle(document.querySelector('[role=tab][aria-selected=true]'));
   return {ground:body.backgroundColor,chosen:chosen.color,border:chosen.borderTopColor,screens:[...document.querySelectorAll('[role=tabpanel]')].map(screen=>screen.hidden),sideways:document.documentElement.scrollWidth>innerWidth};
  });
  if(look.sideways)console.log('Overflow',await terminal.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,
   elements:[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+1).slice(0,24).map(el=>[el.tagName,el.className,el.id,Math.round(el.getBoundingClientRect().right)])})));
  assert.deepEqual(look,{ground:'rgb(10, 18, 32)',chosen:'rgb(245, 159, 11)',border:'rgb(245, 159, 11)',screens:[false,true],sideways:false});
  await terminal.screenshot({path:'test-results/fin-terminal-window-'+width+'.png'});
  await terminal.getByRole('tab',{name:'2 · Interbank Direct IP-to-IP Composer'}).click();
  assert.deepEqual(await terminal.evaluate(()=>[...document.querySelectorAll('[role=tabpanel]')].map(screen=>screen.hidden)),[true,false]);
  await page.evaluate(()=>{window.originalTerminal=documentPictureInPicture.window.document.querySelector('[data-fin-terminal]');});
  await closeTerminal(page,terminal);
  assert.equal(await page.evaluate(()=>!originalTerminal.isConnected&&originalTerminal.parentNode?.nodeType===Node.DOCUMENT_FRAGMENT_NODE),true);
  assert.equal(await button.getAttribute('data-state'),'CLOSED');
  const reopened=await openTerminal(page,button);
  assert.equal(await page.evaluate(()=>originalTerminal===documentPictureInPicture.window.document.querySelector('[data-fin-terminal]')),true);
  assert.deepEqual(await reopened.evaluate(()=>[...document.querySelectorAll('[role=tabpanel]')].map(screen=>screen.hidden)),[true,false]);
  await closeTerminal(page,reopened);assert.equal(context.pages().length,1);
  assert.deepEqual(errors,[]);
 }finally{await context.close();}
});

test('slip and protocol render and print inside the external FIN window, and close with their terminal',async()=>{
 signedIn=true;required=false;gate=true;
 const context=await newContext({},true),page=await context.newPage();
 try {
  await page.goto(base+'/admin#payments');
  const terminal=await openTerminal(page,page.locator('[data-fin-terminal-switch]'));
  await terminal.locator('[data-fin-slip]').click();
  async function documentFrame(name){
   const iframe=terminal.locator('iframe[title="'+name+'"]');
   await iframe.waitFor();
   const frame=await (await iframe.elementHandle()).contentFrame();
   await frame.locator('.fin-document img').waitFor();
   assert.equal(frame.parentFrame(),terminal.mainFrame());
   assert.equal(await page.locator('iframe,[data-fin-panel],[data-fin-terminal]').count(),0);
   return frame;
  }
  const slip=await documentFrame('Advice');
  const pdf=terminal.locator('[data-fin-pdf]');
  assert.deepEqual(await pdf.evaluate(el=>{const style=getComputedStyle(el);return [style.borderWidth,style.borderRadius,style.boxShadow,style.padding];}),['0px','0px','none','0px']);
  await slip.evaluate(()=>{window.print=()=>{document.body.dataset.printed='yes';};});
  await slip.getByRole('button',{name:'Print'}).click();await slip.waitForFunction(()=>document.body.dataset.printed==='yes');
  await terminal.getByRole('button',{name:'Close Advice'}).click();
  await terminal.locator('[data-fin-peer-server]').selectOption('fixture-peer');
  await terminal.locator('[data-fin-peer-protocol]').click();
  await documentFrame('Interbank session protocol');
  assert.equal(context.pages().length,2);
  await page.bringToFront();
  await Promise.all([terminal.waitForEvent('close'),page.locator('[data-fin-terminal-switch]').click()]);
  await page.waitForFunction(()=>!documentPictureInPicture.window&&document.querySelector('[data-fin-terminal-switch]')?.dataset.state==='CLOSED');
  assert.equal(context.pages().length,1);
  assert.equal(await page.locator('[data-fin-panel],iframe').count(),0);
 }finally{await context.close();}
});

test('switching screens keeps the live draft and signing out dismisses the terminal',async()=>{
 signedIn=true;required=false;gate=true;const context=await newContext({viewport:{width:1440,height:1000}},true),page=await context.newPage();
 try{
  await page.goto(base+'/admin#payments');
  let terminal=await openTerminal(page,page.locator('[data-fin-terminal-switch]'));
  await terminal.locator('[data-fin-peer-text]').fill('Unsubmitted draft');
  await closeTerminal(page,terminal);
  terminal=await openTerminal(page,page.locator('[data-fin-terminal-switch]'));
  const field=terminal.locator('[data-fin-peer-text]');assert.equal(await field.inputValue(),'Unsubmitted draft');
  await terminal.getByRole('tab',{name:/Interbank Direct/}).click();await terminal.getByRole('tab',{name:/FIN – ISO/}).click();
  assert.equal(await field.inputValue(),'Unsubmitted draft');
  await page.bringToFront();
  await Promise.all([terminal.waitForEvent('close'),page.locator('#signout').click()]);
  await page.locator('#signin').waitFor();assert.equal(await page.locator('[data-fin-panel],iframe').count(),0);
  assert.equal(context.pages().length,1);
 }finally{await context.close();}
});

// The bank owner: "The bank must have login and log off operative" and "The sign in and out must be manually".
test('the terminal\'s own Sign out at its foot ends the bank sign-in: its window closes and the bank page shows its sign-in',async()=>{
 signedIn=true;required=false;gate=true;const context=await newContext({viewport:{width:1440,height:1000}},true),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));context.on('page',tab=>tab.on('pageerror',error=>errors.push(error.message)));
 try{
  await page.goto(base+'/admin#payments');const button=page.locator('[data-fin-terminal-switch]');await button.waitFor();
  const terminal=await openTerminal(page,button);await terminal.locator('[data-fin-terminal]').waitFor();
  const out=terminal.locator('[data-fin-sign-out]');await out.scrollIntoViewIfNeeded();assert.equal(await out.textContent(),'Sign out');
  const place=await terminal.evaluate(()=>{
   const main=document.querySelector('[data-fin-terminal]').getBoundingClientRect(),button=document.querySelector('[data-fin-sign-out]').getBoundingClientRect();
   return {fromFoot:main.bottom-button.bottom,fromTop:button.top-main.top,inside:button.left>=0&&button.right<=innerWidth};
  });
  assert.ok(place.inside,'inside the window');assert.ok(place.fromFoot<60&&place.fromTop>200,'at the foot, never in an upper corner');
  await Promise.all([terminal.waitForEvent('close'),out.click()]);
  assert.equal(await page.locator('[data-fin-panel],iframe').count(),0);
  assert.equal(signedIn,false);await page.locator('#signin').waitFor({state:'visible'});
  assert.equal(await button.getAttribute('data-state'),'CLOSED');assert.deepEqual(errors,[]);
 }finally{await context.close();}
});

// Reported directly, with a picture of the dark terminal: "After I created the PIN the page took off and I could not restart".
test('a terminal in a tab of its own whose sign-in ended returns to Payments after sign-in and opens FIN only on a fresh click',async()=>{
 signedIn=true;required=false;gate=true;const context=await newContext({viewport:{width:1440,height:1000}},true),tab=await context.newPage(),errors=[];
 tab.on('pageerror',error=>errors.push(error.message));
 try{
  await tab.goto(base+'/fin-terminal');await tab.locator('[data-fin-terminal]').waitFor();
  signedIn=false;await tab.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await tab.waitForURL(base+'/');await tab.locator('#signin').waitFor({state:'visible'});
  await tab.locator('#login-form [name=username]').fill('operator');await tab.locator('#login-form [name=password]').fill('fixture-password');
  await Promise.all([tab.waitForURL(base+'/#payments'),tab.locator('#login-form button[type=submit]').click()]);
  const button=tab.locator('[data-fin-terminal-switch]');await button.waitFor();
  assert.equal(await tab.locator('[data-fin-terminal],iframe,[data-fin-panel]').count(),0);
  assert.equal(await tab.evaluate(()=>documentPictureInPicture.window),null);
  assert.equal(await tab.evaluate(()=>sessionStorage.length),0);
  const terminal=await openTerminal(tab,button);await terminal.locator('[data-fin-terminal]').waitFor();
  assert.equal(new URL(tab.url()).hash,'#payments');assert.deepEqual(errors,[]);
 }finally{await context.close();}
});

// Codex review finding (P2): a browser holds one sign-in under way at a time (its pending cookie), so only the page in front
// may start it. Which page is in front is the browser's document.hasFocus(), set here by the test.
test('after a sign-out only the bank page in front goes to the sign-in; one behind goes when it comes forward',async()=>{
 signedIn=true;required=false;gate=true;endsSignIn=true;const context=await newContext({viewport:{width:1440,height:1000}}),errors=[];
 await context.addInitScript(()=>{Document.prototype.hasFocus=function(){return window.avisFront!==false;};});
 // behind: a tab behind, which comes forward; view: an app's web view that never reports the focus, touched instead.
 const front=await context.newPage(),behind=await context.newPage(),view=await context.newPage();
 for(const page of [front,behind,view])page.on('pageerror',error=>errors.push(error.message));
 try{
  for(const page of [behind,view,front]){await page.goto(base+'/admin#accounts');await page.locator('#signout').waitFor({state:'visible'});}
  const went=[];
  for(const page of [behind,view]){await page.evaluate(()=>{window.avisFront=false;});page.on('framenavigated',frame=>{if(frame===page.mainFrame())went.push(frame.url());});}
  await Promise.all([front.waitForURL(base+'/access/start'),front.locator('#signout').click()]);
  for(const page of [behind,view])await page.locator('#signin').waitFor({state:'visible'});
  await behind.waitForTimeout(500);assert.deepEqual(went,[],'no page behind starts a second sign-in');
  await Promise.all([behind.waitForURL(base+'/access/start'),behind.evaluate(()=>{window.avisFront=true;window.dispatchEvent(new Event('focus'));})]);
  await Promise.all([view.waitForURL(base+'/access/start'),view.mouse.click(40,300)]);
  assert.deepEqual(errors,[]);
 }finally{endsSignIn=false;required=false;await context.close();}
});

test('a bank page whose AVIS sign-in ended goes straight to it instead of standing on an error, and never in a circle',async()=>{
 signedIn=true;required=false;gate=true;const context=await newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 try{
  await page.goto(base+'/#accounts');await page.locator('#signout').waitFor({state:'visible'});
  required=true;await Promise.all([page.waitForURL(base+'/access/start'),page.evaluate(()=>{location.hash='#payments';})]);
  // Without the bank's gate it goes there once; then its sign-in form shows and it stays.
  gate=false;const went=[];page.on('framenavigated',frame=>{if(frame===page.mainFrame())went.push(frame.url());});
  await page.goto(base+'/');await page.locator('#signin').waitFor({state:'visible'});await page.waitForTimeout(500);
  assert.equal(went.length,1);assert.equal(new URL(page.url()).pathname,'/');assert.deepEqual(errors,[]);
 }finally{required=false;gate=true;await context.close();}
});
