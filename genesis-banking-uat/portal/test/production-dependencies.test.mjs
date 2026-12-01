import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// The bank's image installs with "npm ci --omit=dev" (Dockerfile). A package the application loads but the lockfile marks as for
// development only is left out of it, and the bank does not start: ssh2 -> asn1 -> safer-buffer stopped the release of 8e1ca20
// ("New application did not become ready"; the previous image was restored).
const {packages}=JSON.parse(await readFile(new URL('../package-lock.json',import.meta.url),'utf8'));
// As npm finds a dependency: in the package's own node_modules, then in each one above it.
const locate=(from,name)=>{
 for(let base=from;;){
  const candidate=(base?base+'/':'')+'node_modules/'+name;
  if(packages[candidate])return candidate;
  if(!base)return null;
  const index=base.lastIndexOf('/node_modules/');base=index<0?'':base.slice(0,index);
 }
};

test('every package the application loads is installed by npm ci --omit=dev',()=>{
 const reached=new Map(),queue=[['',false]],left=[];
 while(queue.length){
  const [path,optional]=queue.shift(),entry=packages[path];
  if(reached.has(path)&&(reached.get(path)===false||optional))continue;
  reached.set(path,optional);
  if(path&&entry.dev)left.push(path);
  const peers=entry.peerDependenciesMeta||{};
  for(const [name,maybe] of [...Object.keys(entry.dependencies||{}).map(name=>[name,optional]),
   ...Object.keys(entry.optionalDependencies||{}).map(name=>[name,true]),
   ...Object.keys(entry.peerDependencies||{}).map(name=>[name,optional||Boolean(peers[name]?.optional)])]){
   const target=locate(path,name);
   if(target)queue.push([target,maybe]);else if(!maybe)left.push(path+' needs '+name);
  }
 }
 assert.deepEqual(left,[]);
 assert.equal(reached.get('node_modules/safer-buffer'),false);
});
