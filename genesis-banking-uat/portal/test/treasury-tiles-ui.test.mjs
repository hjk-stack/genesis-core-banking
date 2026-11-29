import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import * as portfolio from '../public/portfolio.mjs';

const {createPortfolio,securityTiles,coinTiles,securitiesTable,securityRows}=portfolio;
const originalDocument=globalThis.document,windows=[];
afterEach(()=>{
 for(const dom of windows.splice(0))dom.window.close();
 if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;
});
function setup(html){
 const dom=new JSDOM('<!doctype html><main>'+html+'</main>',{url:'https://bank.invalid'});windows.push(dom);
 globalThis.document=dom.window.document;
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
 return dom.window.document;
}
const texts=(doc,selector)=>[...doc.querySelectorAll(selector)].map(el=>el.textContent);
const detail=(dialog,label)=>[...dialog.querySelectorAll('dt')].find(el=>el.textContent===label)?.nextElementSibling;

// Example holdings: a share and a note, and two coins recorded among the securities by mistake.
const stock={position_id:'position-stock',security_id:'security-stock',user_id:'1',full_name:'Example Treasury',name:'Example PLC',short_name:'EXPLC',kind:'share',
 currency_code:'CHF',isin:null,quantity:'100000000.000000000000000000',portfolio_value:'100000000.00'};
const note={...stock,position_id:'position-note',security_id:'security-note',name:'Example 6.50% Notes 2036',short_name:'EX NOTE 2036',kind:'note',currency_code:'USD',
 isin:'XS0000000000',quantity:'5000000',portfolio_value:'5000000.00'};
const coinPositions=[{...stock,position_id:'position-ag',security_id:'security-ag',name:'Example Stablecoin',short_name:'AG',kind:'token'},
 {...stock,position_id:'position-agi',security_id:'security-agi',name:'Example Invest Coin',short_name:'AGi',kind:'crypto'}];
const coins=[{currency_code:'AG',network:'ETHEREUM',available_balance:'10000000000.000000000000000000',locked_balance:'2000',
 historical_proof:[{url:'https://explorer.example/token/example-contract',contractAddress:'example-contract',walletAddress:'example-wallet'}]},
 {currency_code:'ETH',network:'ETHEREUM',available_balance:'0',locked_balance:'0'}];

// The bank owner: "removing AG and AGi out of securities as they are under Portfolio holdings" and "Redesign the pages into a
// modern treasury page. All different holdings are in popup tiles. And each security registered can be manually edited or removed".
test('the Treasury\'s Securities are tiles of securities alone, each opening its holding card, with Buy and Sell at its foot',()=>{
 const doc=setup(securityTiles([coinPositions[0],stock,coinPositions[1],note]));
 assert.equal(doc.querySelector('.treasury-group-head h2').textContent,'Securities');
 assert.equal(doc.querySelector('.treasury-group-head span').textContent,'2 holdings');
 assert.deepEqual(texts(doc,'.treasury-tile strong'),['Example PLC','Example 6.50% Notes 2036']);
 assert.deepEqual([...doc.querySelectorAll('.treasury-tile-open')].map(b=>b.dataset.position),['position-stock','position-note']);
 assert.deepEqual(texts(doc,'.treasury-tile-value'),['100,000,000.00 CHF','5,000,000.00 USD']);
 assert.deepEqual(texts(doc,'.treasury-tile-meta'),['100,000,000.00 units','5,000,000.00 units · XS0000000000']);
 assert.deepEqual([...doc.querySelectorAll('.treasury-tile-actions')].map(group=>texts(group,'button')),[['Buy','Sell'],['Buy','Sell']]);
 assert.doesNotMatch(doc.body.innerHTML,/AG|stock register/i);
 // The coins are left out of the securities everywhere, the customers' table included.
 assert.deepEqual(securityRows([...coinPositions,stock]).map(r=>r.position_id),['position-stock']);
 assert.equal(setup(securitiesTable([...coinPositions,note],true)).querySelectorAll('tbody tr').length,1);
 assert.equal(setup(securityTiles([])).querySelector('.panel-empty').textContent,'No securities recorded yet.');
});

test('the coins are tiles of their own under Coins Holdings, and a tap opens a coin\'s own popup',async()=>{
 const doc=setup(coinTiles(coins));
 assert.equal(doc.querySelector('.treasury-group-head h2').textContent,'Coins Holdings');
 assert.deepEqual([...doc.querySelectorAll('.treasury-tile-open')].map(b=>b.dataset.coin),['AG|ETHEREUM','ETH|ETHEREUM']);
 assert.deepEqual(texts(doc,'.treasury-tile-value'),['10,000,000,000.00','0.00']);
 assert.deepEqual(texts(doc,'.treasury-tile-meta'),['2,000.00 reserved','0.00 reserved']);
 const manager=createPortfolio({api:async()=>{throw Error('no request expected');},getRows:async()=>{},data:view=>({portfolio:coins})[view]||[],
  refresh:async()=>{},notice:()=>{},isAdmin:()=>true});
 manager.bind(doc.querySelector('main'));
 doc.querySelector('[data-coin="AG|ETHEREUM"]').click();await new Promise(resolve=>setImmediate(resolve));
 const dialog=doc.querySelector('#portfolio-dialog');
 assert.equal(dialog.open,true);assert.equal(dialog.querySelector('h2').textContent,'AG · ETHEREUM');
 assert.equal(detail(dialog,'Available holdings').textContent,'10,000,000,000.00');assert.equal(detail(dialog,'Reserved holdings').textContent,'2,000.00');
 const contract=detail(dialog,'Historical smart contract').querySelector('a');
 assert.equal(contract.textContent,'example-contract');assert.equal(contract.getAttribute('rel'),'noopener noreferrer');
 assert.equal(detail(dialog,'Historical wallet address').textContent,'example-wallet');
 dialog.querySelector('.payment-close').click();assert.equal(dialog.open,false);
 doc.querySelector('[data-coin="ETH|ETHEREUM"]').click();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(detail(dialog,'Historical smart contract').textContent,'—');
});

// The bank owner: "remove the row 1 'AVISPay sock register' completely as the stock is in the Securities anyway" and "Change the
// name Portfolio holding into Coins Holdings".
test('the unified Treasury page shows the tiles, has no stock register, and names its coins Coins Holdings',async()=>{
 const app=await readFile(new URL('../public/app.mjs',import.meta.url),'utf8'),css=await readFile(new URL('../public/styles.css',import.meta.url),'utf8');
 assert.equal('stockRegisterTable' in portfolio,false);assert.doesNotMatch(app,/stockRegisterTable|Portfolio holdings/);
 assert.match(app,/\['portfolio','Coins Holdings'\]/);
 assert.match(app,/if\(view==='securitypositions'\)return unifiedTreasuryPage\(\)\?securityTiles\(rows\):securitiesTable\(rows,identity\.admin\);/);
 assert.match(app,/if\(view==='portfolio'&&unifiedTreasuryPage\(\)\)return coinTiles\(rows\);/);
 // A security's tile opens its holding card, where it is edited or its register entry deleted (portfolio-register.mjs).
 const source=await readFile(new URL('../public/portfolio.mjs',import.meta.url),'utf8');
 assert.match(source,/bindAction\('\[data-position\]',d=>unifiedRegister\(\)\?registerCard\(\{positionId:d\.position\}\):openRecord\(d\.position\)\);/);
 const register=await readFile(new URL('../public/portfolio-register.mjs',import.meta.url),'utf8');
 assert.match(register,/data-remove>Delete register entry<\/button><button type="submit" class="primary">Save holding<\/button>/);
 assert.match(css,/\.treasury-tiles\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(min\(230px,100%\),1fr\)\)/);
});
