import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createFinNode,nodeWords} from '../public/fin-node.mjs';

// The bank owner: "That is the total wrong place ... We agreed mounting that at the ISO20022 last page". The node's line sits at
// the foot of the FinTerminal's last page and is asked only while that page is shown. The node's answers are made up.
const NODE={state:'synced',block:23456789,highest:null,peers:25,latestBlockAt:'2026-11-29T11:59:48.000Z',checkedAt:'2026-11-29T12:00:00.000Z'};
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
async function terminal(){
 const html=await readFile(new URL('../public/fin-terminal.html',import.meta.url),'utf8');
 return new JSDOM(html,{url:'https://bank.example/fin-terminal',pretendToBeVisual:true});
}

test('the node\'s line is the last thing on the FinTerminal\'s last page, and only there',async()=>{
 const doc=(await terminal()).window.document,screens=[...doc.querySelectorAll('[data-fin-screen]')];
 const box=doc.querySelector('[data-fin-node]'),last=screens.at(-1);
 assert.equal(doc.querySelectorAll('[data-fin-node]').length,1);
 assert.equal(box.closest('[data-fin-screen]'),last,'on the last page');
 assert.equal(last.lastElementChild,box,'at its foot, under Final Settlement Ledgers');
 assert.equal(box.previousElementSibling.matches('[data-fin-ledgers]'),true);
 assert.equal(box.querySelector('h2').textContent,'Ethereum Node');
 assert.equal(box.querySelector('[data-fin-node-state]').getAttribute('role'),'status');
 for(const word of ['window.open','target="_blank"','<iframe'])assert.ok(!box.outerHTML.includes(word));
});

test('its words: caught up, syncing, starting, behind, or not reachable',()=>{
 assert.equal(nodeWords(NODE),'Caught up at block 23.456.789');
 assert.equal(nodeWords({state:'syncing',block:100,highest:23456789}),'Syncing, block 100 of 23.456.789');
 assert.equal(nodeWords({state:'starting',block:0}),'Starting, no blocks yet');
 assert.equal(nodeWords({state:'behind',block:23456000}),'Behind, at block 23.456.000');
 for(const node of [undefined,null,{},{state:'unreachable'},{state:'example'}])assert.equal(nodeWords(node),'Not reachable');
});

// Asked "Should it turn orange to match the artwork?", the bank owner: "Yea".
test('its light: green caught up, orange while it syncs or starts, red when behind or not reachable',async()=>{
 const css=(await readFile(new URL('../public/fin-terminal.css',import.meta.url),'utf8')).replace(/\/\*[\s\S]*?\*\//g,'');
 const light=state=>[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([,selector])=>selector.split(',').some(one=>one.trim()==='.fin-node[data-state='+state+'] .fin-node-light'))
  .map(([,,body])=>/background:([^;}]+)/.exec(body)?.[1]).at(-1);
 assert.deepEqual(['synced','syncing','starting','behind','unreachable'].map(light),
  ['var(--fin-right)','var(--fin-orange)','var(--fin-orange)','var(--fin-wrong)','var(--fin-wrong)']);
});

// The bank owner: "There must be a refresh button".
test('↻ at the end of the line reads the node at once and turns until the answer is here',async()=>{
 const dom=await terminal(),doc=dom.window.document,page=doc.querySelector('[data-fin-screen="ip"]'),box=doc.querySelector('[data-fin-node]');
 const button=box.querySelector('[data-fin-node-refresh]'),turning=()=>box.hasAttribute('data-reading');
 assert.deepEqual([button.tagName,button.type,button.textContent],['BUTTON','button','↻']);
 assert.ok(button.getAttribute('aria-label'));assert.equal(button.hasAttribute('title'),false,'no explainer text');
 assert.equal(button.previousElementSibling,box.querySelector('[data-fin-node-detail]'),'at the end of the line');
 assert.equal(button.nextElementSibling,box.querySelector('[data-fin-node-art]'),'above the artwork');
 const css=await readFile(new URL('../public/fin-terminal.css',import.meta.url),'utf8');
 assert.match(css,/\.fin-node\[data-reading\] \.fin-node-refresh\{animation:fin-node-turn [^}]*infinite\}/);
 const asked=[],waiting=[];
 const request=(method,path)=>{asked.push(path);return new Promise((resolve,reject)=>waiting.push({resolve,reject}));};
 const view={MutationObserver:dom.window.MutationObserver,setInterval:()=>1,clearInterval:()=>{}};
 createFinNode({root:doc,request,view,art:null}).start();page.hidden=false;await settle();
 assert.deepEqual(asked,['/api/fin-terminal/node']);assert.equal(turning(),false);
 // A tap while the half-minute question is out: it turns at once, and one question at once follows that one, however many taps.
 button.click();button.click();assert.equal(turning(),true);assert.equal(asked.length,1);
 waiting.shift().resolve({node:NODE});await settle();
 assert.deepEqual(asked,['/api/fin-terminal/node','/api/fin-terminal/node?fresh=1']);assert.equal(turning(),true,'turning while the node is read');
 button.click();await settle();assert.equal(asked.length,2,'a tap while that question is out asks nothing more');
 waiting.shift().resolve({node:{state:'syncing',block:17477944,highest:26521505,peers:8,latestBlockAt:null,checkedAt:null}});await settle();
 assert.equal(turning(),false,'it stops with the answer');
 assert.deepEqual([box.dataset.state,box.querySelector('[data-fin-node-state]').textContent],['syncing','Syncing, block 17.477.944 of 26.521.505']);
 // On its own, a tap asks at once; a refused question stops it too, and says so.
 button.click();await settle();assert.deepEqual(asked.slice(2),['/api/fin-terminal/node?fresh=1']);assert.equal(turning(),true);
 waiting.shift().reject(Object.assign(new Error('example refusal'),{status:503}));await settle();
 assert.equal(turning(),false);assert.deepEqual([box.dataset.state,box.querySelector('[data-fin-node-state]').textContent],['unreachable','Not reachable']);
});

test('asked when the last page is shown, every 30 seconds while it stays in view, never while hidden',async()=>{
 const dom=await terminal(),doc=dom.window.document,page=doc.querySelector('[data-fin-screen="ip"]'),box=doc.querySelector('[data-fin-node]');
 let answer={node:NODE},next=1;const asked=[],timers=new Map();
 const request=async(method,path)=>{asked.push([method,path]);if(answer instanceof Error)throw answer;return answer;};
 const view={MutationObserver:dom.window.MutationObserver,setInterval:(fn,ms)=>{const id=next++;timers.set(id,{fn,ms});return id;},clearInterval:id=>timers.delete(id)};
 const state=()=>[box.dataset.state,box.querySelector('[data-fin-node-state]').textContent,box.querySelector('[data-fin-node-detail]').textContent];
 const tick=async()=>{[...timers.values()][0].fn();await settle();};
 assert.equal(page.hidden,true,'the terminal opens on its first page');
 createFinNode({root:doc,request,view}).start();await settle();
 assert.deepEqual(asked,[],'nothing is asked while the last page is not shown');
 page.hidden=false;await settle();
 assert.deepEqual(asked,[['GET','/api/fin-terminal/node']]);assert.deepEqual([...timers.values()].map(timer=>timer.ms),[30000]);
 const [shown,words,detail]=state();assert.deepEqual([shown,words],['synced','Caught up at block 23.456.789']);
 assert.match(detail,/^25 peers · latest block .+ · checked .+$/);
 answer={node:{state:'syncing',block:16470672,highest:26521505,peers:8,latestBlockAt:null,checkedAt:null}};await tick();
 assert.deepEqual(state(),['syncing','Syncing, block 16.470.672 of 26.521.505','8 peers']);
 answer={node:{state:'unreachable',checkedAt:NODE.checkedAt}};await tick();assert.deepEqual(state(),['unreachable','Not reachable','']);
 answer=Object.assign(new Error('example refusal'),{status:503});await tick();assert.deepEqual(state(),['unreachable','Not reachable','']);
 page.hidden=true;await settle();assert.equal(timers.size,0,'leaving the last page stops the questions');
 const count=asked.length;Object.defineProperty(doc,'visibilityState',{value:'hidden',configurable:true});page.hidden=false;await settle();
 assert.equal(asked.length,count,'nothing is asked while the window is in the background');assert.equal(timers.size,0);
 Object.defineProperty(doc,'visibilityState',{value:'visible',configurable:true});doc.dispatchEvent(new dom.window.Event('visibilitychange'));await settle();
 assert.equal(asked.length,count+1);assert.equal(timers.size,1);
});
