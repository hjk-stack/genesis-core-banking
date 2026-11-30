import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createPortfolio,deletedTiles} from '../public/portfolio.mjs';

const originalDocument=globalThis.document,windows=[];
afterEach(()=>{
 for(const dom of windows.splice(0))dom.window.close();
 if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;
});
function setup(html){
 const dom=new JSDOM('<!doctype html><main>'+html+'</main>',{url:'https://bank.invalid'});windows.push(dom);
 globalThis.document=dom.window.document;
 return dom.window.document;
}

// The bank owner, after deleting a holding by accident: "We need having an undo possibility for such mistakes".
const deleted={position_id:'position-note',security_id:'security-note',user_id:'1',full_name:'Example Treasury',name:'Example 6.50% Notes 2036',
 short_name:'EX NOTE 2036',kind:'note',currency_code:'USD',quantity:'5000000.000000000000000000',portfolio_value:'5000000000.000000000000000000',
 deleted_at:'2026-11-29T20:15:00.000Z'};
test('a deleted holding stays as a grey tile with its units and one Restore; no group while none is deleted',async()=>{
 assert.equal(deletedTiles([]),'');
 assert.equal(deletedTiles([{...deleted,kind:'token'}]),'');
 const doc=setup(deletedTiles([deleted]));
 assert.equal(doc.querySelector('.treasury-deleted .treasury-group-head h2').textContent,'Deleted holdings');
 assert.equal(doc.querySelector('.treasury-tile strong').textContent,'Example 6.50% Notes 2036');
 assert.equal(doc.querySelector('.treasury-tile-value').textContent,'5.000.000.000,00 USD');
 assert.match(doc.querySelector('.treasury-tile-meta').textContent,/^5\.000\.000,00 units · deleted /);
 assert.equal(doc.querySelector('[data-position]'),null);
 // One tap restores it: the bank is asked once, and the page refreshes.
 const calls=[],notices=[];let refreshed=0;
 const manager=createPortfolio({api:async(path,body,key)=>{calls.push([path,body,typeof key]);return {restored:true};},getRows:async()=>{},data:()=>[],
  refresh:async()=>{refreshed++;},notice:m=>notices.push(m),isAdmin:()=>true});
 manager.bind(doc.querySelector('main'));
 const restore=doc.querySelector('[data-restore]');
 assert.equal(restore.textContent,'Restore');
 restore.click();restore.click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,[['portfolio/register/restore',{positionId:'position-note'},'string']]);
 assert.deepEqual(notices,['Holding restored.']);assert.equal(refreshed,1);
});

test('the Treasury page shows its deleted holdings right after the securities',async()=>{
 const app=await readFile(new URL('../public/app.mjs',import.meta.url),'utf8'),css=await readFile(new URL('../public/styles.css',import.meta.url),'utf8');
 assert.match(app,/flatMap\(v=>v\[0\]==='securitypositions'\?\[v,\['deletedpositions','Deleted holdings'\]\]:\[v\]\)/);
 assert.match(app,/if\(view==='deletedpositions'\)return deletedTiles\(rows\);/);
 assert.match(css,/\.treasury-deleted \.treasury-tile\{background:#f1f2f4;box-shadow:none\}/);
});
