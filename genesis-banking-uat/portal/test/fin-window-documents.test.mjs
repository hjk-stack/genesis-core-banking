import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setImmediate as tick} from 'node:timers/promises';
import {createFinTerminalSwitch, finTerminalControls, BANK_ORIGIN, nativeHost, openNative, ownedTerminal, pdfId, terminalPresence, SESSION_CHANNEL} from '../public/fin-terminal-switch.mjs';
import {openPdfWindow, startPdfWindow} from '../public/fin-pdf-window.mjs';

function environment() {
  const members = new Set(), traffic = [], requests = [], timers = new Map();
  let next = 0;
  class Channel {
    constructor(name) { this.name = name; members.add(this); }
    postMessage(data) {
      traffic.push({name:this.name, data});
      for (const other of members) {
        if (other !== this && other.name === this.name) {
          queueMicrotask(() => { if (members.has(other)) other.onmessage?.({data}); });
        }
      }
    }
    close() { members.delete(this); }
  }
  function windowAt(url, child = false) {
    const view = Object.assign(new EventTarget(), {
      location:new URL(url, BANK_ORIGIN), Blob, BroadcastChannel:Channel, crypto:{randomUUID},
      setTimeout:(fn, delay) => { const k = ++next; timers.set(k,{fn,delay,repeat:false}); return k; },
      setInterval:(fn, delay) => { const k = ++next; timers.set(k,{fn,delay,repeat:true}); return k; },
      clearInterval:k => timers.delete(k), clearTimeout:k => timers.delete(k),
      open() { assert.fail('Opened a browser tab'); }, print() {},
      avisDesktop:{
        isServiceWindow:child,
        openWindow(url, options) { requests.push({url,options}); return true; },
        windowControl(action) { assert.equal(action,'close'); view.closed = true; view.dispatchEvent(new Event('pagehide')); }
      }
    });
    view.top = view;
    return view;
  }
  function advance(delay) {
    for (const [k,v] of [...timers]) {
      if (v.delay !== delay) continue;
      if (!v.repeat) timers.delete(k);
      v.fn();
    }
  }
  return {Channel, windowAt, requests, traffic, members, advance};
}

function store(env, view) {
  const button = {dataset:{},setAttribute(name,val){this[name]=val;}};
  const err = {};
  const root = {defaultView:view, matches:()=>true, querySelector:s=>s.includes('error') ? err : button};
  const desk = createFinTerminalSwitch({root,windowApi:view});
  desk.bind();
  return {desk,button,err};
}

test('launch targets the exact bank origin in its native host', () => {
  const e=environment(), v=e.windowAt('/payments');
  openNative(v, 'avis-fin-terminal');
  assert.equal(e.requests[0].url, BANK_ORIGIN+'/fin-terminal?own=1');
  assert.equal(e.requests[0].options.name,'avis-fin-terminal');
  assert.equal(v.location.pathname,'/payments');
});
test('a regular tab, an iframe and another origin cannot open protected windows', () => {
  const e=environment(), tab=e.windowAt('/payments');
  delete tab.avisDesktop;
  assert.throws(()=>openNative(tab,'test'));
  const child=e.windowAt('/fin-terminal?own=1',true); child.top={};
  assert.equal(nativeHost(child),null);
  assert.throws(()=>openNative(e.windowAt('https://avis.land/'),'test'));
  assert.equal(e.requests.length,0);
});

function ipadPayments() {
  const env = environment(), view = env.windowAt('/?checkout=private#payments');
  delete view.avisDesktop;
  view.navigator = {platform:'MacIntel', maxTouchPoints:5, userAgent:'Mozilla/5.0 (Macintosh)'};
  const sent = [], link = {}, error = {};
  view.location.assign = url => sent.push(url);
  const root = {defaultView:view, matches:()=>true, querySelector:selector =>
    selector === '[data-fin-ipad-launch]' ? link : selector === '[data-fin-terminal-error]' ? error : null};
  return {view, sent, link, error, desk:createFinTerminalSwitch({root, windowApi:view})};
}

test('iPad Payments opens the allowlisted terminal scene and leaves the desk in place', async () => {
  const {view, sent, link, desk} = ipadPayments();
  const markup = finTerminalControls(view);
  assert.match(markup, /<a [^>]*href="\/fin-terminal"[^>]*data-fin-ipad-launch/);
  assert.doesNotMatch(markup, /role="switch"/);
  desk.bind();
  let intercepted = 0;
  const click = {button:0, preventDefault(){intercepted++;}};
  link.onclick(click);
  link.onclick(click);
  assert.equal(intercepted, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  const launch = new URL(sent[0]);
  assert.equal(launch.protocol, 'avisland:');
  assert.equal(launch.host, 'window');
  assert.deepEqual([...launch.searchParams], [['path', BANK_ORIGIN+'/fin-terminal'], ['name','avis-fin-terminal']]);
  assert.equal(view.location.search, '?checkout=private');
  assert.equal(view.location.hash, '#payments');
  assert.equal(link['aria-checked'], undefined);
  link.onclick({...click, metaKey:true});
  assert.equal(intercepted, 2, 'Chrome can use the regular HTTPS link');
});

test('the existing iPad app bridge opens the same service without a second app handoff', async () => {
  const {view, sent, error, desk} = ipadPayments();
  const opened = [];
  view.webkit = {messageHandlers:{avisDesk:{postMessage(){}}}};
  view.avisDesktop = {openWindow(url, options){opened.push([url,options.name]);return true;}};
  assert.equal(nativeHost(view),null);
  desk.bind();
  await desk.open();
  assert.deepEqual(opened, [[BANK_ORIGIN+'/fin-terminal', 'avis-fin-terminal']]);
  assert.deepEqual(sent, []);
  view.avisDesktop.openWindow=()=>false;
  await desk.open();
  assert.match(error.textContent,/declined/);
});

test('the iPad launcher stays on the top-level bank origin and recognises iPad mobile mode', () => {
  const {view} = ipadPayments();
  view.navigator = {userAgent:'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'};
  assert.match(finTerminalControls(view),/data-fin-ipad-launch/);
  view.top = {};
  assert.doesNotMatch(finTerminalControls(view),/data-fin-ipad-launch/);
  view.top = view;
  view.location = new URL('https://example.test/');
  assert.doesNotMatch(finTerminalControls(view),/data-fin-ipad-launch/);
  view.location = new URL(BANK_ORIGIN);
  view.navigator = {platform:'MacIntel',maxTouchPoints:0};
  assert.doesNotMatch(finTerminalControls(view),/data-fin-ipad-launch/);
  view.navigator = {userAgent:'iPhone',maxTouchPoints:5};
  assert.doesNotMatch(finTerminalControls(view),/data-fin-ipad-launch/);
});
test('existing tab, unsigned child marker and PDF child cannot announce a terminal', () => {
  const e=environment();
  for (const v of [e.windowAt('/fin-terminal'),e.windowAt('/fin-terminal?own=1'),e.windowAt('/fin-terminal?own=1#avis-pdf-'+randomUUID(),true)]) {
    assert.equal(terminalPresence(v),null);
  }
  assert.equal(e.members.size,0);
});
test('a launcher receipt alone never activates the switch', async () => {
  const e=environment(), {button,err}=store(e,e.windowAt('/payments'));
  button.onclick(); button.onclick(); await tick();
  assert.equal(e.requests.length,1);
  assert.equal(button['aria-checked'],'false');
  e.advance(20000);
  assert.match(err.textContent,/did not confirm/);
});
test('asynchronous native host refusal stays local to the Payments field', async () => {
  const e=environment(), v=e.windowAt('/payments'); v.avisDesktop.openWindow=async()=>false;
  const {button,err}=store(e,v); button.onclick(); await tick();
  assert.equal(button['aria-checked'],'false'); assert.match(err.textContent,/declined/);
});
test('a ready child survives desk reload, ignores stale replies and closes by its own identity', async () => {
  const e=environment(), v=e.windowAt('/payments'), child=e.windowAt('/fin-terminal?own=1',true);
  const {button,desk}=store(e,v); button.onclick();
  const presence=terminalPresence(child); const stale=new e.Channel(SESSION_CHANNEL);
  stale.postMessage({type:'terminal-ready',id:'other',probe:'expired'});
  await tick(); assert.equal(button['aria-checked'],'false');
  presence.ready(); e.advance(350); await tick();
  assert.equal(button['aria-checked'],'true');
  const second=store(e,e.windowAt('/payments')); await tick();
  assert.equal(second.button['aria-checked'],'true');
  assert.equal(e.requests.length,1);
  child.avisWindowClose={allow:()=>false}; second.button.onclick(); await tick();
  assert.equal(child.closed,undefined); assert.equal(button['aria-checked'],'true');
  child.avisWindowClose={allow:()=>true}; second.button.onclick(); await tick();
  assert.equal(child.closed,true); assert.equal(button['aria-checked'],'false');
  desk.close(); second.desk.close(); stale.close();
});
test('only an exact UUID preview can be passed as a document fragment', () => {
  const e=environment(), v=e.windowAt('/fin-terminal?own=1',true);
  for (const bad of ['#avis-pdf-abc','#else','#avis-pdf-'+randomUUID()+'?x=1']) {
    assert.equal(pdfId(bad),null); assert.throws(()=>openNative(v,'test',bad));
  }
  assert.equal(ownedTerminal(v),true);
});
function documentFor(view) {
  const root = new EventTarget();
  root.defaultView = view;
  root.body = {append(x){root.main=x;}};
  root.createElement = () => ({hidden:false, replaceChildren(){}, remove(){root.main=null;}});
  return root;
}
async function pdfSetup(session) {
  const e=environment(), v=e.windowAt('/fin-terminal?own=1',true), parent=documentFor(v);
  const bytes=new Blob(['test document'],{type:'application/pdf'});
  const request=openPdfWindow(parent,bytes,{title:'Advice'});
  const url=e.requests[0].url, child=e.windowAt(url,true), doc=documentFor(child);
  const renders=[];
  const rejecting=request.catch(reason=>reason);
  await startPdfWindow(doc,child,session,async(root,el,blob,title)=>renders.push([await blob.text(),title]));
  await tick();
  return {e,child,doc,request,rejecting,renders,url};
}
test('PDF is sent to an authorized child, rendered and acknowledged independently', async () => {
  const {e,child,doc,request,renders,url}=await pdfSetup(async()=>({admin:true}));
  await request;
  assert.deepEqual(renders,[['test document','Advice']]); assert.equal(doc.main.hidden,false);
  assert.ok(pdfId(new URL(url).hash)); assert.ok(!url.includes('Advice'));
  assert.equal(e.traffic.filter(x=>x.data.blob).length,1);
  assert.ok(e.traffic.filter(x=>x.name===SESSION_CHANNEL).every(x=>!x.data.blob));
  const ch=new e.Channel(SESSION_CHANNEL); ch.postMessage({type:'signed-out'}); await tick();
  assert.equal(child.closed,true); assert.equal(doc.main,null); ch.close();
});
test('denied or unavailable administrator session receives no document', async () => {
  for (const reply of [null,undefined]) {
    const {e,rejecting,renders}=await pdfSetup(async()=>reply);
    assert.ok(await rejecting instanceof Error); assert.equal(renders.length,0);
    assert.equal(e.traffic.some(x=>x.data.blob),false);
  }
});
test('an unacknowledged, refused or delayed document launch cannot report success', async () => {
  const e=environment(), v=e.windowAt('/fin-terminal?own=1',true), doc=documentFor(v);
  const p=openPdfWindow(doc,new Blob(['a'])); e.advance(45000); await assert.rejects(p,/did not confirm/);
  v.avisDesktop.openWindow=async()=>false;
  await assert.rejects(openPdfWindow(doc,new Blob(['a'])),/declined/);
  assert.equal(e.members.size,0);
});

