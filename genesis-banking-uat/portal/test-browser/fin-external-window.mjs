import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {textPdf} from '../src/text-pdf.mjs';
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

// Run only in the AVIS test job with the package-lock's Playwright 1.65.1 and
// its full Chromium: node node_modules/playwright/cli.js install chromium --no-shell.
// Payment responses are local fixtures; the browser API, DOM adoption, FIN
// controllers, editor listeners, BroadcastChannel and PDF renderer are real.
// Preserve the complete Playwright 1.65.1 default list when adding Chromium's
// hermetic-test Autofill switch; a second --disable-features replaces the first.
const playwrightDisabledFeatures=[
  'AvoidUnnecessaryBeforeUnloadCheckSync','DestroyProfileOnBrowserClose',
  'HttpsUpgrades','HttpsFirstBalancedModeAutoEnable','LensOverlay','MediaRouter',
  'PaintHolding','ThirdPartyStoragePartitioning','AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin','OptimizationHints','NetworkTimeServiceQuerying','AimEnabled',
  'PreconnectToSearch','msForceBrowserSignIn','msEdgeUpdateLaunchServicesPreferredVersion'
].join(',');
const chromiumLaunch={channel:'chromium',headless:true,
  ignoreDefaultArgs:['--disable-features='+playwrightDisabledFeatures],
  args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-features='+playwrightDisabledFeatures+',AutofillServerCommunication']};
const firstSession={admin:true,finTerminal:true,username:'browser-admin-a',customerUserId:null,csrf:'browser-session-a'};
const accounts={bookingAccounts:[{accountId:'eur-account',currency:'EUR',label:'EUR account',institution:'Fixture bank',iban:'DE000000',bic:'EXMPDEFFXXX'}],
  nostroAccounts:[{accountId:'eur-nostro',currency:'EUR',institution:'Fixture NOSTRO',account:'EUR-NOSTRO',active:true}],tokenWallets:[]};
const peers=[{profileId:'peer-a',protocol:'IP_TO_IP',name:'Fixture peer',currency:'EUR',peerBic:'EXMPDEFFXXX',ourBic:'SMPLFRPPXXX',addresses:[]}];
const pdf=textPdf(['FIN browser integration fixture','Synthetic document; no account or payment data.'],{title:'FIN browser integration'});
const entry=`import {createFinTerminalSwitch,finTerminalControls} from '/fin-terminal-switch.mjs';
  const root=document.querySelector('#payments');root.innerHTML=finTerminalControls();
  const control=createFinTerminalSwitch({root:document,windowApi:window,canOpen:()=>true});control.bind(root);
  window.addEventListener('pagehide',()=>control.close(),{once:true});`;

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
    // Chromium applies these in order: remove implicit loopback bypasses, then
    // permit only this fixture's exact HTTP scheme, IP address and port.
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

async function fixture(run) {
  let browser,context,base,proxy;
  const state={session:{...firstSession}},requests=[],blocked=[],errors=[];
  const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url));
  const server=http.createServer((req,res)=>{void respond(req,res).catch(error=>{
    errors.push('fixture: '+error.message);if(!res.headersSent)res.writeHead(500);res.end();
  });});
  async function respond(req,res) {
    const url=new URL(req.url,'http://127.0.0.1'),path=url.pathname;
    let raw='';for await(const chunk of req)raw+=chunk;
    requests.push({path,search:url.search,method:req.method,csrf:req.headers['x-csrf-token'],body:raw?JSON.parse(raw):null});
    res.setHeader('cache-control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://assets.coingecko.com https://coin-images.coingecko.com https://avis.land/exchange/converter/art/; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
    if(path==='/'){
      res.setHeader('content-type','text/html');
      return res.end('<!doctype html><meta charset="utf-8"><title>FIN browser fixture</title><link rel="stylesheet" href="/styles.css"><main id="payments"></main><script type="module" src="/fixture-entry.mjs"></script>');
    }
    if(path==='/fixture-entry.mjs'){res.setHeader('content-type','text/javascript');return res.end(entry);}
    if(path==='/api/session')return state.session?json(state.session):json({code:'UNAUTHORIZED'},401);
    if(path==='/fin-terminal'){
      if(state.session?.admin!==true||state.session.finTerminal!==true)return json({code:'FIN_TERMINAL_ACCESS'},403);
      if(url.search==='?window=1')res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy').replace("frame-ancestors 'none'","frame-ancestors 'self'"));
      res.setHeader('content-type','text/html');return res.end(html);
    }
    if(path==='/api/logout'){
      if(!state.session)return json({code:'UNAUTHORIZED'},401);
      if(req.method!=='POST'||req.headers['x-csrf-token']!==state.session.csrf)return json({code:'CSRF'},403);
      state.session=null;return json({});
    }
    if(path.startsWith('/api/fin-terminal/')){
      if(!state.session)return json({code:'UNAUTHORIZED'},401);
      if(state.session.admin!==true||state.session.finTerminal!==true)return json({code:'FIN_TERMINAL_ACCESS'},403);
      if(req.method==='POST'&&req.headers['x-csrf-token']!==state.session.csrf)return json({code:'CSRF'},403);
      if(path==='/api/fin-terminal/accounts')return json({accounts});
      if(path==='/api/fin-terminal/peers')return json({peers});
      if(path==='/api/fin-terminal/access')return json({you:{name:state.session.username,owner:true},pins:[],fourEyes:{on:false}});
      if(path==='/api/fin-terminal/listener')return json({open:false,port:8443});
      if(path==='/api/fin-terminal/drafts')return json({rows:[]});
      if(path==='/api/fin-terminal/slip')return json({name:'FIN-browser-fixture.pdf',pdf:pdf.toString('base64')});
      return json({});
    }
    if(path==='/favicon.ico'){res.writeHead(204);return res.end();}
    let file;
    if(['/pdf.min.mjs','/pdf.worker.min.mjs'].includes(path))file=new URL('../node_modules/pdfjs-dist/build'+path,import.meta.url);
    else if(['/three.module.js','/three.core.js'].includes(path))file=new URL('../node_modules/three/build'+path,import.meta.url);
    else if(/^\/[a-z][a-z0-9-]*\.(mjs|css)$/.test(path))file=new URL('../public'+path,import.meta.url);
    if(file){res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');return res.end(await readFile(file));}
    res.writeHead(404);res.end();
  }
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
    proxy=await rejectingProxy(base,blocked);
    browser=await chromium.launch(chromiumLaunch);
    context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block',proxy:proxy.settings});
    await proxy.verify(context);
    watchOpen(context);
    context.setDefaultTimeout(15000);
    // The rejecting proxy enforces isolation without CDP Fetch interception
    // of Document PiP resource requests.
    context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
    const page=await context.newPage();await page.goto(base+'/#payments');
    await page.locator('[data-fin-terminal-switch]').waitFor();
    assert.equal(await page.evaluate(()=>typeof window.documentPictureInPicture?.requestWindow),'function',
      'The pinned full Chromium must provide Document Picture-in-Picture; this acceptance test must not skip it.');
    await run({page,context,state,requests,base});
    assert.deepEqual(blocked,[],'browser requests stay on the loopback fixture');
    assert.deepEqual(errors,[],'actual FIN modules have no uncaught browser errors');
  } finally {
    try {await browser?.close();}
    finally {try {await proxy?.close();} finally {await new Promise(resolve=>server.close(resolve));}}
  }
}

async function open(page) {
 try {
  await page.bringToFront();
  const [child]=await Promise.all([page.context().waitForEvent('page'),page.locator('[data-fin-terminal-switch]').click()]);
  await child.locator('[data-fin-terminal]').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('[data-fin-terminal-switch]').getAttribute('aria-busy')==='false');
  assert.equal(await page.evaluate(()=>{
    const child=documentPictureInPicture.window,terminal=child?.document.querySelector('[data-fin-terminal]');
    return !!child&&child!==window&&terminal?.ownerDocument===child.document&&terminal.isConnected;
  }),true,'the real PiP document owns the terminal');
  assert.equal(await page.locator('iframe,[data-fin-terminal],[data-fin-panel]').count(),0,'Payments contains no nested terminal');
  assert.equal(await child.locator('iframe').count(),0,'the main FIN runtime uses no iframe');
  assert.equal(new URL(page.url()).hash,'#payments');
  return child;
 }catch(error){return openFailure(page,error);}
}

async function closed(page) {
  await page.waitForFunction(()=>!documentPictureInPicture.window&&
    document.querySelector('[data-fin-terminal-switch]').getAttribute('aria-checked')==='false');
}

async function announce(page) {
  const checked=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/session');
  await page.evaluate(()=>{const channel=new BroadcastChannel('avis-fin-terminal-session');channel.postMessage({type:'session-changed'});channel.close();});
  await checked;await closed(page);
}

test('real Chromium PiP retains the original FIN editors and clears them only when the session changes or signs out',{timeout:90000},async t=>{
  await fixture(async({page,state,requests})=>{
    let child=await open(page);
    t.diagnostic('PiP location '+JSON.stringify(await child.evaluate(()=>({href:location.href,locationOrigin:location.origin,effectiveOrigin:self.origin}))));
    await page.evaluate(()=>{window.originalFin=documentPictureInPicture.window.document.querySelector('[data-fin-terminal]');});
    const amount='[data-fin-field="amount"]';
    await child.locator(amount).fill('125,50');
    await child.locator(amount).press('Tab');
    await child.waitForFunction(()=>document.querySelector('[data-fin-xml]').value.includes('>125.50</'));
    await page.evaluate(()=>documentPictureInPicture.window.close());await closed(page);
    assert.equal(await page.evaluate(()=>!originalFin.isConnected&&originalFin.parentNode?.nodeType===Node.DOCUMENT_FRAGMENT_NODE),true);
    child=await open(page);
    assert.equal(await page.evaluate(()=>originalFin===documentPictureInPicture.window.document.querySelector('[data-fin-terminal]')),true);
    assert.equal(await child.locator(amount).inputValue(),'125,50');
    await child.locator(amount).fill('149,00');await child.locator(amount).press('Tab');
    await child.waitForFunction(()=>document.querySelector('[data-fin-xml]').value.includes('>149.00</'));

    await announce(page);child=await open(page);
    assert.equal(await page.evaluate(()=>originalFin===documentPictureInPicture.window.document.querySelector('[data-fin-terminal]')),true,
      'another tab restoring the same session preserves the original draft');
    assert.equal(await child.locator(amount).inputValue(),'149,00');
    assert.equal(requests.filter(item=>item.path==='/fin-terminal'&&!item.search).length,1,'same-session reopening does not clone or reload FIN');

    state.session={...firstSession,username:'browser-admin-b',csrf:'browser-session-b'};
    await announce(page);await page.waitForFunction(()=>originalFin.parentNode===null);
    child=await open(page);
    assert.equal(await page.evaluate(()=>originalFin!==documentPictureInPicture.window.document.querySelector('[data-fin-terminal]')),true);
    assert.notEqual(await child.locator(amount).inputValue(),'149,00','a new session never inherits the preceding administrator draft');
    assert.equal(requests.filter(item=>item.path==='/fin-terminal'&&!item.search).length,2);
    await child.locator('[data-fin-sign-out]').click();await closed(page);
    assert.equal(state.session,null);
    const signouts=requests.filter(item=>item.path==='/api/logout');
    assert.equal(signouts.length,1);assert.equal(signouts[0].csrf,'browser-session-b');
    assert.equal(await page.locator('iframe,[data-fin-terminal]').count(),0);
  });
});

test('the existing PDF iframe starts and renders inside the real external FIN document',{timeout:60000},async t=>{
  await fixture(async({page,requests})=>{
    const child=await open(page);
    t.diagnostic('PDF parent '+JSON.stringify(await child.evaluate(()=>({href:location.href,locationOrigin:location.origin,effectiveOrigin:self.origin}))));
    await child.locator('[data-fin-slip]').click();
    const frameElement=child.locator('iframe[data-fin-panel-frame]');await frameElement.waitFor();
    const frame=await (await frameElement.elementHandle()).contentFrame();assert.ok(frame);
    await frame.locator('.fin-document img').waitFor({state:'visible'});
    assert.equal(await frame.locator('.fin-document-print').textContent(),'Print');
    assert.equal(await frame.locator('.fin-document img').first().evaluate(image=>image.complete&&image.naturalWidth>0),true);
    assert.equal(await frame.evaluate(()=>window.frameElement.ownerDocument===parent.document),true,'PDF is owned by the PiP document');
    assert.equal(await page.locator('iframe,[data-fin-terminal],[data-fin-panel]').count(),0);
    assert.ok(requests.some(item=>item.path==='/fin-terminal'&&item.search==='?window=1'));
    assert.ok(requests.some(item=>item.path==='/pdf.min.mjs'));
    assert.ok(requests.some(item=>item.path==='/pdf.worker.min.mjs'));
    assert.equal(requests.find(item=>item.path==='/api/fin-terminal/slip').csrf,firstSession.csrf);
    await page.evaluate(()=>documentPictureInPicture.window.close());await closed(page);
  });
});
