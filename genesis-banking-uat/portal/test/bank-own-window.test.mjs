import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createBankServer} from '../server.mjs';
import {bankAppManifest,installedAppName,BLANK_APP_NAME} from '../src/app-manifest.mjs';
import {createFinTerminalSwitch,finTerminalControls,installedDesk,FIN_TERMINAL_WINDOW} from '../public/fin-terminal-switch.mjs';
import {startFinTerminal} from '../public/fin-terminal.mjs';

// The bank owner, with a picture of the FinTerminal's floating window and the browser's black bar over it (9 Dec): "Try to
// remove the black header. The x must be on the page not in the black header", and of the way Google describes for a window
// without it: "Ok make the bank in that". The bank says of itself that it may open in a window of its own (as avis.land
// does); opened so from Chrome or Edge on a computer, its switch opens the FinTerminal as one more such window - no black
// bar, the page's own × closing it - and a browser's tab keeps the floating window it had.
const MAC_CHROME='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const WINDOWS_EDGE='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 Edg/152.0.0.0';
const IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME='Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pngSize=bytes=>[bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
// The browser a page is read in (jsdom names itself otherwise).
const readIn=(view,agent)=>Object.defineProperty(view.navigator,'userAgent',{value:agent,configurable:true});

test('the bank tells Chrome and Edge it may open in a window of its own, without a bar and without a name on a computer',async()=>{
 const computer=bankAppManifest(MAC_CHROME);
 assert.equal(computer.display,'standalone');assert.deepEqual(computer.display_override,['window-controls-overlay']);
 assert.deepEqual([computer.start_url,computer.scope,computer.id],['/','/','/']);
 assert.equal(computer.name,BLANK_APP_NAME,'no name stands above the page on a computer');assert.equal(computer.short_name,BLANK_APP_NAME);
 assert.equal(installedAppName(WINDOWS_EDGE),BLANK_APP_NAME);
 for(const agent of [IPHONE,ANDROID_CHROME,'',undefined])assert.equal(installedAppName(agent),'AVISPay',String(agent).slice(0,40));
 assert.deepEqual(computer.icons.map(icon=>[icon.src,icon.sizes,icon.type]),[['/app-icon-192.png','192x192','image/png'],['/app-icon-512.png','512x512','image/png']]);

 const server=createBankServer({pool:{query:async()=>({rows:[]})},authenticate:async()=>null,secureCookies:false});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
  // Without any sign-in, as Chrome reads it.
  const response=await fetch(base+'/manifest.webmanifest',{headers:{'user-agent':MAC_CHROME}});
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/^application\/manifest\+json/);
  assert.deepEqual(await response.json(),computer);
  assert.equal((await (await fetch(base+'/manifest.webmanifest',{headers:{'user-agent':IPHONE}})).json()).name,'AVISPay');
  for(const [path,size] of [['/app-icon-192.png',192],['/app-icon-512.png',512]]){
   const icon=await fetch(base+path),bytes=Buffer.from(await icon.arrayBuffer());
   assert.deepEqual([icon.status,icon.headers.get('content-type')],[200,'image/png'],path);assert.deepEqual(pngSize(bytes),[size,size],path);
  }
  // The bank's page names the file once, in its head; so does the terminal's own page.
  const page=await (await fetch(base+'/')).text(),link='<link rel="manifest" href="/manifest.webmanifest">';
  assert.equal(page.split(link).length,2);assert.ok(page.indexOf(link)<page.indexOf('</head>'));
  const terminal=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
  assert.equal(terminal.split(link).length,2);assert.ok(terminal.indexOf(link)<terminal.indexOf('</head>'));
 }finally{await new Promise(resolve=>server.close(resolve));}
});

// The bank's Payments page with its FinTerminal switch. own: opened in the bank's own window (display mode standalone).
function desk({agent=MAC_CHROME,own=true,open}={}){
 const dom=new JSDOM('<!doctype html><body><main id="payments">'+finTerminalControls()+'</main></body>',{url:'https://bank.example/#payments',pretendToBeVisual:true});
 const view=dom.window,opened=[],floating=[];readIn(view,agent);
 view.matchMedia=query=>({matches:own&&/display-mode: (standalone|window-controls-overlay)/.test(query)});
 // A new window of the browser's: blank first, as window.open('') gives it.
 const fresh=()=>({closed:false,focused:0,went:[],location:{href:'about:blank',replace(url){this.href=url;}},focus(){this.focused++;},close(){this.closed=true;}});
 view.open=(...args)=>{const made=open?open(...args):fresh();opened.push({args,window:made});return made;};
 view.documentPictureInPicture={window:null,requestWindow(options){floating.push(options);return Promise.reject(Object.assign(new Error('not in this check'),{name:'NotAllowedError'}));}};
 const control=createFinTerminalSwitch({root:view.document,windowApi:view,canOpen:()=>true});control.bind(view.document);
 const button=view.document.querySelector('[data-fin-terminal-switch]');
 return {dom,view,opened,floating,control,button,state:()=>button.dataset.state,error:()=>view.document.querySelector('[data-fin-terminal-error]').textContent,fresh,
  end(){control.close();dom.window.close();}};
}

test('in the bank\'s own window the switch opens the FinTerminal as one more window of the bank, and closes it again',async()=>{
 const page=desk();
 try{
  assert.equal(installedDesk(page.view),true);
  page.button.click();
  assert.equal(page.opened.length,1,'one window is asked for, in the click itself');
  const [address,name,features]=page.opened[0].args,terminal=page.opened[0].window;
  assert.equal(address,'');assert.equal(name,FIN_TERMINAL_WINDOW);
  assert.match(features,/(^|,)popup=yes(,|$)/);assert.match(features,/width=\d+,height=\d+,left=-?\d+,top=-?\d+/);
  assert.equal(terminal.location.href,'https://bank.example/fin-terminal','the new window goes to the terminal\'s own page');
  assert.equal(page.state(),'ACTIVE');assert.equal(page.button.getAttribute('aria-checked'),'true');
  assert.equal(page.floating.length,0,'the browser\'s floating window with its black bar is not asked for');
  // Pressed again: the terminal's window closes.
  page.button.click();
  assert.equal(terminal.closed,true);assert.equal(page.state(),'CLOSED');assert.equal(page.opened.length,1);
  // Opened again and closed by its own ×: the switch follows.
  page.button.click();
  assert.equal(page.opened.length,2);assert.equal(page.state(),'ACTIVE');
  page.opened[1].window.closed=true;await pause(520);
  assert.equal(page.state(),'CLOSED');
 }finally{page.end();}
});

test('a terminal still open under its name comes to the front as it is, never read anew; a refused window says so',async()=>{
 const live={closed:false,focused:0,location:{href:'https://bank.example/fin-terminal',replace(){assert.fail('an open terminal is never read anew');}},focus(){this.focused++;},close(){this.closed=true;}};
 const again=desk({open:()=>live});
 try{
  again.button.click();
  assert.equal(live.focused,1);assert.equal(live.location.href,'https://bank.example/fin-terminal');assert.equal(again.state(),'ACTIVE');
 }finally{again.end();}
 const refused=desk({open:()=>null});
 try{
  refused.button.click();
  assert.equal(refused.state(),'CLOSED');assert.equal(refused.error(),'The browser did not open FinTerminal. Try again.');
  assert.equal(refused.floating.length,0);
 }finally{refused.end();}
});

test('a browser\'s tab, a phone and a tablet keep the FinTerminal as it was',async()=>{
 for(const [label,options] of [['a tab on a computer',{own:false}],['an iPhone\'s home-screen page',{agent:IPHONE}],['an Android phone\'s installed page',{agent:ANDROID_CHROME}]]){
  const page=desk(options);
  try{
   assert.equal(installedDesk(page.view),false,label);
   page.button.click();await pause(20);
   assert.equal(page.opened.length,0,label+': no window of the bank\'s own is opened');
   assert.equal(page.floating.length,1,label+': the floating window is asked for as before');
   assert.deepEqual(page.floating[0],{width:1024,height:720,disallowReturnToOpener:true},label);
  }finally{page.end();}
 }
});

// The terminal's own page, opened by the bank's page. own: in the bank's own window.
async function terminalPage({own=true}={}){
 const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
 const dom=new JSDOM(html,{url:'https://bank.example/fin-terminal',pretendToBeVisual:true}),view=dom.window,state={closed:0,went:[]};readIn(view,MAC_CHROME);
 view.matchMedia=query=>({matches:own&&/display-mode: (standalone|window-controls-overlay)/.test(query)});
 const session={admin:true,finTerminal:true,username:'example-admin',customerUserId:null,csrf:'example'};
 const fetcher=async path=>path==='/api/session'?{ok:true,status:200,json:async()=>session}:{ok:true,status:200,json:async()=>({})};
 const closeWindow=view.close.bind(view);
 view.close=()=>{state.closed++;};
 const terminal=await startFinTerminal({root:view.document,fetcher,windowApi:view,inFront:()=>true});
 return {view,doc:view.document,state,cross:()=>view.document.querySelector('[data-fin-own-close]'),end(){terminal?.dispose?.();closeWindow();}};
}

test('the terminal in the bank\'s own window has its × on the page and no text above it; elsewhere it is as it was',async()=>{
 const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
 assert.match(html,/<button type="button" class="fin-own-close" data-fin-own-close aria-label="Close FinTerminal" title="Close" hidden>×<\/button><\/div>/,'the × waits hidden at the end of the page\'s first row');
 const own=await terminalPage();
 try{
  const cross=own.cross();
  assert.equal(cross.hidden,false,'the × is on the page');assert.equal(cross.closest('.fin-terminal-bar')!==null,true);
  assert.equal(own.doc.title,BLANK_APP_NAME,'no text stands above the page');
  cross.click();
  assert.equal(own.state.closed,1,'the page\'s own × closes the window');
 }finally{own.end();}
 const tab=await terminalPage({own:false});
 try{
  assert.equal(tab.cross().hidden,true,'a browser\'s tab has its own close');assert.equal(tab.doc.title,'FinTerminal ISO 20022');
 }finally{tab.end();}
});

test('the first rows move the window and keep clear of the computer\'s own buttons where the window has no bar',async()=>{
 const terminal=await readFile(new URL('../public/fin-terminal.css',import.meta.url),'utf8'),bank=await readFile(new URL('../public/styles.css',import.meta.url),'utf8');
 const overlay=sheet=>sheet.slice(sheet.indexOf('@media (display-mode:window-controls-overlay)'));
 assert.match(overlay(terminal),/\.fin-terminal-bar\{-webkit-app-region:drag;app-region:drag;/);
 assert.match(overlay(terminal),/\.fin-terminal-bar :is\(button,a,input,select\)\{-webkit-app-region:no-drag;app-region:no-drag\}/);
 assert.match(overlay(terminal),/env\(titlebar-area-x,0px\)/);
 assert.match(terminal,/\.fin-own-close\{position:absolute;top:10px;right:18px;width:34px;height:34px;/);
 assert.match(overlay(bank),/\.topbar\{-webkit-app-region:drag;app-region:drag;/);
 assert.match(overlay(bank),/\.topbar :is\(a,button,select,input\)\{-webkit-app-region:no-drag;app-region:no-drag\}/);
});
