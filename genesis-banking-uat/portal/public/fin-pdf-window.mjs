import {openFinPanel, panelDesk} from './fin-panel.mjs';
import {closeOwnWindow, openNative, ownedTerminal, pdfId, SESSION_CHANNEL} from './fin-terminal-switch.mjs';

export function openPdfWindow(root, blob, {title='Document'}={}) {
  const view = root.defaultView;
  if (!view.BroadcastChannel || !blob?.size || view.location.hash) {
    throw new Error('The PDF could not open.');
  }
  const id = view.crypto.randomUUID();
  const channel = new view.BroadcastChannel('avis-fin-pdf-' + id);
  const session = new view.BroadcastChannel(SESSION_CHANNEL);
  return new Promise((resolve, reject) => {
    let offered = false, displayed = false, disposed = false;
    const finish = reason => {
      if (disposed) return;
      disposed = true;
      if (reason) channel.postMessage({type:'cancel'});
      view.clearTimeout(timer);
      channel.close();
      session.close();
      view.removeEventListener('pagehide', cancelled);
      if (!displayed) reject(reason || new Error('The PDF window closed before displaying the document.'));
    };
    const cancelled = () => finish(new Error('The PDF request ended.'));
    const timer = view.setTimeout(() => finish(new Error('The PDF window did not confirm opening.')), 45000);
    view.addEventListener('pagehide', cancelled, {once:true});
    session.onmessage = ({data}) => {
      if (data?.type === 'signed-out' || data?.type === 'session-changed') cancelled();
    };
    channel.onmessage = ({data}) => {
      if (data?.type === 'request' && !offered) {
        offered = true;
        try { channel.postMessage({type:'document', blob, title:String(title)}); }
        catch (e) { finish(e); }
        blob = null;
      } else if (offered && !displayed && data?.type === 'displayed') {
        displayed = true;
        view.clearTimeout(timer);
        resolve();
      } else if (data?.type === 'closed') finish();
      else if (data?.type === 'failed') finish(new Error('The PDF window could not display this document.'));
    };
    try {
      const name='pdf-' + id.replaceAll('-', '').slice(0,27), hash='#avis-pdf-' + id;
      const result=ownedTerminal(view) ? openNative(view,name,hash) :
        openFinPanel(panelDesk(view),{name,title:String(title),hash,onClose:()=>{cancelled();}});
      Promise.resolve(result).then(opened => {
        if (opened === false) finish(new Error('The device declined the PDF window.'));
      }, finish);
    } catch (reason) { finish(reason); }
  });
}

export async function startPdfWindow(root, view, readSession, render = renderPdf) {
  const id = pdfId(view.location.hash);
  const embedded=panelDesk(view)!==view.document;
  if (!id || (!embedded && !ownedTerminal(view)) || !view.BroadcastChannel) return;
  const session = new view.BroadcastChannel(SESSION_CHANNEL);
  const channel = new view.BroadcastChannel('avis-fin-pdf-' + id);
  const abort = new AbortController();
  const signal = abort.signal;
  const content = root.createElement('main');
  content.className = 'fin-document';
  content.hidden = true;
  root.body.append(content);
  let requested = false, received = false, displayed = false, confirmed = false, sequence = 0;
  const timeout = view.setTimeout(() => close(), 45000);
  function close(report = true) {
    if (signal.aborted) return;
    if (report) channel.postMessage({type:confirmed?'closed':'failed'});
    abort.abort();
    view.clearTimeout(timeout);
    content.replaceChildren();
    content.remove();
    channel.close();
    session.close();
    if (embedded) view.frameElement?.closest('[data-fin-panel]')?.dispatchEvent(new view.parent.Event('fin-panel-close'));
    else closeOwnWindow(view);
  }
  async function check() {
    const current = ++sequence;
    const allowed = await readSession();
    if (signal.aborted || current !== sequence) return false;
    if (!allowed) { close(); return false; }
    content.hidden = !displayed;
    if (displayed && !confirmed) {
      confirmed = true;
      view.clearTimeout(timeout);
      channel.postMessage({type:'displayed'});
    }
    if (!requested) {
      requested = true;
      channel.postMessage({type:'request'});
    }
    return true;
  }
  channel.onmessage = async ({data}) => {
    if (data?.type === 'cancel') { close(false); return; }
    if (received || !requested || data?.type !== 'document' || !(data.blob instanceof view.Blob)) return;
    received = true;
    try {
      await render(root, content, data.blob, data.title, signal, async () => {
        const allowed=await readSession();
        if (signal.aborted) return;
        if (!allowed) { close(); return; }
        if (typeof view.avisDesktop?.printBankDocument === 'function') view.avisDesktop.printBankDocument();
        else view.print();
      });
      if (signal.aborted) return;
      displayed = true;
      await check();
    } catch { close(); }
  };
  session.onmessage = ({data}) => {
    if (data?.type === 'signed-out' || data?.type === 'session-changed') close();
  };
  view.addEventListener('pagehide', () => close(), {once:true, signal});
  view.addEventListener('focus', () => void check(), {signal});
  root.addEventListener('visibilitychange', () => {
    if (root.hidden) { ++sequence; content.hidden = true; }
    else void check();
  }, {signal});
  await check();
}

async function renderPdf(root, target, blob, title, signal, print) {
  const engine = await import('/pdf.min.mjs');
  if (signal.aborted) return;
  engine.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
  const data = new Uint8Array(await blob.arrayBuffer());
  if (signal.aborted) return;
  const task = engine.getDocument({data, isEvalSupported:false});
  signal.addEventListener('abort', () => { void task.destroy().catch(() => {}); }, {once:true});
  const pdf = await task.promise;
  if (signal.aborted) return;
  const button = root.createElement('button');
  button.type = 'button';
  button.textContent = 'Print';
  button.className = 'fin-document-print';
  button.onclick = print;
  target.setAttribute('aria-label', String(title || 'Document'));
  target.append(button);
  // Keep the PDF bytes in memory only. Rasterise one page at a time and
  // release its drawing surface before constructing the next.
  for (let index = 1; index <= pdf.numPages; index++) {
    const page = await pdf.getPage(index);
    if (signal.aborted) return;
    const base = page.getViewport({scale:1});
    const viewport = page.getViewport({scale:Math.min(2, 2000 / Math.max(base.width, base.height))});
    const canvas = root.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({canvas, canvasContext:canvas.getContext('2d'), viewport}).promise;
    if (signal.aborted) return;
    const image = root.createElement('img');
    // Keep the PDF viewer compatible with the bank's existing img-src policy.
    image.src = canvas.toDataURL('image/png');
    image.alt = 'Page ' + index + ' of ' + pdf.numPages;
    await image.decode();
    canvas.width = canvas.height = 0;
    page.cleanup();
    if (signal.aborted) return;
    target.append(image);
  }
}
