import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium, webkit} from 'playwright';

let browser;
before(async () => {
  browser = process.env.AVIS_TEST_BROWSER === 'webkit' ? await webkit.launch() :
    await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
});
after(async () => { await browser?.close(); });

const origin = 'http://desk.test';
const files = new Set(['fin-terminal.html', 'fin-terminal.css', 'fin-panel.css', 'fin-panel.mjs', 'bank-dialog.mjs']);
async function layoutFixture(route) {
  const {pathname} = new URL(route.request().url());
  if (pathname === '/') {
    return route.fulfill({contentType:'text/html', body:`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/fin-panel.css"><script type="module">
      import {openFinPanel} from '/fin-panel.mjs';
      openFinPanel(document,{name:'avis-fin-terminal',title:'FinTerminal ISO 20022'});</script>`});
  }
  // Exercise the shipped HTML, window controller and styles without a banking session.
  if (pathname === '/fin-terminal.mjs') return route.fulfill({contentType:'text/javascript',body:
    "document.querySelector('[data-fin-terminal]').hidden=false;document.querySelector('[data-fin-access]').hidden=false;"});
  const file = pathname === '/fin-terminal' ? 'fin-terminal.html' : pathname.slice(1);
  if (!files.has(file)) return route.fulfill({status:404,body:''});
  const contentType = file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript';
  return route.fulfill({contentType, body:await readFile(new URL('../public/'+file,import.meta.url))});
}

for (const [width,height] of [[1536,1094],[1024,710],[768,966]]) {
  test('FinTerminal scrolls as one window at '+width+' by '+height, async () => {
    const context = await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true});
    try {
      await context.route('**/*',layoutFixture);
      const page = await context.newPage();
      await page.goto(origin);
      const panel = page.getByRole('dialog',{name:'FinTerminal ISO 20022'});
      const iframe = panel.locator('iframe');
      await iframe.waitFor();
      const frame = await (await iframe.elementHandle()).contentFrame();
      await frame.locator('[data-fin-form]').waitFor();
      const bounds = await panel.boundingBox();
      assert.ok(bounds.width >= width-20 && bounds.height >= height-20, 'use the tablet screen');
      assert.equal(await frame.locator('main > header, main footer').count(),0);
      for (const selector of ['.fin-composer','.fin-form']) {
        assert.ok(await frame.locator(selector).evaluate(el=>el.scrollHeight<=el.clientHeight+1),
          selector+' expands with its content');
      }
      assert.equal(await frame.locator('.fin-actions').evaluate(el=>getComputedStyle(el).position),'static');
      if (browser.browserType().name() === 'chromium') {
        const touch = await context.newCDPSession(page);
        const x = Math.round(bounds.x + bounds.width/2);
        const y = Math.round(bounds.y + bounds.height*0.8);
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        for (let distance=20; distance<=200; distance+=20) {
          await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-distance}]});
        }
        await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await frame.waitForFunction(()=>document.scrollingElement.scrollTop>0,null,{timeout:3000});
      }
      await frame.locator('[data-fin-sign-out]').scrollIntoViewIfNeeded();
      assert.ok(await frame.evaluate(()=>document.scrollingElement.scrollTop>0 && document.querySelector('h1').getBoundingClientRect().bottom<0));
      assert.ok(await frame.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await panel.getByRole('button',{name:'Maximise FinTerminal ISO 20022'}).tap();
      assert.equal(Math.round((await panel.boundingBox()).width),width);
      await panel.getByRole('button',{name:'Close FinTerminal ISO 20022'}).tap();
      assert.equal(await panel.count(),0);
    } finally { await context.close(); }
  });
}
