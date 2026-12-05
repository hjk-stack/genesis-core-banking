import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright';

const bank = 'https://bank.avispay.online';
const modules = new Set(['/fin-terminal-switch.mjs', '/fin-panel.mjs', '/bank-dialog.mjs']);
let browser;
before(async () => { browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}); });
after(async () => { await browser?.close(); });

async function paymentsFixture(route) {
  const path = new URL(route.request().url()).pathname;
  if (path === '/') {
    return route.fulfill({contentType:'text/html', body:`<!doctype html>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <input aria-label="Desk note"><main></main><script type="module">
      import {finTerminalControls, createFinTerminalSwitch} from '/fin-terminal-switch.mjs';
      document.querySelector('main').innerHTML = finTerminalControls();
      createFinTerminalSwitch().bind();</script>`});
  }
  if (!modules.has(path)) return route.abort();
  return route.fulfill({contentType:'text/javascript', body:await readFile(new URL('../public'+path,import.meta.url))});
}

for (const [platform, userAgent] of [['MacIntel','Mozilla/5.0 (Macintosh)'], ['iPad','Mozilla/5.0 (iPad)']]) {
  test('the Payments link requests a native window using the '+platform+' iPad identity', async () => {
    const context = await browser.newContext({hasTouch:true, isMobile:true, viewport:{width:1024,height:768}, userAgent});
    try {
      await context.route('**/*',paymentsFixture);
      await context.addInitScript(value => {
        Object.defineProperty(navigator,'platform',{get:()=>value});
        Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});
      },platform);
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const session = await context.newCDPSession(page);
      await session.send('Page.enable');
      const requests = [];
      session.on('Page.frameRequestedNavigation', ({url})=>requests.push(url));
      await page.goto(bank+'/#payments');
      await page.getByLabel('Desk note').fill('retain me');
      const launch = page.getByRole('link',{name:'Open on iPad desktop'});
      assert.equal(await launch.getAttribute('href'),'/fin-terminal');
      await launch.tap({noWaitAfter:true});
      assert.ok(requests.includes('avisland://window?path=https%3A%2F%2Fbank.avispay.online%2Ffin-terminal&name=avis-fin-terminal'));
      assert.equal(page.url(),bank+'/#payments');
      assert.equal(await page.getByLabel('Desk note').inputValue(),'retain me');
      assert.equal(await page.locator('iframe').count(),0);
      assert.equal(context.pages().length,1);
    } finally { await context.close(); }
  });
}
