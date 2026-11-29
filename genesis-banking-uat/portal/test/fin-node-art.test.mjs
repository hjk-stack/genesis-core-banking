import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {artModel,flowEvery,artFigure,createFinNodeArt} from '../public/fin-node-art.mjs';
import {createFinNode} from '../public/fin-node.mjs';

// The bank owner: "Add a 3d interactive intelligent organic artwork to the node so we see how the software connects and works".
// All it shows comes from the bank's own readings of its node. The readings here are made up.
const AT='2026-11-29T15:00:00.000Z',LATER='2026-11-29T15:00:30.000Z';
const FIRST={state:'syncing',block:16466532,highest:26521505,peers:8,latestBlockAt:null,checkedAt:AT},NEXT={...FIRST,block:16470672,checkedAt:LATER};
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
async function terminal(){
 const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
 return new JSDOM(html,{url:'https://bank.example/fin-terminal',pretendToBeVisual:true});
}

test('it draws the readings alone: colour, peers, the chain grown to block X of Y, and the measured speed',()=>{
 assert.deepEqual(artModel(FIRST),{state:'syncing',colour:0xf59f0b,block:16466532,highest:26521505,peers:8,progress:16466532/26521505,rate:null,linked:true,read:Date.parse(AT)});
 const next=artModel(NEXT,FIRST);assert.equal(next.rate,138,'4,140 blocks in 30 seconds');assert.equal(next.progress,16470672/26521505);
 const synced=artModel({state:'synced',block:26521505,peers:25,checkedAt:LATER});
 assert.deepEqual([synced.colour,synced.progress,synced.linked,synced.peers],[0x34d399,1,true,25]);
 const starting=artModel({state:'starting',block:0,peers:6,checkedAt:AT});assert.deepEqual([starting.colour,starting.progress,starting.linked],[0xf59f0b,0,false]);
 const behind=artModel({state:'behind',block:26521000,peers:3,checkedAt:AT});assert.deepEqual([behind.colour,behind.progress,behind.linked],[0xf87171,1,false]);
 // Not reachable: red, no peers, no speed, no reading, Lighthouse's link quiet; the chain stays as far as it was last seen.
 for(const node of [null,{},{state:'unreachable'},{state:'example',peers:9}])
  assert.deepEqual(artModel(node,NEXT),{state:'unreachable',colour:0xf87171,block:null,highest:null,peers:0,progress:16470672/26521505,rate:null,linked:false,read:null});
 assert.equal(artModel(FIRST,NEXT).rate,null,'no speed from an older reading');assert.equal(artModel(NEXT,NEXT).rate,null,'nor from the same one');
 assert.equal(artModel({...NEXT,peers:-1}).peers,0);assert.equal(artModel({...NEXT,peers:80}).peers,80);
});

test('blocks flow in at the measured speed: one for each real block, more while it syncs fast, never a blur',()=>{
 for(const rate of [null,undefined,0,-1,Number.NaN])assert.equal(flowEvery(rate),null);
 assert.equal(flowEvery(1/12),12,'caught up: one block every 12 seconds');assert.equal(flowEvery(1),1);
 assert.ok(flowEvery(138)>.1&&flowEvery(138)<.11);assert.equal(flowEvery(1e12),1/24);
 for(const [slow,fast] of [[.5,2],[2,138],[138,5000]])assert.ok(flowEvery(fast)<flowEvery(slow));
});

test('a tapped part shows its live figure',()=>{
 const model=artModel(NEXT,FIRST),words='Syncing, block 16,470,672 of 26,521,505';
 assert.equal(artFigure('geth',model,words),'Geth · Syncing, block 16,470,672 of 26,521,505');
 assert.equal(artFigure('lighthouse',model,words),'Lighthouse · link alive');
 assert.equal(artFigure('peers',model,words),'8 peers · 138 blocks/s');
 assert.equal(artFigure('chain',model,words),'Chain · 62.1 %');
 assert.match(artFigure('bank',model,words),/^eth-node\.genesis\.internal · read .+$/);
 const caughtUp=artModel({state:'synced',block:26521507,peers:25,checkedAt:LATER},{state:'synced',block:26521505,checkedAt:AT});
 assert.deepEqual([artFigure('peers',caughtUp,''),artFigure('chain',caughtUp,'')],['25 peers · a block every 15 s','Chain · 100 %']);
 const down=artModel(null,NEXT);
 assert.deepEqual(['lighthouse','peers','bank'].map(part=>artFigure(part,down,'Not reachable')),
  ['Lighthouse · link quiet','0 peers','eth-node.genesis.internal · not reachable']);
});

test('it sits in the node box under the line and fetches three.js from the bank alone, once, when the last page is shown',async()=>{
 const doc=(await terminal()).window.document,box=doc.querySelector('[data-fin-node]'),art=doc.querySelector('[data-fin-node-art]');
 assert.equal(box.lastElementChild,art,'under the line');assert.equal(art.getAttribute('aria-hidden'),'true');
 assert.equal(art.querySelector('[data-fin-node-figure]').hidden,true,'no text until a part is tapped');
 const source=await readFile(new URL('../public/fin-node-art.mjs',import.meta.url),'utf8');
 assert.deepEqual([...source.matchAll(/import\(['"]([^'"]+)['"]\)|from ['"]([^'"]+)['"]/g)].map(found=>found[1]||found[2]),['./three.module.js']);
 assert.ok(!/https?:\/\//.test(source),'no outside address');
 let loads=0;const view={WebGLRenderingContext:function(){},requestAnimationFrame:()=>1,cancelAnimationFrame(){},setTimeout,clearTimeout};
 const artwork=createFinNodeArt({root:doc,view,load:async()=>{loads++;throw new Error('example: no WebGL here');}});
 artwork.reading(NEXT,'Syncing, block 16,470,672 of 26,521,505');artwork.run(false);await settle();
 assert.equal(loads,0,'nothing fetched while the last page is not shown');
 artwork.run(true);artwork.run(false);artwork.run(true);await settle();assert.equal(loads,1,'fetched once');
 assert.equal(art.hidden,true,'a device that cannot draw it keeps no empty box');
});

test('without WebGL there is no artwork and nothing is fetched',async()=>{
 const doc=(await terminal()).window.document;let loads=0;
 assert.equal(createFinNodeArt({root:doc,view:{},load:async()=>{loads++;}}),null);
 assert.equal(doc.querySelector('[data-fin-node-art]').hidden,true);assert.equal(loads,0);
});

test('the line hands each answer to the artwork and runs it only while the last page is in view',async()=>{
 const dom=await terminal(),doc=dom.window.document,page=doc.querySelector('[data-fin-screen="ip"]'),calls=[],timers=new Map();
 const art={reading:(node,words)=>calls.push(['reading',node?.state??null,words]),run:on=>calls.push(['run',on])};
 let answer={node:NEXT},next=1;
 const view={MutationObserver:dom.window.MutationObserver,setInterval:(fn,ms)=>{const id=next++;timers.set(id,{fn,ms});return id;},clearInterval:id=>timers.delete(id)};
 createFinNode({root:doc,request:async()=>{if(answer instanceof Error)throw answer;return answer;},view,art}).start();await settle();
 assert.deepEqual(calls,[['run',false]]);
 page.hidden=false;await settle();
 assert.deepEqual(calls.slice(1),[['run',true],['reading','syncing','Syncing, block 16,470,672 of 26,521,505']]);
 answer=new Error('example refusal');[...timers.values()][0].fn();await settle();assert.deepEqual(calls.at(-1),['reading',null,'Not reachable']);
 page.hidden=true;await settle();assert.deepEqual(calls.at(-1),['run',false]);
 Object.defineProperty(doc,'visibilityState',{value:'hidden',configurable:true});page.hidden=false;await settle();
 assert.deepEqual(calls.at(-1),['run',false],'nor while the window is in the background');
});
