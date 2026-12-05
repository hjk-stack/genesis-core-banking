import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {createFinWindowController} from '../public/fin-window-controller.mjs';
import {createFinTerminalSwitch, finTerminalControls} from '../public/fin-terminal-switch.mjs';
import {startFinTerminal} from '../public/fin-terminal.mjs';
import {buildFinMessage} from '../public/fin-message.mjs';
import {panelDesk} from '../public/fin-panel.mjs';

const html = await readFile(new URL('../public/fin-terminal.html', import.meta.url), 'utf8');
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => {resolve=yes; reject=no;}); return {promise, resolve, reject}; };
async function until(check, label) { for (let count=0; count<50; count++) {if (check()) return; await tick();} assert.fail(label); }
const response = (data, status=200) => ({ok:status>=200&&status<300, status, json:async()=>data, clone:()=>response(data,status)});

// Browser windows, stylesheets and bank responses are controlled here. The form,
// composer, peer, wire, draft, access and PDF code are the actual public modules.
function harness({switchControl=false, initialize, autoStyles=true}={}) {
  const dom = new JSDOM('<!doctype html><body><main id="payments">'+finTerminalControls()+'</main></body>', {
    url:'https://bank.example/#payments', pretendToBeVisual:true,
  });
  const view=dom.window, root=view.document, calls=[], windows=[], members=new Set(), traffic=[], instances=[];
  const state={session:{admin:true,finTerminal:true,username:'operator-a',customerUserId:null,csrf:'session-a'}, allowed:true, autoStyles,
    blockSession:null, blockDocument:null, nextWindow:null, apiError:null, saved:null, starts:0};
  view.open=()=>assert.fail('The browser FIN must not open a normal browser window');
  class Channel {
    constructor(name){this.name=name;members.add(this);}
    postMessage(data){traffic.push({name:this.name,data});for(const other of members)if(other!==this&&other.name===this.name)
      queueMicrotask(()=>{if(members.has(other))other.onmessage?.({data});});}
    close(){members.delete(this);}
  }
  view.BroadcastChannel=Channel;
  const pip={window:null, requests:[]};
  function makeWindow() {
    const external=new JSDOM('<!doctype html><html><head></head><body></body></html>',{url:'https://bank.example/',pretendToBeVisual:true});
    const target=external.window, doc=target.document, originalClose=target.close.bind(target);
    const record={view:target, doc, focused:0, links:[]};
    Object.defineProperty(target,'closed',{value:false,writable:true,configurable:true});
    target.BroadcastChannel=Channel;
    target.open=view.open;
    target.focus=()=>{record.focused++;};
    target.close=()=>{if(target.closed)return;target.dispatchEvent(new target.Event('pagehide'));target.closed=true;if(pip.window===target)pip.window=null;originalClose();};
    const append=doc.head.append.bind(doc.head);
    doc.head.append=(...nodes)=>{append(...nodes);for(const node of nodes)if(node.tagName==='LINK'){
      record.links.push(node);if(state.autoStyles)queueMicrotask(()=>node.dispatchEvent(new target.Event('load')));
    }};
    windows.push(record);return target;
  }
  pip.requestWindow=options=>{
    pip.requests.push(options);
    if(state.nextWindow){const requested=state.nextWindow;state.nextWindow=null;return requested;}
    const target=makeWindow();pip.window=target;return Promise.resolve(target);
  };
  view.documentPictureInPicture=pip;
  const accounts={bookingAccounts:[{accountId:'eur-account',currency:'EUR',label:'EUR account',institution:'Test bank',iban:'DE000000',bic:'EXMPDEFFXXX'},
    {accountId:'usd-account',currency:'USD',label:'USD account'}],
    nostroAccounts:[{accountId:'eur-nostro',currency:'EUR',institution:'Example NOSTRO',account:'EUR-NOSTRO',active:true}],tokenWallets:[]};
  const peers=[{profileId:'peer-a',protocol:'IP_TO_IP',name:'Example Peer',currency:'EUR',peerBic:'EXMPDEFFXXX',ourBic:'SMPLFRPPXXX',addresses:[]}];
  async function fetcher(path, init={}) {
    const method=init.method||'GET', body=init.body?JSON.parse(init.body):undefined;
    calls.push({path,method,body,init});
    if(path==='/api/session'){
      if(state.blockSession)await state.blockSession;
      if(state.session===undefined)throw new TypeError('Network interrupted');
      return state.session?response(state.session):response({},401);
    }
    if(path==='/fin-terminal'){
      if(state.blockDocument)await state.blockDocument;
      return {ok:true,status:200,text:async()=>html};
    }
    if(state.apiError?.path===path){if(state.apiError.throw)throw new TypeError('Network interrupted');return response(state.apiError.body,state.apiError.status);}
    if(path==='/api/fin-terminal/accounts')return response({accounts});
    if(path==='/api/fin-terminal/peers')return response({peers});
    if(path==='/api/fin-terminal/access')return response({you:{name:'Example operator',owner:true},pins:[],fourEyes:{on:false}});
    if(path==='/api/fin-terminal/listener')return response({open:false,port:8443});
    if(path==='/api/fin-terminal/drafts'&&method==='POST'){
      state.saved={draftId:'draft-a',number:'20261205-0001-0001',revision:(state.saved?.revision||0)+1,
        form:body.form,selection:body.selection,xml:buildFinMessage(body.form)};
      return response({draft:state.saved});
    }
    if(path==='/api/fin-terminal/drafts')return response({rows:state.saved?[{...state.saved,...state.saved.form,updatedAt:'2026-12-05T12:00:00Z'}]:[]});
    if(path==='/api/fin-terminal/validate')return response({valid:true,errors:[]});
    if(path.endsWith('/transfers'))return response({wire:{status:'SENT'},messages:[]});
    if(path==='/api/fin-terminal/slip')return response({name:'FIN advice.pdf',pdf:Buffer.from('%PDF-fixture').toString('base64')});
    if(path.endsWith('/protocol'))return {ok:true,status:200,blob:async()=>new view.Blob(['%PDF-protocol'],{type:'application/pdf'})};
    if(path==='/api/logout'){state.session=null;return response({});}
    return response({});
  }
  view.fetch=fetcher;
  const errors=[], states=[];
  const begin=async options=>{state.starts++;const runtime=await (initialize||startFinTerminal)(options);instances.push({runtime,options});return runtime;};
  const controller=switchControl?createFinTerminalSwitch({root,canOpen:()=>state.allowed,fetcher,initialize:begin}):
    createFinWindowController({root,canOpen:()=>state.allowed,fetcher,initialize:begin,onError:value=>errors.push(value),onState:value=>states.push(value)});
  if(switchControl)controller.bind(root.querySelector('#payments'));
  return {dom,view,root,pip,state,calls,windows,members,traffic,instances,controller,errors,states,Channel,makeWindow,
    get current(){return windows.at(-1);},
    get terminal(){return windows.at(-1)?.doc.querySelector('[data-fin-terminal]');},
    async open(){const result=await controller.open();await tick();return result;},
    stop(){if(switchControl)controller.close();else controller.dispose();for(const window of windows)if(!window.view.closed)window.view.close();
      for(const channel of [...members])channel.close();view.close();},
  };
}
const field=(terminal,name)=>terminal.querySelector('[data-fin-field="'+name+'"]');
const type=(element,value)=>{element.value=value;element.dispatchEvent(new element.ownerDocument.defaultView.Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
const event=(view,name,persisted)=>new view.PageTransitionEvent(name,{persisted});

test('the internal PDF recognizes its inherited-origin PiP parent while retaining frame and cross-origin checks',()=>{
  const parent=new JSDOM('<!doctype html><body></body>',{url:'about:blank'});
  const child=new JSDOM('<!doctype html><body></body>',{url:'https://bank.example/fin-terminal?window=1'});
  try{
    const desk=parent.window.document, own=child.window.document, frame=desk.createElement('iframe');frame.dataset.finPanelFrame='';
    const view={location:child.window.location,document:own,parent:parent.window,frameElement:frame};
    assert.equal(parent.window.location.origin,'null');assert.equal(panelDesk(view),desk);
    delete frame.dataset.finPanelFrame;assert.equal(panelDesk(view),own);frame.dataset.finPanelFrame='';
    const foreignFrame=own.createElement('iframe');foreignFrame.dataset.finPanelFrame='';view.frameElement=foreignFrame;
    assert.equal(panelDesk(view),own);view.frameElement=frame;
    view.location=new URL('https://bank.example/fin-terminal?window=1&extra=1');assert.equal(panelDesk(view),own);
    view.location=child.window.location;
    view.parent={get document(){throw new child.window.DOMException('Cross-origin access','SecurityError');}};
    assert.equal(panelDesk(view),own);
  }finally{parent.window.close();child.window.close();}
});

test('the click requests one external window before awaiting access and never renders an unauthenticated form',async()=>{
  const h=harness();try{
    const held=defer();h.state.blockSession=held.promise;
    const opening=h.controller.open();
    assert.equal(h.pip.requests.length,1);assert.deepEqual(h.pip.requests[0],{width:1024,height:720,disallowReturnToOpener:true});
    assert.equal(h.calls.length,0,'requestWindow must happen before the first asynchronous permission fetch');
    assert.equal(h.controller.open(),opening,'a repeated pending call returns the same request');
    await tick();assert.equal(h.terminal,null);assert.equal(h.root.querySelector('iframe,[data-fin-terminal]'),null);
    h.state.session=null;held.resolve();assert.equal(await opening,false);
    assert.equal(h.calls.some(call=>call.path==='/fin-terminal'),false);
    assert.equal(h.state.starts,0);assert.equal(h.current.view.closed,true);
    assert.match(h.errors.at(-1),/access/);assert.equal(h.view.location.hash,'#payments');
  }finally{h.stop();}
});

test('local entitlement, unsupported API and browser denial have no fallback or initial banner',async()=>{
  const h=harness();try{
    assert.deepEqual(h.errors,[]);
    h.state.allowed=false;assert.equal(await h.open(),false);assert.equal(h.pip.requests.length,0);
    h.state.allowed=true;delete h.view.documentPictureInPicture;
    assert.equal(await h.open(),false);assert.match(h.errors.at(-1),/browser.*external FIN window/);
    h.view.documentPictureInPicture=h.pip;
    h.state.nextWindow=Promise.reject(new h.view.DOMException('Denied','NotAllowedError'));
    assert.equal(await h.open(),false);assert.match(h.errors.at(-1),/browser did not allow/);
    assert.equal(h.calls.length,0);assert.equal(h.root.querySelector('iframe,[data-fin-panel],[data-fin-terminal]'),null);
    assert.equal(h.view.location.href,'https://bank.example/#payments');
  }finally{h.stop();}
});

test('an existing unrelated PiP window is left intact',async()=>{
  const h=harness();try{
    const other=h.makeWindow();h.pip.window=other;
    assert.equal(await h.open(),false);assert.equal(h.pip.requests.length,0);assert.equal(other.closed,false);
    assert.match(h.errors.at(-1),/other floating window/);
  }finally{h.stop();}
});

test('the original editors survive 125.50 → 149.00, selection, screen, scroll and repeated close/reopen',async()=>{
  const h=harness();try{
    assert.equal(await h.open(),true);
    const terminal=h.terminal, amount=field(terminal,'amount'), uetr=field(terminal,'uetr').value;
    // Raw in-progress text survives; normal FIN amount validation remains European.
    amount.value='125.50';h.controller.close();assert.equal(terminal.isConnected,false);
    assert.equal(await h.open(),true);assert.equal(h.terminal,terminal);assert.equal(amount.value,'125.50');
    amount.value='149.00';h.controller.close();assert.equal(await h.open(),true);assert.equal(amount.value,'149.00');
    type(amount,'149,00');assert.match(terminal.querySelector('[data-fin-xml]').value,/>149.00</);
    const currency=field(terminal,'currency');type(currency,'USD');
    terminal.querySelector('[data-fin-screen-tab="ip"]').click();
    const name=terminal.querySelector('[data-fin-wire-name]');name.value='Retained beneficiary';name.focus();name.setSelectionRange(2,8,'backward');
    const scroller=h.current.doc.documentElement;scroller.scrollTop=247;
    const old=h.current;
    old.view.close();assert.equal(terminal.isConnected,false);
    assert.equal(await h.open(),true);assert.equal(h.terminal,terminal);assert.equal(h.state.starts,1);
    assert.equal(field(terminal,'uetr').value,uetr);assert.equal(currency.value,'USD');assert.equal(amount.value,'149,00');
    assert.equal(terminal.querySelector('[data-fin-screen="ip"]').hidden,false);
    assert.equal(h.current.doc.activeElement,name);assert.deepEqual([name.selectionStart,name.selectionEnd,name.selectionDirection],[2,8,'backward']);
    assert.equal(h.current.doc.documentElement.scrollTop,247);
    const count=h.pip.requests.length;await h.controller.open();assert.equal(h.pip.requests.length,count);assert.equal(h.current.focused,1);
    assert.equal(h.root.querySelector('iframe,[data-fin-terminal]'),null);assert.equal(terminal.querySelector('iframe'),null);
    assert.equal(h.calls.filter(call=>call.path==='/fin-terminal').length,1);
    // The existing peer dialog also keeps its data and document-level controls
    // when it is open during FIN close/reopen. JSDOM supplies no dialog.close.
    terminal.querySelector('[data-fin-screen-tab="fin"]').click();
    const dialog=terminal.querySelector('[data-fin-peer-register]');
    dialog.close=function(){this.open=false;this.dispatchEvent(new this.ownerDocument.defaultView.Event('close'));};
    terminal.querySelector('[data-fin-peer-register-open]').click();
    const peerName=dialog.querySelector('[data-fin-peer-register-field="name"]');peerName.value='Retained peer';
    h.controller.close();await h.open();assert.equal(dialog.open,true);assert.equal(peerName.value,'Retained peer');
    const handle=dialog.querySelector('h2');handle.setPointerCapture=()=>{};
    dialog.getBoundingClientRect=()=>({left:50,top:40,width:240,height:180});
    const pointer=(type,x,y)=>{const event=new h.current.view.MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:y});
      Object.defineProperty(event,'pointerId',{value:1});return event;};
    handle.dispatchEvent(pointer('pointerdown',100,100));handle.dispatchEvent(pointer('pointermove',130,125));
    assert.deepEqual([dialog.style.left,dialog.style.top],['80px','65px'],'the new document delegates dragging to the retained dialog');
    handle.dispatchEvent(new h.current.view.Event('lostpointercapture'));
    dialog.querySelector('[data-fin-peer-register-cancel]').click();assert.equal(dialog.open,false);assert.equal(peerName.value,'');
    assert.equal(h.state.starts,1);assert.equal(amount.value,'149,00');
  }finally{h.stop();}
});

test('actual composer save/validation and wire dispatch keep their CSRF, data and single listener after reopening',async()=>{
  const h=harness();try{
    await h.open();let terminal=h.terminal;
    type(field(terminal,'amount'),'125,50');type(field(terminal,'creditorName'),'Original beneficiary');
    h.controller.close();await h.open();assert.equal(h.terminal,terminal);
    type(field(terminal,'amount'),'149,00');
    terminal.querySelector('[data-fin-save]').click();
    await until(()=>!terminal.querySelector('[data-fin-save]').disabled&&h.state.saved,'draft save did not finish');
    const saves=h.calls.filter(call=>call.path==='/api/fin-terminal/drafts'&&call.method==='POST');
    assert.equal(saves.length,1);assert.equal(saves[0].body.form.amount,'149.00');assert.equal(saves[0].body.form.creditorName,'Original beneficiary');
    assert.equal(saves[0].init.headers['x-csrf-token'],'session-a');assert.equal(saves[0].init.credentials,'same-origin');
    assert.equal(h.calls.filter(call=>call.path==='/api/fin-terminal/validate').length,1);
    assert.equal(terminal.querySelector('[data-fin-drafts]').value,'draft-a');
    h.controller.close();await h.open();assert.equal(terminal.querySelector('[data-fin-drafts]').value,'draft-a');
    terminal.querySelector('[data-fin-screen-tab="ip"]').click();
    const amount=terminal.querySelector('[data-fin-wire-amount]'),name=terminal.querySelector('[data-fin-wire-name]'),account=terminal.querySelector('[data-fin-wire-iban]');
    amount.value='149,00';name.value='Wire beneficiary';account.value='EXAMPLE-ACCOUNT';
    const send=terminal.querySelector('[data-fin-wire-send]');assert.equal(send.disabled,false);send.click();send.click();
    await until(()=>!send.disabled,'wire dispatch did not finish');
    const sent=h.calls.filter(call=>call.path==='/api/fin-terminal/peers/peer-a/transfers');
    assert.equal(sent.length,1);assert.equal(sent[0].body.amount,'149.00');assert.equal(sent[0].body.creditorName,'Wire beneficiary');
    assert.equal(sent[0].init.headers['x-csrf-token'],'session-a');assert.equal(amount.value,'');assert.equal(h.state.starts,1);
  }finally{h.stop();}
});

test('actual slip and protocol PDF actions use the existing renderer inside external FIN, never the Payments document',async()=>{
  const h=harness();try{
    await h.open();const terminal=h.terminal;
    for(const action of ['[data-fin-slip]','[data-fin-peer-protocol]']){
      terminal.querySelector(action).click();
      await until(()=>h.current.doc.querySelector('[data-fin-pdf]'),'the internal PDF renderer did not open');
      const panel=h.current.doc.querySelector('[data-fin-pdf]'),frame=panel.querySelector('iframe');
      assert.match(frame.getAttribute('src'),/^\/fin-terminal\?window=1#avis-pdf-/);
      assert.equal(h.root.querySelector('iframe,[data-fin-panel]'),null);
      const name='avis-fin-pdf-'+frame.src.split('#avis-pdf-')[1],receiver=new h.Channel(name), received=[];
      receiver.onmessage=({data})=>received.push(data);receiver.postMessage({type:'request'});
      await until(()=>received.some(data=>data.type==='document'),'the PDF channel did not receive its bytes');
      const document=received.find(data=>data.type==='document');assert.ok(document.blob.size>0);assert.match(document.title,/FIN advice|Interbank session protocol/);
      receiver.postMessage({type:'displayed'});await tick();
      panel.querySelector('[data-action="close"]').click();receiver.close();await tick();
    }
    assert.equal(h.pip.requests.length,1);assert.equal(h.view.location.hash,'#payments');
    h.controller.close();assert.equal(terminal.isConnected,false);
  }finally{h.stop();}
});

test('a Payments redraw keeps the same external terminal, while session close discards it',async()=>{
  const h=harness({switchControl:true});try{
    await h.open();const terminal=h.terminal;
    type(field(terminal,'amount'),'149,00');
    h.root.querySelector('#payments').innerHTML=finTerminalControls();h.controller.bind(h.root.querySelector('#payments'));
    await h.open();assert.equal(h.terminal,terminal);assert.equal(h.pip.requests.length,1);
    const toggle=h.root.querySelector('[data-fin-terminal-switch]');assert.equal(toggle.getAttribute('aria-checked'),'true');
    toggle.click();assert.equal(terminal.isConnected,false);await h.open();assert.equal(h.terminal,terminal);
    h.controller.close();assert.equal(terminal.isConnected,false);assert.equal(toggle.getAttribute('aria-checked'),'false');
    assert.equal(h.members.size,0,'the ended session must release its own broadcast receiver before reopening');
    h.state.session={...h.state.session,username:'operator-b',csrf:'session-b'};assert.equal(await h.open(),true);
    assert.notEqual(h.terminal,terminal);assert.equal(field(h.terminal,'amount').value,'');assert.equal(h.state.starts,2);
  }finally{h.stop();}
});

test('a pending request is cancelled before it resolves and its late child cannot replace the next window',async()=>{
  const h=harness();try{
    const delayed=defer();h.state.nextWindow=delayed.promise;
    const opening=h.controller.open();h.controller.close();
    await h.open();const current=h.current.view;
    const stale=h.makeWindow();delayed.resolve(stale);assert.equal(await opening,false);
    assert.equal(stale.closed,true);assert.equal(current.closed,false);
    assert.equal(h.state.starts,1);assert.equal(h.pip.requests.length,2);
  }finally{h.stop();}
});

test('BFCache hide → restore → open preserves the draft and keeps the launch controller usable',async()=>{
  const h=harness();try{
    await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');
    h.view.dispatchEvent(event(h.view,'pagehide',true));assert.equal(h.current.view.closed,true);
    assert.equal(await h.controller.open(),false);
    h.view.dispatchEvent(event(h.view,'pageshow',true));assert.equal(await h.open(),true);
    assert.equal(h.terminal,terminal);assert.equal(field(terminal,'amount').value,'149,00');assert.equal(h.state.starts,1);
  }finally{h.stop();}
});

test('BFCache hides also invalidate a pending browser request and a pending document fetch',async()=>{
  for(const phase of ['window','document']){
    const h=harness();try{
      const delayed=defer();if(phase==='window')h.state.nextWindow=delayed.promise;else h.state.blockDocument=delayed.promise;
      const opening=h.controller.open();if(phase==='document')await until(()=>h.calls.some(call=>call.path==='/fin-terminal'),'document fetch did not start');
      h.view.dispatchEvent(event(h.view,'pagehide',true));
      if(phase==='window')delayed.resolve(h.makeWindow());else delayed.resolve();
      assert.equal(await opening,false);assert.equal(h.current.view.closed,true);assert.equal(h.state.starts,0);
      h.state.blockDocument=null;h.view.dispatchEvent(event(h.view,'pageshow',true));assert.equal(await h.open(),true);
    }finally{h.stop();}
  }
});

test('a failed stylesheet returns the same draft and permits a clean retry without a false open state',async()=>{
  const h=harness();try{
    await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');h.controller.close();
    h.state.autoStyles=false;const opening=h.controller.open();
    await until(()=>h.current.links.length===2,'stylesheets did not start');
    assert.equal(h.terminal,null);assert.equal(h.states.at(-1).open,false);
    h.current.links[0].dispatchEvent(new h.current.view.Event('error'));assert.equal(await opening,false);
    assert.equal(terminal.isConnected,false);assert.equal(field(terminal,'amount').value,'149,00');assert.equal(h.current.view.closed,true);
    assert.match(h.errors.at(-1),/layout did not load/);
    h.state.autoStyles=true;assert.equal(await h.open(),true);assert.equal(h.terminal,terminal);assert.equal(h.state.starts,1);
  }finally{h.stop();}
});

test('a rejected initialization releases the partial runtime and allows a fresh initialization',async()=>{
  let attempts=0,partial;
  const h=harness({initialize:async options=>{
    const runtime=await startFinTerminal(options);
    if(++attempts===1){partial=options.root.querySelector('[data-fin-terminal]');throw new Error('Initialization interrupted');}
    return runtime;
  }});
  try{
    assert.equal(await h.open(),false);assert.equal(h.current.view.closed,true);
    assert.equal(await h.open(),true);assert.ok(h.terminal);assert.notEqual(h.terminal,partial);assert.equal(attempts,2);
  }finally{h.stop();}
});

test('a different authenticated session never reuses a retained editor',async()=>{
  const h=harness();try{
    await h.open();const old=h.terminal;type(field(old,'amount'),'149,00');h.controller.close();
    h.state.session={...h.state.session,username:'operator-b',csrf:'session-b'};
    await h.open();assert.notEqual(h.terminal,old);assert.equal(field(h.terminal,'amount').value,'');
    const before=h.calls.length;await assert.rejects(h.instances[0].runtime.request('POST','/api/fin-terminal/drafts',{}),{name:'AbortError'});
    assert.equal(h.calls.length,before);
  }finally{h.stop();}
});

test('retained reopen checks the full named FIN grant before showing cached data and keeps transient failures inert',async()=>{
  for(const failure of [{status:401,body:{code:'UNAUTHORIZED'},discard:true},
    {status:403,body:{code:'FIN_TERMINAL_ACCESS'},discard:true},{status:503,body:{},discard:false},{throw:true,discard:false}]){
    const h=harness();try{
      await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');h.controller.close();
      // The session presentation flags and key remain unchanged; only the
      // authoritative, named FIN grant or its availability has changed.
      h.state.apiError={path:'/api/fin-terminal/access',...failure};
      assert.equal(await h.open(),false);assert.equal(h.terminal,null);assert.equal(h.current.view.closed,true);
      assert.equal(terminal.isConnected,false);assert.equal(terminal.parentNode===null,failure.discard);
      assert.equal(h.root.querySelector('[data-fin-terminal],iframe'),null);
      const request=h.calls.filter(call=>call.path==='/api/fin-terminal/access').at(-1);
      assert.equal(request.init.credentials,'same-origin');assert.equal(request.init.cache,'no-store');
      h.state.apiError=null;assert.equal(await h.open(),true);
      assert.equal(h.terminal===terminal,!failure.discard);
      assert.equal(field(h.terminal,'amount').value,failure.discard?'':'149,00');
    }finally{h.stop();}
  }
});

test('a same-session announcement from another bank tab conceals and retains the draft; changed sessions discard it',async()=>{
  const h=harness();try{
    await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');
    const channel=new h.Channel('avis-fin-terminal-session');
    channel.postMessage({type:'session-changed'});await tick();
    assert.equal(h.current.view.closed,true);assert.equal(terminal.isConnected,false);
    assert.equal(await h.open(),true);assert.equal(h.terminal,terminal);assert.equal(field(terminal,'amount').value,'149,00');
    assert.equal(h.state.starts,1);
    h.state.session={...h.state.session,username:'operator-b',csrf:'session-b'};
    channel.postMessage({type:'session-changed'});await tick();
    assert.equal(h.current.view.closed,true);
    assert.equal(await h.open(),true);assert.notEqual(h.terminal,terminal);assert.equal(field(h.terminal,'amount').value,'');
    channel.close();
  }finally{h.stop();}
});

test('an old session recheck cannot discard a newer runtime',async()=>{
  const h=harness();try{
    await h.open();const held=defer(), channel=new h.Channel('avis-fin-terminal-session');
    h.state.blockSession=held.promise;channel.postMessage({type:'session-changed'});await tick();
    h.controller.reset();h.state.blockSession=null;h.state.session={...h.state.session,username:'operator-b',csrf:'session-b'};
    await h.open();const current=h.terminal;type(field(current,'amount'),'149,00');
    held.resolve();await tick();assert.equal(h.terminal,current);assert.equal(h.current.view.closed,false);
    assert.equal(field(current,'amount').value,'149,00');channel.close();
  }finally{h.stop();}
});

test('cross-tab sign-out and named FIN access revocation discard retained data immediately',async()=>{
  for(const reason of ['signed-out','named-access','expired']){
    const h=harness();try{
      await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');
      if(reason==='signed-out'){
        const channel=new h.Channel('avis-fin-terminal-session');channel.postMessage({type:'signed-out'});await tick();channel.close();
      }else{
        h.state.apiError={path:'/api/fin-terminal/validate',status:reason==='expired'?401:403,body:{code:'FIN_TERMINAL_ACCESS'}};
        terminal.querySelector('[data-fin-validate]').click();await until(()=>h.current.view.closed,'the revoked FIN window stayed open');
      }
      assert.equal(h.current.view.closed,true);assert.equal(terminal.isConnected,false);
      h.state.apiError=null;await h.open();assert.notEqual(h.terminal,terminal);assert.equal(field(h.terminal,'amount').value,'');
    }finally{h.stop();}
  }
});

test('an action-specific 403 keeps the valid session and returns the validation error to its field',async()=>{
  const h=harness();try{
    await h.open();const terminal=h.terminal;type(field(terminal,'amount'),'149,00');
    h.state.apiError={path:'/api/fin-terminal/validate',status:403,body:{code:'FIN_PIN',field:'amount',message:'Check this payment field.'}};
    terminal.querySelector('[data-fin-validate]').click();
    await until(()=>terminal.querySelector('[data-fin-xsd]').textContent==='Check this payment field.','action error was not shown');
    assert.equal(h.current.view.closed,false);assert.equal(h.terminal,terminal);assert.equal(field(terminal,'amount').value,'149,00');
    assert.equal(field(terminal,'amount').getAttribute('aria-invalid'),'true');
  }finally{h.stop();}
});
