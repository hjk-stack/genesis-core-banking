'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

// The owner: "Remove all testing from GitHub", "You dont need an extra test engine for the bank" and "all test must be
// emigrate to azur and the test works for all environment as Githube does testing only switch on and off with not extra
// container installation": the bank's tests run on the same two AVIS Azure engines as avis.land's.
const folder=path.join(__dirname,'..','.github','workflows');
const workflows=fs.readdirSync(folder).filter(n=>/\.ya?ml$/.test(n)).sort().map(name=>({name,text:fs.readFileSync(path.join(folder,name),'utf8')}));
const jobsOf=text=>{
 const body=text.slice(text.indexOf('\njobs:\n')+'\njobs:\n'.length);
 const starts=[...body.matchAll(/^ {2}([A-Za-z0-9_-]+):[ \t]*$/gm)];
 return starts.map((s,i)=>({id:s[1],text:body.slice(s.index,starts[i+1]?.index??body.length)}));
};
const field=(job,key)=>job.text.match(new RegExp(`^ {4}${key}: (.+)$`,'m'))?.[1].trim()??'';
const triggers=text=>[...(text.match(/^on:\n((?:[ \t]+.*\n|\n)*)/m)?.[1]??'').matchAll(/^ {2}([a-z_]+):/gm)].map(m=>m[1]);
const TESTS=/node --test|npm test|npm run test|unittest|pytest|playwright test/;
// The commands a job runs (its run: steps), not the arguments it hands to an action.
const commands=job=>[...job.text.matchAll(/^( {8})run: (.*)\n((?:\1 {2}.*\n|[ \t]*\n)*)/gm)].map(s=>s[2]+'\n'+s[3]).join('');
const ENGINE=/avis-test-(?:cloud|gptchat)/,ENGINES=['avis-test-cloud','avis-test-gptchat'];
const SWITCH={'avis-test-cloud':'AVIS_CLOUD_TEST_RUNNER','avis-test-gptchat':'AVIS_GPTCHAT_TEST_RUNNER'};
const engineJobs=workflows.flatMap(w=>jobsOf(w.text).filter(j=>ENGINE.test(field(j,'runs-on'))).map(job=>({...w,job})));

// GitHub's own evaluation of an expression, for the parts these workflows use: && and || give an operand, an unset value
// is "", startsWith compares without case.
const evaluate=(value,{event='push',branch='main',sameRepository=true,author='OWNER',vars={},needs={},cancelled=false}={})=>{
 const source=(value.match(/^\$\{\{ (.+) \}\}$/)?.[1]??value).replace(/ == /g,' === ').replace(/ != /g,' !== ');
 const pull=event==='pull_request',repository='hjk-stack/genesis-core-banking';
 const github={event_name:event,repository,ref:pull?'refs/pull/1/merge':`refs/heads/${branch}`,ref_name:pull?'1/merge':branch,head_ref:pull?branch:'',
  event:pull?{pull_request:{author_association:author,head:{repo:{full_name:sameRepository?repository:'someone/fork'}}}}:{inputs:{}}};
 const unset=all=>new Proxy(all,{get:(known,name)=>known[name]??''});
 return new Function('github','vars','inputs','needs','startsWith','contains','fromJSON','cancelled','success','always',`return (${source});`)(
  github,unset(vars),unset({}),unset(needs),(text,start)=>String(text??'').toLowerCase().startsWith(String(start).toLowerCase()),
  (list,item)=>list.includes(item),JSON.parse,()=>cancelled,()=>!cancelled,()=>true);
};
const engineOf=(runsOn,scenario)=>/^\$\{\{/.test(runsOn)?evaluate(runsOn,scenario):runsOn;
const scenarios=text=>{
 const on=triggers(text);
 return [...(on.includes('pull_request')?[{event:'pull_request',branch:'claude/x'},{event:'pull_request',branch:'codex/x',author:'COLLABORATOR'}]:[]),
  ...(on.includes('push')?[{event:'push',branch:'main'}]:[]),
  ...(on.includes('workflow_dispatch')?[{event:'workflow_dispatch',branch:'main'},{event:'workflow_dispatch',branch:'claude/x'},{event:'workflow_dispatch',branch:'codex/x'}]:[])];
};

test('every test job of the bank runs only on the AVIS Azure test engines',()=>{
 const github=[];
 for(const {name,text} of workflows)for(const job of jobsOf(text))
  if(TESTS.test(commands(job))&&!ENGINE.test(field(job,'runs-on')))github.push(`${name} ${job.id}`);
 assert.deepEqual(github,[]);
 assert.deepEqual(engineJobs.map(e=>`${e.name} ${e.job.id}`),['deploy.yml test','engineer-ci.yml test','eth-node.yml verify',
  'initialize-treasury-crypto.yml verify','sovereign-uat.yml verify','uat-network.yml verify','verify-bank-login-entry.yml bank-login-entry']);
});

test('GitHub only switches each engine on and off; each channel by its branch; nothing falls back to GitHub',()=>{
 for(const {name,text,job} of engineJobs){
  const label=`${name} ${job.id}`,condition=field(job,'if'),runsOn=field(job,'runs-on');let ran=0;
  assert.ok(condition,label);
  for(const scenario of scenarios(text)){
   const engine=engineOf(runsOn,scenario);
   assert.ok(ENGINES.includes(engine),`${label} ${JSON.stringify(scenario)} ${engine}`);
   // main, claude/* and cloud/* on avis-test-cloud, every other branch on avis-test-gptchat; a deployment's test on avis-test-cloud.
   if(/^\$\{\{/.test(runsOn))assert.equal(engine,/^(?:main$|claude\/|cloud\/)/.test(scenario.branch)?'avis-test-cloud':'avis-test-gptchat',`${label} ${JSON.stringify(scenario)}`);
   assert.equal(evaluate(condition,{...scenario,vars:{AVIS_CLOUD_TEST_RUNNER:'offline',AVIS_GPTCHAT_TEST_RUNNER:'offline'}}),false,label);
   if(!evaluate(condition,scenario))continue;
   ran++;
   const other=ENGINES.find(e=>e!==engine);
   assert.equal(evaluate(condition,{...scenario,vars:{[SWITCH[engine]]:'offline'}}),false,`${label} ${engine} off`);
   assert.equal(evaluate(condition,{...scenario,vars:{[SWITCH[engine]]:'online'}}),true,`${label} ${engine} on`);
   assert.equal(evaluate(condition,{...scenario,vars:{[SWITCH[other]]:'offline'}}),true,`${label} ${other} off`);
  }
  assert.ok(ran>0,`${label} never runs`);
 }
});

test('fork PRs and untrusted authors never run on AVIS hardware',()=>{
 for(const {name,text,job} of engineJobs){
  if(!triggers(text).includes('pull_request'))continue;
  for(const branch of ['claude/x','codex/x']){
   assert.equal(evaluate(field(job,'if'),{event:'pull_request',branch,sameRepository:false}),false,`${name} ${job.id} fork`);
   for(const author of ['CONTRIBUTOR','FIRST_TIME_CONTRIBUTOR','NONE'])
    assert.equal(evaluate(field(job,'if'),{event:'pull_request',branch,author}),false,`${name} ${job.id} ${author}`);
  }
 }
});

test('no engine job installs system packages, containers or Docker; none gets the Azure sign-in or a secret',()=>{
 for(const {name,job} of engineJobs){
  const label=`${name} ${job.id}`;
  assert.doesNotMatch(job.text,/--with-deps|apt-get|apt install|sudo |docker /,label);
  assert.doesNotMatch(job.text,/^ {4}(?:services|container|environment):/m,label);
  assert.doesNotMatch(job.text,/azure\/login|secrets\.|id-token/,label);
 }
});

test('the bank tests on its own PostgreSQL 17 in the engine, started by the job itself',()=>{
 const job=jobsOf(workflows.find(w=>w.name==='sovereign-uat.yml').text).find(j=>j.id==='verify').text;
 const start=job.indexOf("- name: Start this job's own PostgreSQL 17"),tests=job.indexOf('- name: Verify sovereign banking on PostgreSQL');
 assert.ok(start>0&&start<tests);
 assert.match(job,/initdb -D "\$PGDATA" -U avispay_ci -A trust --no-instructions >\/dev\/null\n/);
 assert.match(job,/pg_ctl -D "\$PGDATA" -l "\$RUNNER_TEMP\/postgres\.log" -o "-c listen_addresses=localhost -c port=5432 -c unix_socket_directories=\$RUNNER_TEMP" -w start\n/);
 assert.match(job,/createdb -h localhost -p 5432 -U avispay_ci avispay_ci\n/);
 assert.match(job.slice(tests),/TEST_DATABASE_URL: postgres:\/\/avispay_ci:avispay_ci@localhost:5432\/avispay_ci\n/);
 assert.doesNotMatch(job,/postgres:17|services:/);
});

test('Azure work stays on GitHub and starts only after its test passed or was switched off',()=>{
 const after=[['deploy.yml','build-and-deploy','test'],['eth-node.yml','node','verify'],['initialize-treasury-crypto.yml','initialize','verify'],
  ['sovereign-uat.yml','deploy','verify'],['uat-network.yml','move','verify']];
 for(const [name,id,testJob] of after){
  const w=workflows.find(x=>x.name===name),job=jobsOf(w.text).find(j=>j.id===id),label=`${name} ${id}`;
  assert.equal(field(job,'runs-on'),'ubuntu-24.04',label);assert.equal(field(job,'needs'),testJob,label);
  assert.doesNotMatch(commands(job),TESTS,label);
  const scenario=triggers(w.text).includes('push')?{event:'push',branch:'main'}:{event:'workflow_dispatch',branch:'main'};
  const result=(r,more={})=>evaluate(field(job,'if'),{...scenario,needs:{[testJob]:{result:r}},...more});
  assert.equal(result('success'),true,label);assert.equal(result('skipped'),true,label);
  assert.equal(result('failure'),false,label);assert.equal(result('success',{cancelled:true}),false,label);
 }
});
