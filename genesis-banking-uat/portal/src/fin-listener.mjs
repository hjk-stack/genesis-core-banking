import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import {Duplex} from 'node:stream';
import {X509Certificate,createPrivateKey} from 'node:crypto';
import ssh2 from 'ssh2';
import {fault} from './core.mjs';
import {frame} from './payment-transport.mjs';
import {plainAddress,diagnostic,underConnectorLock} from './fin-peer.mjs';

// FinTerminal step 5, the connector's listening port. Requested by the bank owner: "the connecter must be ready for connect to real
// servers and banks in listening with an time selector keeping port open for white listed IPs or I can connect to servers that
// have our IP white listed", and "The listening port should be same just not both working at the same time". The port (8443, as
// in the owner's specification) opens for a chosen time and closes by itself at its end. Only the IP addresses whitelisted for a
// peer bank get through - however they come (the bank owner: "You dont know what 1000 banks in the world using All message type
// must be accepted"): TLS of any version, plain IP, SSH (SFTP) or HTTP and HTTPS, each message framed as the peer frames it; a
// peer with its own issuer is known by a certificate that issuer signed. A peer's message is answered (src/fin-peer.mjs). While the
// port is open the terminal does not connect out.
export const LISTEN_PORT=8443,LISTEN_MINUTES=Object.freeze([15,60,480]);
// The bank's own certificate on the port, kept in Azure (Key Vault) like the connectors' own - a certificate and its key that make
// a TLS context together (review finding: a broken one must not leave the port open and silent).
export function listenerCredentials(env=process.env){
 let credentials;try{credentials=JSON.parse(env.AVIS_CONNECTOR_LISTENER);}catch{fault('LISTENER_CONFIGURATION',null,503);}
 if(typeof credentials?.cert!=='string'||typeof credentials?.key!=='string')fault('LISTENER_CONFIGURATION',null,503);
 try{tls.createSecureContext({cert:credentials.cert,key:credentials.key});}catch{fault('LISTENER_CONFIGURATION',null,503);}
 return credentials;
}
// The whitelisted addresses of the bank's connectors to peer banks (src/fin-peer.mjs, PEERS), enabled - one registered with a
// NOSTRO before, while that NOSTRO is active.
const PEER_ADDRESSES=`SELECT host(w.address) AS address,p.profile_id,c.credential_reference
 FROM avis_core_v2.fin_terminal_peer_addresses w JOIN avis_core_v2.bank_connector_profiles p USING(profile_id)
 JOIN avis_core_v2.platform_connectors c ON c.connector_code=p.profile_id LEFT JOIN avis_core_v2.external_cash_accounts a ON a.cash_account_id=p.cash_account_id
 WHERE p.protocol IN ('IP_TO_IP','BANK_API','SWIFT_ISO20022') AND c.is_enabled AND (p.cash_account_id IS NULL OR a.is_active)`;
// A peer told by the BIC its message comes from (head.001 Fr) - its own first, then one of the same bank. The bank owner, after a peer
// bank's messages landed with another peer: Azure's front door hides every caller's address.
const PEER_BY_BIC=`SELECT p.profile_id,c.credential_reference FROM avis_core_v2.bank_connector_profiles p
 JOIN avis_core_v2.platform_connectors c ON c.connector_code=p.profile_id LEFT JOIN avis_core_v2.external_cash_accounts a ON a.cash_account_id=p.cash_account_id
 WHERE p.protocol IN ('IP_TO_IP','BANK_API','SWIFT_ISO20022') AND c.is_enabled AND (p.cash_account_id IS NULL OR a.is_active)
  AND left(upper(p.peer_bic),8)=left($1,8) ORDER BY upper(p.peer_bic)=$1 DESC,p.profile_id`;
const FROM_BIC=/<Fr>[\s\S]*?<BICFI>\s*([A-Z0-9]{8}(?:[A-Z0-9]{3})?)\s*<\/BICFI>/i;
// How long a session message sent over a peer's own connection waits for its answer.
const ANSWER_WAIT=30000;
// The bank owner, after a peer bank whose address is whitelisted was closed on port 8443 with no trace ("Go", 2 December): each
// connection the port sees is kept - when, the address the bank saw, and whether it was let in, refused, or broke off in TLS -
// the last ones shown with the port (fin-peer.mjs). The same address and outcome once in ten seconds; the newest 500 are kept.
const RECENT='SELECT seen_at,address,outcome,detail FROM avis_core_v2.fin_terminal_listener_connections ORDER BY connection_id DESC LIMIT 5';
const NOTE_EVERY=10000,NOTES_KEPT=500;
const WINDOW='SELECT now() AS now,l.open_until,l.changed_at FROM (SELECT 1) one LEFT JOIN avis_core_v2.fin_terminal_listener l ON l.listener_id=1';
// A session message on its way out (finished within the transport's 15 seconds; one older never finished).
const SENDING=`SELECT 1 FROM avis_core_v2.fin_terminal_peer_messages WHERE direction='OUT' AND answer_to IS NULL AND status='SENDING'
 AND updated_at>=now()-interval '1 minute' LIMIT 1`;
const certificates=bundle=>(String(bundle||'').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)||[])
 .filter(pem=>{try{new X509Certificate(pem);return true;}catch{return false;}});
// The certificate a peer showed comes from that peer's own issuer: a certificate of its chain is one the peer's credentials name,
// or is signed by one.
function issuedBy(socket,bundle){
 const issuers=certificates(bundle).flatMap(pem=>{try{return [new X509Certificate(pem)];}catch{return [];}}),chain=[];
 for(let cert=socket.getPeerCertificate(true),seen=new Set();cert?.raw&&!seen.has(cert.fingerprint256);cert=cert.issuerCertificate){seen.add(cert.fingerprint256);chain.push(new X509Certificate(cert.raw));}
 return chain.some(cert=>issuers.some(issuer=>cert.fingerprint256===issuer.fingerprint256||(cert.checkIssued(issuer)&&cert.verify(issuer.publicKey))));
}
// Every TLS version a bank may still use, with the ciphers that go with it.
const TLS_ANY=Object.freeze({minVersion:'TLSv1',ciphers:'DEFAULT:@SECLEVEL=0'});
const HTTP_REQUEST=/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /;
// A message as it is: XML (after a byte order mark or spaces) or a SWIFT FIN block.
const MESSAGE_START=/^\uFEFF?\s*(<[?!A-Za-z]|\{[1-5]:)/;
const opens=byte=>[0x3C,0x7B,0xEF,0x20,0x09,0x0A,0x0D].includes(byte);
// How a peer frames its messages, told by the first bytes: four bytes of length, two (the payment server's own), or none - the
// message as it is; null while too few bytes came to tell.
function framing(data,ended){
 if(data.length<5&&!ended)return null;
 if(data.length>4&&data[0]===0&&data[1]===0)return 4;
 const whole=data.length>=2&&data.readUInt16BE()+2===data.length,two=whole||data.length>=3&&opens(data[2]);
 if(MESSAGE_START.test(data.subarray(0,16).toString('utf8'))&&!whole)return 0;
 return two||data[0]<0x09?2:0;
}
const framed=(text,size)=>{
 if(size===2)return frame(text);
 const body=Buffer.from(text,'utf8');if(!size)return body;
 const head=Buffer.alloc(4);head.writeUInt32BE(body.length);return Buffer.concat([head,body]);
};
// The bank's own listening key as SSH's host key: one key on the port, however the peer comes.
function sshHostKey(pem){
 const key=createPrivateKey(pem);
 return key.asymmetricKeyType==='rsa'?key.export({type:'pkcs1',format:'pem'}):key.asymmetricKeyType==='ec'?key.export({type:'sec1',format:'pem'}):null;
}
// The first bytes a connection sent, given back to whatever reads it next over a stream of its own: no reader takes the
// connection's bytes past them.
function replayed(socket,first){
 const stream=new Duplex({read(){socket.resume();},write(data,encoding,done){socket.write(data,encoding,done);},final(done){socket.end();done();},
  destroy(error,done){socket.destroy();done(error);}});
 stream.push(first);
 socket.on('data',data=>{if(!stream.push(data))socket.pause();});
 socket.once('end',()=>stream.push(null));socket.once('close',()=>stream.destroy());
 return stream;
}

export class FinListener{
 // Without a host the port listens on IPv6 and IPv4 alike, or on IPv4 alone where the machine has no IPv6 (review finding: a
 // peer whitelisted by its IPv6 address must get through).
 constructor(pool,peers,{env=process.env,port=Number(env.AVIS_FIN_LISTENER_PORT)||LISTEN_PORT,host=null,credentials=peers.credentials,poll=15000}={}){
  Object.assign(this,{pool,peers,env,port,host,credentials,poll});
  this.server=null;this.context=null;this.web=null;this.ssh=null;this.sockets=new Set();this.allowed=new Set();this.issuers=[];this.failure=null;this.queue=Promise.resolve();this.timer=null;this.watcher=null;this.stopped=false;
  this.noted=new Map();this.notes=0;this.links=new Set();peers.listener=this;
 }
 #administrator(actor){if(!actor?.admin)fault('FORBIDDEN',null,403);}
 #note(address,outcome,detail=null){
  const key=outcome+' '+address,at=Date.now();if(at-(this.noted.get(key)||0)<NOTE_EVERY)return;this.noted.set(key,at);
  if(this.noted.size>1000)this.noted.clear();
  void this.pool.query('INSERT INTO avis_core_v2.fin_terminal_listener_connections(address,outcome,detail) VALUES($1,$2,$3)',
   [String(address||'unknown').slice(0,64),outcome,detail?String(detail).slice(0,80):null])
   .then(()=>++this.notes%50?null:this.pool.query(`DELETE FROM avis_core_v2.fin_terminal_listener_connections WHERE connection_id<=
    (SELECT connection_id FROM avis_core_v2.fin_terminal_listener_connections ORDER BY connection_id DESC OFFSET ${NOTES_KEPT} LIMIT 1)`))
   .catch(()=>{});
 }
 async #window(){const row=(await this.pool.query(WINDOW)).rows[0];return {now:new Date(row.now),until:row.open_until?new Date(row.open_until):null,since:row.changed_at?new Date(row.changed_at):null,open:Boolean(row.open_until)&&new Date(row.open_until)>new Date(row.now)};}
 async status(actor){
  this.#administrator(actor);
  const window=await this.#window();
  return {open:window.open,until:window.open?window.until.toISOString():null,since:window.open&&window.since?window.since.toISOString():null,now:window.now.toISOString(),port:this.port,
   listening:window.open&&this.server!==null,error:window.open&&!this.server?this.failure:null,
   recent:(await this.pool.query(RECENT)).rows.map(row=>({at:new Date(row.seen_at).toISOString(),address:row.address,outcome:row.outcome,detail:row.detail||null}))};
 }
 // Opened for a chosen time by a bank administrator, with the bank's certificate in place and a peer's address whitelisted.
 async open(actor,body){
  this.#administrator(actor);
  if(!LISTEN_MINUTES.includes(body?.minutes))fault('INVALID_FIELD','minutes');
  listenerCredentials(this.env);
  if(!(await this.pool.query(PEER_ADDRESSES+' LIMIT 1')).rows.length)fault('FIN_LISTENER_NO_PEER','address',409);
  // Never both: a session message on its way keeps the port closed until it has its answer (src/fin-peer.mjs).
  await underConnectorLock(this.pool,async db=>{
   if((await db.query(SENDING)).rows.length)fault('FIN_SENDING',null,409);
   await db.query(`INSERT INTO avis_core_v2.fin_terminal_listener(listener_id,open_until,changed_by) VALUES(1,now()+make_interval(mins=>$1),$2)
    ON CONFLICT(listener_id) DO UPDATE SET open_until=EXCLUDED.open_until,changed_by=EXCLUDED.changed_by,changed_at=now()`,[body.minutes,String(actor.id)]);
  });
  await this.reconcile();
  return this.status(actor);
 }
 async close(actor){
  this.#administrator(actor);
  await this.pool.query(`INSERT INTO avis_core_v2.fin_terminal_listener(listener_id,open_until,changed_by) VALUES(1,NULL,$1)
   ON CONFLICT(listener_id) DO UPDATE SET open_until=NULL,changed_by=EXCLUDED.changed_by,changed_at=now()`,[String(actor.id)]);
  await this.reconcile();
  return this.status(actor);
 }
 // The port follows the window the database keeps, on each of the bank's servers: it opens with the window, and closes when the
 // window is closed or at its end - by itself, at that moment.
 watch(){
  if(!this.watcher){this.watcher=setInterval(()=>void this.reconcile(),this.poll);this.watcher.unref?.();void this.reconcile();}
  return this;
 }
 reconcile(){return this.queue=this.queue.then(()=>this.#reconcile()).catch(()=>{});}
 async #reconcile(){
  if(this.stopped)return;
  const window=await this.#window();
  clearTimeout(this.timer);this.timer=null;
  if(!window.open){if(this.server)await this.#stop();return;}
  await this.#refresh();
  if(!this.server)await this.#start();
  this.timer=setTimeout(()=>void this.reconcile(),Math.min(window.until-window.now+50,2**31-1));this.timer.unref?.();
 }
 // A whitelist changed: who may connect, and with which issuers, is read again; a connection from an address no longer whitelisted
 // ends.
 refresh(){return this.queue=this.queue.then(()=>this.server&&!this.stopped&&this.#refresh()).catch(()=>{});}
 async #refresh(){
  const rows=(await this.pool.query(PEER_ADDRESSES)).rows;
  this.allowed=new Set(rows.map(row=>plainAddress(row.address)));
  this.issuers=[...new Set(rows.flatMap(row=>{try{return certificates(this.credentials(row.credential_reference).ca);}catch{return [];}}))];
  if(this.server){const own=listenerCredentials(this.env);this.context=tls.createSecureContext({cert:own.cert,key:own.key,ca:this.issuers,...TLS_ANY});}
 }
 async #start(){
  let own,server;
  try{own=listenerCredentials(this.env);
   // A peer registered without a login connects without a certificate (the bank owner: "when we are in listening there is no logon
   // Name or passwords"); one registered with its issuer is known by a certificate that issuer signed (#identify).
   this.context=tls.createSecureContext({cert:own.cert,key:own.key,ca:this.issuers,...TLS_ANY});
   this.web=http.createServer((request,response)=>this.#web(request,response));
   try{const hostKey=sshHostKey(own.key);this.ssh=hostKey?new ssh2.Server({hostKeys:[hostKey]},(client,info)=>this.#ssh(client,plainAddress(info.ip))):null;}catch{this.ssh=null;}
   // Every connection is taken while the port is open, and noted with the address the bank saw (#note). The bank owner, after the
   // peer bank was refused because Azure's TCP ingress shows the bank its own front-door address (100.100.0.x) instead of the
   // caller's: "Remove that not authorized blocking".
   server=net.createServer({allowHalfOpen:true},socket=>{
    const seen=plainAddress(socket.remoteAddress);
    this.#note(seen,'ACCEPTED');
    this.sockets.add(socket);socket.once('close',()=>this.sockets.delete(socket));socket.on('error',()=>{});
    socket.setTimeout(120000,()=>socket.destroy());
    this.#sniff(socket,plainAddress(socket.remoteAddress));
   });}
  catch{this.failure='LISTENER_CONFIGURATION';return;}
  let failure=null;
  for(const host of this.host?[this.host]:['::','0.0.0.0']){
   try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(this.port,host,()=>{server.off('error',reject);resolve();});});failure=null;break;}
   catch(error){failure=error;if(!['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(error.code))break;}
  }
  if(failure){this.failure=diagnostic(failure);return;}
  server.on('error',()=>{});
  this.server=server;this.failure=null;
 }
 async #stop(){
  const server=this.server;this.server=null;
  for(const socket of this.sockets)socket.destroy();
  this.sockets.clear();
  await new Promise(resolve=>server.close(()=>resolve()));
 }
 // A connection is told by the first bytes it sends: a TLS handshake, SSH's greeting, an HTTP request, or a message. One that sends
 // nothing first waits for the bank's greeting, as an SSH client may; within TLS, for its message.
 #sniff(socket,address,secure=null){
  const first=chunk=>{
   clearTimeout(quiet);socket.pause();
   const head=chunk.subarray(0,16).toString('latin1');
   if(!secure&&chunk[0]===0x16)return this.#secure(replayed(socket,chunk),address);
   if(!secure&&head.startsWith('SSH-')&&this.ssh){socket.unshift(chunk);return void this.ssh.injectSocket(socket);}
   const stream=replayed(socket,chunk);
   if(HTTP_REQUEST.test(head)){Object.assign(stream,{peerAddress:address,peerSecure:secure});return void this.web.emit('connection',stream);}
   this.#frames(stream,address,secure);
  };
  const quiet=setTimeout(()=>{socket.off('data',first);if(!secure&&this.ssh)this.ssh.injectSocket(socket);else this.#frames(socket,address,secure);},3000);
  socket.once('data',first);
 }
 #secure(stream,address){
  const socket=new tls.TLSSocket(stream,{isServer:true,secureContext:this.context,requestCert:true,rejectUnauthorized:false});
  socket.on('error',error=>{this.#note(address,'TLS_FAILED',error?.code||error?.message);stream.destroy();});
  socket.once('secure',()=>this.#sniff(socket,address,socket));
 }
 // Each message as the peer frames it (framing), answered the same way; one as it is ends where the peer stops sending.
 #frames(stream,address,secure=null){
  let data=Buffer.alloc(0),size=null,quiet=null,ended=false,work=Promise.resolve();
  // The connection, once its peer is known, carries the bank's own session messages too (over); the next message after one is its answer.
  const link={profileId:null,stream,size:()=>size,waiting:null};
  stream.once('close',()=>{this.links.delete(link);link.waiting?.(null);});
  const answer=message=>{
   if(link.waiting){const take=link.waiting;link.waiting=null;return void take(message);}
   work=work.then(async()=>{
   const peer=await this.#identify(address,secure,message);if(!peer)return stream.destroy();
   if(link.profileId!==peer.profile_id){link.profileId=peer.profile_id;this.links.add(link);}
   const {answer,delivered}=await this.peers.receive(peer.profile_id,message);
   if(stream.destroyed)return void await delivered(Object.assign(new Error('PEER_DISCONNECTED'),{code:'PEER_DISCONNECTED'}));
   stream.write(framed(answer,size),error=>void delivered(error).catch(()=>{}));
   if(ended&&!data.length)stream.end();
  }).catch(()=>stream.destroy());};
  const whole=()=>{clearTimeout(quiet);if(!data.length)return;const message=data.toString('utf8');data=Buffer.alloc(0);answer(message);};
  const read=()=>{
   size??=framing(data,ended);
   if(size===null)return;
   if(!size){clearTimeout(quiet);if(ended)return whole();quiet=setTimeout(whole,1000);return;}
   while(data.length>=size){
    const length=size===2?data.readUInt16BE():data.readUInt32BE();
    if(!length)return stream.destroy();
    if(data.length<size+length)break;
    const message=data.subarray(size,size+length).toString('utf8');data=data.subarray(size+length);answer(message);
   }
   if(ended&&!data.length)work=work.then(()=>stream.end());
  };
  stream.on('error',()=>{});
  stream.on('data',chunk=>{data=Buffer.concat([data,chunk]);read();});
  stream.on('end',()=>{ended=true;read();});
 }
 // A message posted over HTTP or HTTPS: its body is the message, the bank's answer the response's.
 #web(request,response){
  const parts=[];request.on('data',part=>parts.push(part));
  request.on('end',async()=>{
   try{
    const message=Buffer.concat(parts).toString('utf8'),{peerAddress,peerSecure}=request.socket;
    const peer=message.trim()?await this.#identify(peerAddress,peerSecure,message):null;
    if(!peer){response.writeHead(message.trim()?403:204);return void response.end();}
    const {answer,delivered}=await this.peers.receive(peer.profile_id,message);
    response.writeHead(200,{'content-type':MESSAGE_START.test(answer)?'application/xml':'text/plain'});
    response.end(answer,()=>void delivered().catch(()=>{}));
   }catch{if(!response.headersSent)response.writeHead(500);response.end();}
  });
 }
 // Over SSH the peer's login is taken as it comes - its address is whitelisted: its message is a file it puts (SFTP), or what it
 // writes on a channel of its own, answered there.
 #ssh(client,address){
  client.on('error',()=>{});
  client.on('authentication',context=>context.accept());
  client.on('ready',()=>client.on('session',accept=>{
   const session=accept();
   session.on('sftp',accept=>this.#sftp(accept(),address));
   for(const kind of ['pty','env','window-change'])session.on(kind,accept=>accept?.());
   for(const kind of ['exec','shell'])session.on(kind,accept=>{
    const channel=accept(),parts=[];let quiet=null;
    const take=()=>{clearTimeout(quiet);const message=Buffer.concat(parts.splice(0)).toString('utf8');
     return message.trim()?this.#take(address,message).then(answer=>{if(answer)channel.write(answer);}).catch(()=>{}):Promise.resolve();};
    channel.on('data',part=>{parts.push(part);clearTimeout(quiet);quiet=setTimeout(take,1000);});
    channel.on('end',()=>void take().finally(()=>{channel.exit?.(0);channel.end();}));
   });
  }));
 }
 // A file put over SFTP is the peer's message, taken once it is closed; the bank's folder takes any name and lists nothing.
 #sftp(sftp,address){
  const {STATUS_CODE}=ssh2.utils.sftp,files=new Map(),folderAttrs={mode:0o40755,uid:0,gid:0,size:0,atime:0,mtime:0};let handles=0;
  const handle=()=>{const value=Buffer.alloc(4);value.writeUInt32BE(++handles);return value;},ok=id=>sftp.status(id,STATUS_CODE.OK);
  const folder=path=>!path||path==='.'||path==='/'||path.endsWith('/')||path.endsWith('/.');
  sftp.on('REALPATH',(id,path)=>sftp.name(id,[{filename:folder(path)?'/':path.startsWith('/')?path:'/'+path,longname:'',attrs:folderAttrs}]));
  for(const kind of ['STAT','LSTAT'])sftp.on(kind,(id,path)=>folder(path)?sftp.attrs(id,folderAttrs):sftp.status(id,STATUS_CODE.NO_SUCH_FILE));
  sftp.on('OPEN',id=>{const value=handle();files.set(value.toString('hex'),[]);sftp.handle(id,value);});
  sftp.on('FSTAT',(id,value)=>sftp.attrs(id,{...folderAttrs,mode:0o100644,size:(files.get(value.toString('hex'))||[]).reduce((sum,part)=>sum+part.length,0)}));
  sftp.on('WRITE',(id,value,offset,data)=>{files.get(value.toString('hex'))?.push(Buffer.from(data));ok(id);});
  sftp.on('READ',id=>sftp.status(id,STATUS_CODE.EOF));
  sftp.on('OPENDIR',id=>sftp.handle(id,handle()));
  sftp.on('READDIR',id=>sftp.status(id,STATUS_CODE.EOF));
  sftp.on('CLOSE',(id,value)=>{const key=value.toString('hex'),parts=files.get(key);files.delete(key);ok(id);
   if(parts?.length)void this.#take(address,Buffer.concat(parts).toString('utf8')).catch(()=>{});});
  for(const kind of ['FSETSTAT','SETSTAT','MKDIR','RMDIR','REMOVE','RENAME'])sftp.on(kind,id=>ok(id));
 }
 async #take(address,message){
  const peer=await this.#identify(address,null,message);if(!peer)return null;
  const {answer,delivered}=await this.peers.receive(peer.profile_id,message);
  await delivered();return answer;
 }
 // The peer whose whitelisted address a connection comes from - or, from an address no peer has (Azure's front door), the peer whose
 // BIC its message comes from, else any peer with a whitelisted address: one with its own issuer when that issuer signed the
 // certificate shown; else one with none; else - every peer is taken (the bank owner) - the first.
 async #identify(address,secure=null,message=''){
  address=plainAddress(address);const bic=FROM_BIC.exec(String(message||''))?.[1]?.toUpperCase();
  let rows=this.allowed.has(address)?(await this.pool.query(PEER_ADDRESSES+' AND host(w.address)=$1 ORDER BY p.profile_id',[address])).rows:[];
  if(!rows.length&&bic)rows=(await this.pool.query(PEER_BY_BIC,[bic])).rows;
  if(!rows.length)rows=(await this.pool.query(PEER_ADDRESSES+' ORDER BY p.profile_id')).rows;
  const known=rows.flatMap(row=>{try{return [{row,ca:this.credentials(row.credential_reference).ca||null}];}catch{return [];}});
  return known.find(item=>item.ca&&secure&&issuedBy(secure,item.ca))?.row||known.find(item=>!item.ca)?.row||rows[0]||null;
 }
 // The bank owner, a peer bank connected to the open port: "The sending messages is blocked". A session message goes to a peer over
 // the connection it holds open to the port, framed as the peer frames its own; the next message on it is its answer.
 holds(profileId){return [...this.links].some(link=>link.profileId===profileId&&!link.stream.destroyed);}
 over(profileId,text,wait=ANSWER_WAIT){
  const failure=code=>Object.assign(new Error(code),{code});
  const link=[...this.links].reverse().find(link=>link.profileId===profileId&&!link.stream.destroyed&&!link.waiting);
  if(!link)return Promise.reject(failure('PEER_DISCONNECTED'));
  return new Promise((resolve,reject)=>{
   let timer=null;
   const take=message=>{clearTimeout(timer);if(message===null)reject(failure('PEER_DISCONNECTED'));else resolve(message);};
   const fail=code=>{clearTimeout(timer);if(link.waiting===take)link.waiting=null;reject(failure(code));};
   timer=setTimeout(()=>fail('PEER_TIMEOUT'),wait);link.waiting=take;
   link.stream.write(framed(text,link.size()),error=>{if(error)fail('PEER_DISCONNECTED');});
  });
 }
 // The port the listener is bound to (a test asks for any free one).
 boundPort(){return this.server?.address()?.port??null;}
 async stop(){
  this.stopped=true;clearInterval(this.watcher);this.watcher=null;clearTimeout(this.timer);this.timer=null;
  await (this.queue=this.queue.then(()=>this.server&&this.#stop()).catch(()=>{}));
 }
}
