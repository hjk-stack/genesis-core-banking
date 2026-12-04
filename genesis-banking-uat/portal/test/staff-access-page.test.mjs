import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startStaffAccessFixture} from './helpers/staff-access-fixture.mjs';

const navigation={accept:'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8','sec-fetch-dest':'document','sec-fetch-mode':'navigate'};
const message='You are not authorized to access this platform.';
let fixture,certificateHeader;
const envNames=['BANK_DESK_MTLS_INGRESS','BANK_DESK_CHANNEL_SECRET','BANK_DESK_ENFORCE'];
const savedEnv=Object.fromEntries(envNames.map(name=>[name,process.env[name]]));
before(async()=>{
 process.env.BANK_DESK_MTLS_INGRESS='azure-container-apps';
 process.env.BANK_DESK_CHANNEL_SECRET='isolated-staff-access-test-channel-secret';
 delete process.env.BANK_DESK_ENFORCE;
 const directory=mkdtempSync(join(tmpdir(),'bank-access-test-'));
 try {
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','1','-subj','/CN=isolated-access-test','-keyout',join(directory,'key'),'-out',join(directory,'cert')],{stdio:'ignore'});
  const pem=readFileSync(join(directory,'cert'),'utf8'),certificate=new X509Certificate(pem);
  certificateHeader='Hash='+certificate.fingerprint256.replaceAll(':','').toLowerCase()+';Cert="'+encodeURIComponent(pem)+'";';
 } finally {rmSync(directory,{recursive:true,force:true});}
 fixture=await startStaffAccessFixture();
});
after(async()=>{
 try {await fixture?.close();} finally {
  for(const name of envNames)if(savedEnv[name]===undefined)delete process.env[name];else process.env[name]=savedEnv[name];
 }
});

// The private bank desk no longer redirects to avis.land: it serves its own sign-in page, and its JSON APIs still answer JSON and
// never the HTML page (the owner: "the bank must have its own login", "The problem is caused from the redirection to Avis.land").
function jsonAnswer(response) {
 assert.match(response.headers['content-type']||'',/^application\/json/);
 assert.ok(!response.body.includes(message),'an API never returns the HTML page');
 assert.match(response.headers['x-request-id']||'',/^[a-f0-9]{16}$/);
 return JSON.parse(response.body);
}
function htmlPage(response) {
 assert.equal(response.status,200);
 assert.match(response.headers['content-type'],/^text\/html/);
 assert.ok(!response.body.includes(message),'the old access-restricted page is gone');
 return response.body;
}

test('the bank serves its own sign-in page, never a redirect to avis.land',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('opening the bank login must make no external request'));
 const response=await fixture.request('/',{headers:navigation});
 const body=htmlPage(response);
 assert.ok(body.includes('id="login-form"'),'the bank shows its own username and password form');
 assert.ok(!body.includes('/access/start'),'no handoff to avis.land');
 assert.equal(fixture.authentications.length,0,'opening the page signs nobody in');
});

test('the sign-in page is served for ordinary and iPad browsers; the SPA module stays a script',async()=>{
 for(const headers of [{accept:'text/html'},{...navigation,accept:'TEXT/HTML; q=0.8'},{...navigation,host:'BANK.AVISPAY.ONLINE:443'}])
  htmlPage(await fixture.request('/',{headers}));
 const script=await fixture.request('/app.mjs',{headers:{accept:'*/*','sec-fetch-dest':'script','sec-fetch-mode':'cors'}});
 assert.equal(script.status,200);assert.match(script.headers['content-type'],/text\/javascript/);
});

test('the FinTerminal page is served too, with no device handoff; its API still needs a session',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('opening the FinTerminal must make no external request'));
 const body=htmlPage(await fixture.request('/fin-terminal',{headers:navigation}));
 assert.ok(!body.includes('/access/start'));
 const accounts=await fixture.request('/api/fin-terminal/accounts',{headers:navigation});
 assert.equal(accounts.status,401);jsonAnswer(accounts);
});

test('APIs answer JSON, never the HTML page, and a session is required',async()=>{
 const session=await fixture.request('/api/session',{headers:navigation});
 assert.equal(session.status,401);assert.equal(jsonAnswer(session).code,'UNAUTHORIZED');
 // A POST to a non-API path is a plain JSON not-found, not the sign-in document.
 const post=await fixture.request('/',{method:'POST',headers:navigation});
 assert.match(post.headers['content-type'],/^application\/json/);
 assert.ok(!post.body.includes(message));
});

test('health remains public JSON on every host',async()=>{
 for(const host of ['bank.avispay.online','public-bank.invalid']){
  const response=await fixture.request('/healthz',{headers:{...navigation,host}});
  assert.equal(response.status,200);assert.match(response.headers['content-type'],/^application\/json/);
  assert.deepEqual(JSON.parse(response.body),{status:'ok',release:'staff-access-fixture'});
 }
 const ready=await fixture.request('/readyz',{headers:{...navigation,host:'public-bank.invalid'}});
 assert.equal(ready.status,200);assert.deepEqual(JSON.parse(ready.body),{status:'ready',release:'staff-access-fixture'});
});

test('other hosts keep the original interface and ignore a forwarded staff hostname',async()=>{
 for(const host of ['public-bank.invalid','avispay.online','bank.avispay.online.invalid','bank.avispay.online:8443']){
  const response=await fixture.request('/',{headers:{...navigation,host,'x-forwarded-host':'bank.avispay.online'}});
  assert.equal(response.status,200);assert.match(response.headers['content-type'],/^text\/html/);
  assert.ok(!response.body.includes(message));
  assert.match(response.headers['content-security-policy'],/style-src 'self'/);
 }
 const session=await fixture.request('/api/session',{headers:{...navigation,host:'public-bank.invalid'}});
 assert.equal(session.status,401);assert.equal(jsonAnswer(session).code,'UNAUTHORIZED');
});

test('a workstation certificate no longer gates the login page: the bank serves its own sign-in regardless',async t=>{
 // The certificate identifies an approved workstation, but the bank's sign-in page is its own now and reaching it needs no
 // avis.land admission. Data still needs a bank sign-in (401 below), so nothing is exposed by serving the page.
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({approved:false})}));
 const page=await fixture.request('/',{headers:{...navigation,'x-forwarded-client-cert':certificateHeader}});
 htmlPage(page);
 assert.ok(page.body.includes('id="login-form"'));
 const session=await fixture.request('/api/session',{headers:{accept:'application/json','x-forwarded-client-cert':certificateHeader}});
 assert.equal(session.status,401);jsonAnswer(session);
 assert.equal(fixture.authentications.length,0);
});
