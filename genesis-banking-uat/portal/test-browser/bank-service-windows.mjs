import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';

const launchBrowser=()=>process.env.AVIS_TEST_BROWSER==='webkit' ? webkit.launch() :
 chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});

test('bank service windows retain edits, move, raise, close and preserve modal approval',async()=>{
 const browser=await launchBrowser();
 try {
  for(const width of [390,1280]){
   const page=await browser.newPage({viewport:{width,height:800}});
   await page.route('https://bank.test/**',async route=>{
    const url=new URL(route.request().url());
    if(['/bank-dialog.mjs','/fin-panel.mjs','/fin-panel.css'].includes(url.pathname)){
     return route.fulfill({contentType:url.pathname.endsWith('.mjs')?'text/javascript':'text/css',body:await readFile(new URL('../public'+url.pathname,import.meta.url))});
    }
    if(url.pathname==='/fin-terminal')return route.fulfill({contentType:'text/html',body:'<button style="margin-top:60px">Terminal entry</button>'});
    await route.fulfill({contentType:'text/html',body:`<!doctype html><link rel="stylesheet" href="/fin-panel.css">
     <button id="panel">FinTerminal</button><button id="open">Accounts</button><button id="approve">Review</button><input id="desk" aria-label="Desk edit">
     <div style="height:140vh"></div><dialog id="accounts"><header class="dialog-heading">Account statement</header><textarea aria-label="Notes"></textarea></dialog>
     <dialog id="confirmation"><h2>Review</h2><button id="cancel">Cancel</button></dialog>
     <script type="module">import {showBankDialog} from '/bank-dialog.mjs';
     import {openFinPanel} from '/fin-panel.mjs';
     document.querySelector('#panel').onclick=()=>openFinPanel(document,{name:'terminal',title:'FinTerminal'});
     document.querySelector('#open').onclick=()=>showBankDialog(document.querySelector('#accounts'));
     document.querySelector('#approve').onclick=()=>showBankDialog(document.querySelector('#confirmation'),{modal:true});
     document.querySelector('#cancel').onclick=()=>document.querySelector('#confirmation').close();</script>`});
   });
   await page.goto('https://bank.test/');await page.getByLabel('Desk edit').fill('keep');
   await page.getByRole('button',{name:'Accounts'}).click();const win=page.locator('#accounts');
   await win.locator('textarea').fill('kept while moving');
   const handle=await win.locator('header').boundingBox(),before=await win.boundingBox();
   assert.ok(before.y>=0&&before.y+before.height<=800,'a service appended below a long desk opens inside the viewport');
   await page.mouse.move(handle.x+4,handle.y+4);await page.mouse.down();await page.mouse.move(handle.x+24,handle.y+24);await page.mouse.up();
   const after=await win.boundingBox();assert.ok(after.x>before.x&&after.y>before.y);
   await page.getByRole('button',{name:'Accounts'}).click();assert.equal(await win.locator('textarea').inputValue(),'kept while moving');
   await page.getByRole('button',{name:'Review'}).click();assert.equal(await page.locator('#confirmation').evaluate(el=>el.matches(':modal')),true);
   await page.getByRole('button',{name:'Cancel'}).click();await win.locator('textarea').focus();await page.keyboard.press('Escape');
   assert.equal(await win.isVisible(),false);assert.equal(await page.getByLabel('Desk edit').inputValue(),'keep');
   await page.getByRole('button',{name:'FinTerminal',exact:true}).click();
   const panel=page.locator('[data-fin-panel]');
   await panel.evaluate(el=>Object.assign(el.style,{inset:'auto 0 0 auto',transform:'none',width:'300px',height:'260px'}));
   await page.getByRole('button',{name:'Accounts'}).click();
   const inFront=()=>win.evaluate((el)=>Number(el.style.zIndex)>Number(el.ownerDocument.querySelector('[data-fin-panel]').style.zIndex));
   assert.ok(await inFront());
   await panel.frameLocator('iframe').getByRole('button',{name:'Terminal entry'}).click({position:{x:4,y:19}});
   assert.equal(await inFront(),false,'clicking the terminal content raises its complete window');
   await panel.getByRole('button',{name:'Close FinTerminal'}).focus();
   await page.keyboard.press('Escape');
   assert.ok(await win.isVisible(),'Escape in the terminal leaves the background account form alone');
   await panel.getByRole('button',{name:'Close FinTerminal'}).click();
   assert.equal(page.context().pages().length,1);await page.close();
  }
 }finally{await browser.close();}
});
