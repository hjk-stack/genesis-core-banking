import {showBankDialog} from './bank-dialog.mjs';
// Screen A's peer panel in the FinTerminal (fin-terminal.mjs), "Peer Server Handshake & Direct IP Interaction" of the bank owner's
// specification: the peer banks' servers the bank has a connector to (Administration, "Add bank connector"), the welcome
// or session message sent to one (src/fin-peer.mjs) and the stream of what was sent and what the peer answered. Only a peer's own
// answer is shown as its answer; a peer that does not answer is not connected. Step 5: the listening port opened for a chosen time
// (src/fin-listener.mjs) to each peer's whitelisted IP addresses, a peer's own messages and the bank's answers in the stream; while
// the port is open, nothing is sent out.
import {european} from './european-number.mjs';
import {openPdfWindow} from './fin-pdf-window.mjs';

const EVENTS={INIT:'INIT_SESSION',HBT:'HEARTBEAT',END:'END_SESSION'};
const SENT={SENDING:'SENDING',DELIVERED:'SENT',FAILED:'NOT DELIVERED',UNCERTAIN:'NO RESULT'};
const LINKS={READY:'READY',NOT_CONNECTED:'NOT CONNECTED',REFUSED:'REFUSED',CLOSED:'CLOSED',NO_SESSION:'NO SESSION'};
const ERRORS={BANK_TIMEOUT:'no answer within 15 seconds',ECONNREFUSED:'connection refused',ECONNRESET:'connection reset',ENOTFOUND:'address not found',
 EHOSTUNREACH:'host unreachable',ETIMEDOUT:'connection timed out',INCOMPLETE_BANK_RESPONSE:'answer cut off',RESPONSE_TOO_LARGE:'answer too large',
 INVALID_FRAME:'answer not framed',NO_RESULT:'no result recorded',PEER_DISCONNECTED:'the peer left first',EADDRINUSE:'the port is in use',
 EACCES:'the port is not allowed',LISTENER_CONFIGURATION:'the listening certificate is not in place'};
const REASONS={NOT_ISO20022:'not an admi.004 or admi.002 message',SCHEMA:'it does not pass its official schema',HEADER:'its header names other banks or another message',
 OTHER_EVENT:'not an answer to the message sent',OTHER_MESSAGE:'it refers to another message'};
// Why a peer's own message was not taken; the bank answered it with a message reject saying so.
const TAKEN={NOT_ISO20022:'not an ISO 20022 message',SCHEMA:'it does not pass its official schema',HEADER:'its header names other banks or another message',
 OTHER_EVENT:'another event than INIT, HBT or END',BATCH:'more than one credit transfer in one message'};
const untaken=message=>message.error==='NOT_SUPPORTED'?'a '+message.type+' message is not taken on this connection':TAKEN[message.error]||message.error||'';
// The connector types the bank registers (Administration, "Add bank connector"); the bank owner: "Peer server is only our form or
// connection IP-IP, API, ISO20022".
export const PROTOCOLS=Object.freeze({IP_TO_IP:'IP-to-IP',BANK_API:'API',SWIFT_ISO20022:'ISO 20022'});
export const peerLabel=peer=>[peer.name,peer.address,peer.peerBic].filter(Boolean).join(' · ');
// A peer server selector shows the three types, each with the peer servers registered for it or none (the bank owner: "Peer service
// selector is missing IP to IP, API, ISO20022"). The one chosen stays chosen while it is listed; with none registered at all the
// selector reads "None registered".
export function paintPeerChoice(select,peers,label){
 const doc=select.ownerDocument,was=select.value;
 const item=(value,text,disabled=false)=>{const option=doc.createElement('option');option.value=value;option.textContent=text;option.disabled=disabled;return option;};
 select.replaceChildren(...Object.entries(PROTOCOLS).map(([protocol,name])=>{
  const group=doc.createElement('optgroup'),own=peers.filter(peer=>peer.protocol===protocol);group.label=name;
  group.append(...(own.length?own.map(peer=>item(peer.profileId,label(peer))):[item('','None registered',true)]));
  return group;
 }));
 if(!peers.length)select.value='';else if(peers.some(peer=>peer.profileId===was))select.value=was;
}
// The stream is looked at again every few seconds while it is shown: another operator's messages come in too.
const LOOK=5;

const clock=iso=>{const date=new Date(iso);return Number.isNaN(date.getTime())?'':date.toISOString().slice(0,19).replace('T',' ')+' UTC';};
const failure=code=>{const http=/^BANK_HTTP_(\d{3})$/.exec(code||'');return http?'the peer server answered HTTP '+http[1]:ERRORS[code]?ERRORS[code]+' ('+code+')':code||'';};
const duration=seconds=>[Math.floor(seconds/3600),Math.floor(seconds%3600/60),Math.floor(seconds%60)].map(part=>String(part).padStart(2,'0')).join(':');
// "Only European form must be accepted in all the banking": an amount in the stream's words, kept as the bank wrote it ("500.00 EUR"),
// is shown 500,00 EUR.
const shown=text=>String(text).replace(/(^|[\s+])(\d+(?:\.\d+)?)(?= [A-Z]{3}\b)/g,(_,before,figure)=>before+european(figure));
export function streamLine(message){
 const when='['+clock(message.at)+']',text=message.text?['·',shown(message.text)]:[],seq='(Seq #'+String(message.sequence).padStart(6,'0')+')';
 // What the bank sent: its own message, or its answer to a peer's message - the same event, a refusal with its reason, or a
 // transfer's status (pacs.002: ACSC, or RJCT with its reason code).
 // A credit transfer the bank sent (Screen B's Cash Wire) as the specification's terminal writes it: "IP pacs.008 SENT"; a Debit
 // (Screen 1) as "IP pacs.003 SENT".
 if(message.direction==='OUT'){
  const answer=Boolean(message.answerTo),refusal=message.type==='admi.002.001.01',status=message.type==='pacs.002.001.10',transfer=message.type==='pacs.008.001.08';
  return ['>>>',when,...(answer?['ANSWER']:[]),refusal?'REJECT':status?['pacs.002',message.event,...message.parameters.slice(1)].join(' '):transfer?'IP pacs.008':
   message.type==='pacs.003.001.08'?'IP pacs.003':EVENTS[message.event]||message.event,
   SENT[message.status]||message.status,seq,
   ...(message.status==='FAILED'?['·',failure(message.error)]:[]),...(message.status==='DELIVERED'&&!answer&&!message.answered?['· no answer message']:[]),
   ...(refusal?['·',message.event]:[]),...text].join(' ');
 }
 // A peer's own message on the listening port: a session event, or a credit transfer as the specification's stream writes it,
 // "RECEIVED <amount> -> <settlement>".
 if(!message.answerTo)return message.status==='RECEIVED'?['<<<',when,'PEER',...(message.type==='pacs.008.001.08'?['pacs.008']:[EVENTS[message.event]||message.event,'RECEIVED']),seq,...text].join(' ')
  :['<<<',when,'PEER MESSAGE NOT READ',seq,'·',untaken(message)].join(' ');
 // The peer's status of a transfer the bank sent: settled, refused with its reason, or another status (pacs.002).
 if(message.type==='pacs.002.001.10'&&message.status==='ACK')return ['<<<',when,'PEER pacs.002',message.event,...message.parameters.slice(1),...text].join(' ');
 // What the peer said: its event, or its refusal with the message it names. Said, but not of the message sent, it does not count.
 const said=message.type==='admi.002.001.01'?[message.type,message.event,...text,...(message.parameters[0]?['(ref '+message.parameters[0]+')']:[])]
  :[message.type,[message.event,...message.parameters].join(' '),...text];
 if(message.status==='ACK')return ['<<<',when,'PEER_ACK:',...said].join(' ');
 if(message.status==='NAK')return ['<<<',when,'PEER_NAK:',...said].join(' ');
 if(message.event)return ['<<<',when,'PEER_OTHER:',...said,'·',REASONS[message.error]||message.error||''].join(' ');
 return ['<<<',when,'PEER ANSWER NOT READ:',REASONS[message.error]||message.error||''].join(' ');
}
// The message each event starts with, for the chosen peer, as the specification writes it; changed by hand, it stays as written.
const suggestion=(event,peer)=>!peer?'':{INIT:'HELLO '+peer.name+' // SESSION INIT '+peer.localBic+' -> '+(peer.peerBic||peer.name)+' // READY FOR MANUAL PACS.008 DISPATCH',
 HEARTBEAT:'HEARTBEAT '+peer.localBic+' -> '+(peer.peerBic||peer.name),END:'END OF SESSION '+peer.localBic+' -> '+(peer.peerBic||peer.name)}[event]||'';

// onChosen: the Peer Server chosen, whenever it changes - Screen 1's Transact goes to it (fin-composer.mjs).
export function createFinPeer({root=document,request,view=root.defaultView||globalThis,onRegistered=()=>{},onChosen=()=>{}}){
 const panel=root.querySelector('[data-fin-peer]');if(!panel)return null;
 const $=selector=>panel.querySelector(selector);
 const server=$('[data-fin-peer-server]'),node=$('[data-fin-peer-node]'),text=$('[data-fin-peer-text]'),event=$('[data-fin-peer-event]');
 const button=$('[data-fin-peer-send]'),stream=$('[data-fin-peer-stream]'),link=$('[data-fin-peer-link]'),problem=$('[data-fin-peer-problem]');
 const listenTime=$('[data-fin-listen-time]'),listenButton=$('[data-fin-listen]'),listenState=$('[data-fin-listen-state]');
 const addresses=$('[data-fin-peer-addresses]'),addressInput=$('[data-fin-peer-address]'),addressButton=$('[data-fin-peer-address-add]');
 let peers=[],current=null,suggested='',busy=false,shown='',timer=null,ticks=0,up=0,fetched=0,looks=0,listener=null,listenedAt=0,listenBusy=false,listenLooks=0;
 const chosen=()=>peers.find(peer=>peer.profileId===server.value)||null;
 function say(message){problem.textContent=message||'';problem.hidden=!message;}
 function suggest(){const next=suggestion(event.value,chosen());if(!text.value.trim()||text.value===suggested)text.value=next;suggested=next;}
 function paintLink(){
  const state=current?.link?.state||'NOT_CONNECTED',parts=['Peer link: '+(LINKS[state]||state)];
  if(state==='READY')parts.push('up '+duration(up+(Date.now()-fetched)/1000));
  if(current?.link?.lastAnswerAt)parts.push('last answer '+clock(current.link.lastAnswerAt));
  if(state==='NOT_CONNECTED'&&current?.link?.error)parts.push(failure(current.link.error));
  link.dataset.state=state;link.textContent=parts.join(' · ');
 }
 // The newest at the foot, as a terminal writes; one reading back up keeps their place.
 // The stream is printed whole as the black protocol proof (the Protocol (PDF) button); per-message PDF buttons were removed (the
 // bank owner: "Remove all these pdf buttons except one printing the Black screen protokoll").
 function paintStream(messages){
  const key=JSON.stringify(messages);if(key===shown)return;shown=key;
  const foot=stream.scrollTop+stream.clientHeight>=stream.scrollHeight-4;
  // The bank owner: "Remove the duplicated text that has been created by non functional system" - the same message in a row (a
  // resend by mistake or a bad connection) is shown once, with how many times it repeated.
  const rows=[];
  for(const message of messages){
   const sig=[message.direction,message.type,message.event,message.status,message.answerTo||'',message.error||'',message.text||''].join('|');
   const last=rows[rows.length-1];
   if(last&&last.sig===sig){last.count++;last.message=message;}else rows.push({sig,count:1,message});
  }
  stream.replaceChildren(...rows.map(({message,count})=>{const item=root.createElement('li');item.dataset.direction=String(message.direction).toLowerCase();
   item.dataset.status=String(message.status).toLowerCase();item.textContent=streamLine(message)+(count>1?' x'+count:'');return item;}));
  if(foot)stream.scrollTop=stream.scrollHeight;
 }
 function take(result){
  current=result;fetched=Date.now();
  const since=Date.parse(result?.link?.since),now=Date.parse(result?.link?.now);up=Number.isFinite(since)&&Number.isFinite(now)?Math.max(0,(now-since)/1000):0;
  paintStream(Array.isArray(result?.messages)?result.messages:[]);paintLink();
 }
 async function look(){
  const profileId=server.value,at=++looks;
  if(!profileId){current=null;paintStream([]);paintLink();return;}
  let result;try{result=await request('GET','/api/fin-terminal/peers/'+encodeURIComponent(profileId)+'/messages');}catch{return;}
  if(at===looks&&profileId===server.value)take(result);
 }
 function paintPeers(){paintPeerChoice(server,peers,peerLabel);node.textContent=chosen()?.name||'—';paintSend();paintAddresses();onChosen(chosen());}
 // A button pressed shows it is pressed until what it started is done (the bank owner: "all buttons must be interactive, showing
 // that they are pressed"; fin-terminal.css).
 async function pressing(pressed,work){pressed.setAttribute('aria-busy','true');try{return await work();}finally{pressed.removeAttribute('aria-busy');}}
 // Nothing goes out while the listening port is open (the bank owner: "not both working at the same time").
 const listening=()=>listener?.open===true;
 function paintSend(){button.disabled=busy||!peers.length;}
 // The listening port: closed, or open until its end with the time left - and whether the bank's server really listens.
 function paintListener(){
  const port=listener?.port?' '+listener.port:'',left=listening()?Math.max(0,(Date.parse(listener.until)-Date.parse(listener.now))/1000-(Date.now()-listenedAt)/1000):0;
  listenButton.textContent=(listening()?'Close Port':'Open Port')+port;listenButton.disabled=listenBusy||!listener;listenTime.disabled=listenBusy||listening();
  listenState.dataset.state=!listening()?'CLOSED':listener.listening?'LISTENING':'NOT_LISTENING';
  listenState.textContent=!listening()?'Port'+port+' closed':listener.listening?'Listening on port'+port+' until '+clock(listener.until)+' · '+duration(left)+' left'
   :'Port'+port+' open until '+clock(listener.until)+' · not listening: '+failure(listener.error);
  // The bank owner, with the peer bank on port 8443: the address the bank saw for the last connection, and what became of it.
  const last=Array.isArray(listener?.recent)?listener.recent[0]:null;if(last&&listening())listenState.textContent+=' · last: '+clock(last.at)+' '+last.address+' '+last.outcome+(last.detail?' ('+last.detail+')':'');
  paintSend();
  if(listening()&&left<=0)void lookListener();
 }
 function takeListener(status){if(status&&typeof status==='object'){listener=status;listenedAt=Date.now();}paintListener();}
 async function lookListener(){
  const at=++listenLooks;let status;try{status=await request('GET','/api/fin-terminal/listener');}catch{return;}
  if(at===listenLooks)takeListener(status);
 }
 async function listen(){
  if(listenBusy||!listener)return;
  listenBusy=true;paintListener();say('');listenButton.setAttribute('aria-busy','true');
  try{const status=await request('POST','/api/fin-terminal/listener',listening()?{open:false}:{open:true,minutes:Number(listenTime.value)});listenLooks++;takeListener(status);}
  catch(error){say(error?.message||'This action could not be completed.');}
  finally{listenBusy=false;listenButton.removeAttribute('aria-busy');paintListener();}
 }
 // The chosen peer's whitelisted IP addresses: added and taken off here.
 function paintAddresses(){
  const peer=chosen(),list=Array.isArray(peer?.addresses)?peer.addresses:[];
  addresses.replaceChildren(...list.map(address=>{
   const item=root.createElement('li'),shown=root.createElement('span'),remove=root.createElement('button');
   shown.className='fin-code';shown.textContent=address;remove.type='button';remove.textContent='×';remove.title='Remove';remove.setAttribute('aria-label','Remove '+address);
   remove.addEventListener('click',()=>void pressing(remove,()=>whitelist(address,true)));item.append(shown,remove);return item;
  }));
  addressInput.disabled=addressButton.disabled=!peer;
 }
 async function whitelist(address,remove=false){
  const profileId=server.value;if(!profileId||!address.trim())return;
  say('');addressInput.removeAttribute('aria-invalid');
  try{
   const result=await request('POST','/api/fin-terminal/peers/'+encodeURIComponent(profileId)+'/addresses'+(remove?'/remove':''),{address});
   const peer=peers.find(item=>item.profileId===profileId);if(peer&&Array.isArray(result?.addresses))peer.addresses=result.addresses;
   if(!remove)addressInput.value='';paintAddresses();
  }catch(error){say(error?.message||'This action could not be completed.');if(!remove)addressInput.setAttribute('aria-invalid','true');}
 }
 async function send(){
  const profileId=server.value;if(busy||!profileId)return;
  busy=true;button.disabled=true;say('');button.setAttribute('aria-busy','true');
  try{const result=await request('POST','/api/fin-terminal/peers/'+encodeURIComponent(profileId)+'/messages',{event:event.value,text:text.value});looks++;if(profileId===server.value)take(result);}
  catch(error){say(error?.message||'This action could not be completed.');}
  finally{busy=false;button.removeAttribute('aria-busy');paintSend();}
 }
 // The uptime counts on each second while the session is ready; the stream is looked at again while the screen is shown.
 function tick(){
  ticks++;if(current?.link?.state==='READY')paintLink();if(listening())paintListener();
  if(ticks%LOOK===0&&!busy&&!panel.closest('[hidden]')&&root.visibilityState!=='hidden'){void look();if(!listenBusy)void lookListener();}
 }
 // Another peer: its own stream and link only, never the former peer's while its own are on their way.
 function chose(){node.textContent=chosen()?.name||'—';say('');suggest();paintAddresses();current=null;paintStream([]);paintLink();onChosen(chosen());void look();}
 server.addEventListener('change',chose);
 // The register of a peer server, in its popup (the bank owner: "+IP register ... The register is in a popup with IP and Bank name
 // and login details ... the data gets stored in a drop down for reuse"): its bank, BIC, type, address and login - a certificate
 // login, or a user name and password (the bank owner chose "Both") - go to the bank, the login on to Azure Key Vault only
 // (src/fin-peer.mjs, register). Registered, the server is chosen here and offered on Screen B too. What was written in the popup
 // is emptied whenever it closes: a login is never kept in the page.
 const dialog=root.querySelector('[data-fin-peer-register]'),opener=$('[data-fin-peer-register-open]');
 if(dialog&&opener){
  const field=name=>dialog.querySelector('[data-fin-peer-register-field="'+name+'"]'),fields=[...dialog.querySelectorAll('[data-fin-peer-register-field]')];
  const logins=[...dialog.querySelectorAll('[data-fin-peer-register-login]')],problemLine=dialog.querySelector('[data-fin-peer-register-problem]'),save=dialog.querySelector('[data-fin-peer-register-save]');
  const showLogin=()=>{for(const part of logins)part.hidden=part.dataset.finPeerRegisterLogin!==field('kind').value;};
  const tell=(message,name)=>{problemLine.textContent=message||'';problemLine.hidden=!message;for(const input of fields)if(name&&input===field(name))input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');};
  const empty=()=>{for(const input of fields)if(input.tagName!=='SELECT')input.value='';tell('');};
  opener.addEventListener('click',()=>{empty();showLogin();showBankDialog(dialog);field('name').focus();});
  field('kind').addEventListener('change',showLogin);
  dialog.querySelector('[data-fin-peer-register-cancel]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',empty);
  dialog.querySelector('[data-fin-peer-register-form]').addEventListener('submit',async submitted=>{
   submitted.preventDefault();if(save.disabled)return;
   const value=name=>field(name).value,kind=value('kind');
   const body={name:value('name'),protocol:value('protocol'),bic:value('bic'),address:value('address'),
    login:kind==='none'?{kind,ca:value('ca')}:kind==='password'?{kind,user:value('user'),password:value('password'),ca:value('ca')}:{kind,ca:value('ca'),cert:value('cert'),key:value('key'),secret:value('secret')}};
   save.disabled=true;save.setAttribute('aria-busy','true');tell('');
   try{
    const result=await request('POST','/api/fin-terminal/peers',body);
    if(Array.isArray(result?.peers))peers=result.peers;
    dialog.close();paintPeers();server.value=result?.profileId||server.value;chose();onRegistered(peers);
   }catch(error){tell(error?.message||'This action could not be completed.',{login:'kind'}[error?.field]||error?.field);}
   finally{save.disabled=false;save.removeAttribute('aria-busy');}
  });
 }
 event.addEventListener('change',suggest);
 button.addEventListener('click',()=>void send());
 listenButton.addEventListener('click',()=>void listen());
 // The bank owner: "The page must have a refresh" - the stream and the peer link read again at once.
 $('[data-fin-peer-refresh]')?.addEventListener('click',()=>{void look();if(!listenBusy)void lookListener();});
 // The whole interbank session with the chosen peer as a black terminal proof PDF (src/fin-print.mjs) - always available.
 $('[data-fin-peer-protocol]')?.addEventListener('click',async()=>{
  if(!server.value){say('Choose a peer server first.');return;}
  try{
   const response=await view.fetch('/api/fin-terminal/peers/'+encodeURIComponent(server.value)+'/protocol',{credentials:'same-origin',cache:'no-store'});
   if(!response.ok)throw new Error('PROTOCOL');
   // The proof opens in its own free-floating window with a print option, not as a download (the bank owner: "convert into free
   // floating popup window without address bar ... here must be the print option").
   await openPdfWindow(root,await response.blob(),{title:'Interbank session protocol'});
  }catch{say('The protocol proof could not be made.');}
 });
 addressButton.addEventListener('click',()=>void pressing(addressButton,()=>whitelist(addressInput.value)));
 addressInput.addEventListener('keydown',keyed=>{if(keyed.key==='Enter'){keyed.preventDefault();void whitelist(addressInput.value);}});
 async function start(){
  let listed;try{listed=(await request('GET','/api/fin-terminal/peers'))?.peers;}catch{listed=null;}
  peers=Array.isArray(listed)?listed:[];paintPeers();suggest();paintLink();await lookListener();await look();
  if(timer===null)timer=view.setInterval(tick,1000);
 }
 function clear(){server.value='';node.textContent='—';say('');suggested='';text.value='';current=null;paintStream([]);paintLink();paintAddresses();onChosen(null);}
 return {start,look,clear,stop(){view.clearInterval(timer);timer=null;}};
}
