import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import https from 'node:https';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import ssh2 from 'ssh2';
import {probePeer,sendPeerMessage,frame} from '../src/payment-transport.mjs';

// The bank owner: "when there is a IP address then the system must find the way supporting the connection" - "Yes SSH": the peer's
// address is tried as it answers - SSH (SFTP), TLS or HTTPS, or plain IP.
const {Server,utils:{sftp:{STATUS_CODE}}}=ssh2;
const MESSAGE='<?xml version="1.0" encoding="UTF-8"?><Envelope><AppHdr><BizMsgIdr>FT20261201100000AUTO</BizMsgIdr></AppHdr></Envelope>';
let plain,secure,ssh,cert,dir;const plainFrames=[],posted=[],files=new Map();
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const at=(server,scheme)=>({endpoint_url:scheme+'://127.0.0.1:'+server.address().port});

before(async()=>{
 dir=await mkdtemp(join(tmpdir(),'fin-auto-'));
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1',
  '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
 cert=await readFile(join(dir,'cert.pem'),'utf8');const key=await readFile(join(dir,'key.pem'),'utf8');
 // A plain IP peer: frames without TLS; a TLS hello is not its language.
 plain=net.createServer(socket=>{let data=Buffer.alloc(0);socket.on('error',()=>{});socket.on('data',chunk=>{
  data=Buffer.concat([data,chunk]);if(data[0]===0x16)return socket.destroy();
  if(data.length>=2&&data.length>=data.readUInt16BE()+2){plainFrames.push(data.subarray(2).toString('utf8'));socket.end(frame('<ack/>'));}});});
 // An HTTPS server.
 secure=https.createServer({cert,key},(request,response)=>{const parts=[];request.on('data',part=>parts.push(part));request.on('end',()=>{
  posted.push([request.method,request.url,Buffer.concat(parts).toString('utf8')]);response.end('<ack/>');});});
 // An SSH server taking a file over SFTP with the user name and password the peer gave.
 const hostKey=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'pem'},publicKeyEncoding:{type:'pkcs1',format:'pem'}}).privateKey;
 ssh=new Server({hostKeys:[hostKey]},client=>{
  client.on('error',()=>{});
  client.on('authentication',context=>context.method==='password'&&context.username==='example-user'&&context.password==='example-pass'?context.accept():context.reject(['password']));
  client.on('ready',()=>client.on('session',accept=>accept().on('sftp',acceptSftp=>{
   const sftp=acceptSftp();let open=null;
   sftp.on('OPEN',(id,filename)=>{open={filename,data:[]};sftp.handle(id,Buffer.from([0,0,0,1]));});
   sftp.on('WRITE',(id,handle,offset,data)=>{open.data.push(Buffer.from(data));sftp.status(id,STATUS_CODE.OK);});
   for(const request of ['FSETSTAT','SETSTAT'])sftp.on(request,id=>sftp.status(id,STATUS_CODE.OK));
   sftp.on('CLOSE',id=>{files.set(open.filename,Buffer.concat(open.data).toString('utf8'));sftp.status(id,STATUS_CODE.OK);});
  })));
 });
 await Promise.all([listen(plain),listen(secure),listen(ssh)]);
});
after(async()=>{for(const server of [plain,secure,ssh])await new Promise(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});});

test('a peer\'s address is known by how it answers: SSH speaks first, TLS answers a TLS hello, anything else is plain IP',async()=>{
 const closed=net.createServer();const port=await listen(closed);await new Promise(resolve=>closed.close(resolve));
 assert.deepEqual(await Promise.all([plain,secure,ssh].map(server=>probePeer('127.0.0.1',server.address().port))),['PLAIN','TLS','SSH']);
 assert.equal(await probePeer('127.0.0.1',port),'UNREACHABLE');
});

test('plain IP for a peer registered without a certificate; never for one whose issuer is known',async()=>{
 assert.equal(await sendPeerMessage(at(plain,'tls'),MESSAGE,{kind:'none'}),'<ack/>');
 assert.deepEqual(plainFrames,[MESSAGE]);
 await assert.rejects(sendPeerMessage(at(plain,'tls'),MESSAGE,{kind:'none',ca:cert}));
 assert.deepEqual(plainFrames,[MESSAGE]);
});

test('an HTTPS server registered as IP-to-IP is reached again over HTTPS, the message posted once',async()=>{
 assert.equal(await sendPeerMessage(at(secure,'tls'),MESSAGE,{kind:'none',ca:cert}),'<ack/>');
 assert.deepEqual(posted,[['POST','/',MESSAGE]]);
});

test('an SSH server gets the message as a file over SFTP, named by its business message id, with the peer\'s login',async()=>{
 assert.equal(await sendPeerMessage(at(ssh,'tls'),MESSAGE,{kind:'password',user:'example-user',password:'example-pass'}),null);
 assert.deepEqual([...files],[['FT20261201100000AUTO.xml',MESSAGE]]);
 await assert.rejects(sendPeerMessage(at(ssh,'tls'),MESSAGE,{kind:'password',user:'example-user',password:'wrong'}));
});
