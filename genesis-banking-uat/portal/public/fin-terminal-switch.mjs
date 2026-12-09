import {createFinWindowController} from './fin-window-controller.mjs';
export const BANK_ORIGIN = 'https://bank.avispay.online';
export const TERMINAL_NAME = 'avis-fin-terminal';
export const SESSION_CHANNEL = 'avis-fin-terminal-session';
const DOCUMENT_FRAGMENT = /^#avis-pdf-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

export function pdfId(hash) {
  return DOCUMENT_FRAGMENT.exec(hash)?.[1] ?? null;
}

export function nativeHost(view) {
  return view.top === view && view.location?.origin === BANK_ORIGIN &&
    typeof view.avisDesktop?.isServiceWindow === 'boolean' && typeof view.avisDesktop.openWindow === 'function' ? view.avisDesktop : null;
}

export function ownedTerminal(view) {
  const host = nativeHost(view);
  return !!host && host.isServiceWindow === true && view.location.pathname === '/fin-terminal' &&
    view.location.search === '?own=1';
}

export function closeOwnWindow(view) {
  if (!ownedTerminal(view)) return;
  if (typeof view.avisDesktop.windowControl === 'function') view.avisDesktop.windowControl('close');
  else view.close();
}

// Reported directly, with a picture of the FinTerminal's floating window and the browser's black bar over it (9 Dec): "Try to
// remove the black header. The x must be on the page not in the black header", and of the way Google describes for a window
// without it: "Ok make the bank in that". The bank opened in a window of its own from Chrome or Edge on a computer
// (src/app-manifest.mjs): no tabs, no address, no bar of the browser's. A phone, a tablet and a browser's tab are not it.
export function installedDesk(view) {
  try { if (view.top !== view) return false; } catch { return false; }
  const agent = String(view.navigator?.userAgent || '');
  return ['standalone', 'window-controls-overlay'].some(mode => view.matchMedia?.('(display-mode: ' + mode + ')')?.matches === true) &&
    /Chrome\/|Edg\//.test(agent) && !/iPhone|iPad|Android|Mobile/i.test(agent) &&
    !(view.navigator?.platform === 'MacIntel' && view.navigator?.maxTouchPoints > 1);
}

// No text stands above a page in that window: its title is kept blank, as avis.land keeps its own windows' (desktop-windows.mjs).
export function blankTitle(view) {
  const doc = view.document, blank = '\u2800';
  const keep = () => { if (doc.title !== blank) doc.title = blank; };
  keep();
  try { new view.MutationObserver(keep).observe(doc.head || doc.documentElement, {subtree:true, childList:true, characterData:true}); } catch {}
}

export function openNative(view, name, hash = '') {
  const host = nativeHost(view);
  if (!host) throw new Error('The native window host is unavailable for this action.');
  if (hash && (!pdfId(hash) || !ownedTerminal(view) || view.location.hash)) throw new Error('Invalid document window.');
  const url = new URL('/fin-terminal?own=1', BANK_ORIGIN);
  url.hash = hash;
  const {availWidth = 1440, availHeight = 900} = view.screen || {};
  const dispatch = hash && typeof host.openBankDocument === 'function'
    ? host.openBankDocument.bind(host) : host.openWindow.bind(host);
  return dispatch(url.href, {name, title:'', width:Math.round(availWidth * 2 / 3), height:Math.round(availHeight * 2 / 3)});
}

// Only a signed-in FinTerminal child responds to a specific desk's probe.
export function terminalPresence(view) {
  if (!ownedTerminal(view) || view.location.hash || !view.BroadcastChannel) return null;
  const id = view.crypto.randomUUID();
  const channel = new view.BroadcastChannel(SESSION_CHANNEL);
  let ready = false, disposed = false;
  channel.onmessage = ({data}) => {
    if (!ready) return;
    if (data?.type === 'terminal-probe' && typeof data.probe === 'string') {
      channel.postMessage({type:'terminal-ready', id, probe:data.probe});
    }
    if (data?.type === 'terminal-close' && data.id === id &&
        view.avisWindowClose?.allow?.() !== false) closeOwnWindow(view);
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (ready) channel.postMessage({type:'terminal-gone', id});
    ready = false;
    channel.close();
  };
  view.addEventListener('pagehide', dispose, {once:true});
  return {ready() { ready = true; }, dispose};
}

// Requested by the bank owner with the FinTerminal ISO 20022 specification: "That must be a further SWITCH to be opened in
// the payments in sovereign admin". Its own section under the Manual IP-Handler, the same switch; the terminal is a window of
// this bank (/fin-terminal) sharing its sign-in.
export const FIN_TERMINAL_PATH='/fin-terminal';
export const FIN_TERMINAL_WINDOW=TERMINAL_NAME;
export const FIN_TERMINAL_CHANNEL=SESSION_CHANNEL;
// A FinTerminal whose sign-in had ended went to the sign-in from here; signed in again, the desk brings it back (app.mjs).
export const FIN_TERMINAL_RETURN='avisFinTerminalAfterSignIn';

export function finTerminalControls(){
 return '<section class="panel ip-admin-controls fin-terminal-controls" data-fin-terminal-controls aria-label="FinTerminal administrator controls">'+
  '<div class="ip-admin-management"><div class="ip-admin-control-title"><h2>FinTerminal ISO 20022</h2><div class="ip-admin-switch-state">'+
  '<button type="button" class="pos-liquid-switch ip-liquid-slider" role="switch" aria-label="FinTerminal ISO 20022" aria-checked="false" data-fin-terminal-switch data-state="CLOSED"><span class="pos-liquid-knob" aria-hidden="true"></span></button></div></div>'+
  '<p class="form-error" role="alert" data-fin-terminal-error></p></div></section>';
}

export function createFinTerminalSwitch({root=document, windowApi=root.defaultView, canOpen=()=>true, fetcher, initialize}={}) {
  let panel, channel, child, probe, interval, deadline, browser, browserOpen=false, browserPending=false, launching = false;
  // The terminal as one more window of the bank's own (installedDesk above): opened by the switch, watched until it is closed.
  let desk = null, deskWatch;
  const deskOpen = () => { try { return !!desk && !desk.closed; } catch { return false; } };
  const error = message => {
    const field = panel?.querySelector('[data-fin-terminal-error]');
    if (field) field.textContent = message;
  };
  function paint() {
    const toggle = panel?.querySelector('[data-fin-terminal-switch]');
    if (!toggle) return;
    toggle.dataset.state = (child || browserOpen || deskOpen()) ? 'ACTIVE' : 'CLOSED';
    toggle.setAttribute('aria-checked', String(!!child || browserOpen || deskOpen()));
    toggle.setAttribute('aria-busy', String(launching || browserPending));
  }
  function stopProbe() {
    windowApi.clearInterval(interval);
    windowApi.clearTimeout(deadline);
    probe = null;
    launching = false;
  }
  function listen() {
    if (channel) return channel;
    channel = new windowApi.BroadcastChannel(SESSION_CHANNEL);
    channel.onmessage = ({data}) => {
      if (data?.type === 'terminal-ready' && probe && data.probe === probe && typeof data.id === 'string') {
        child = data.id;
        stopProbe();
        error('');
      } else if (data?.type === 'terminal-gone' && child === data.id) child = null;
      paint();
    };
    return channel;
  }
  function discover(opening) {
    stopProbe();
    launching = opening;
    const token = windowApi.crypto.randomUUID();
    probe = token;
    const send = () => channel.postMessage({type:'terminal-probe', probe:token});
    send();
    interval = windowApi.setInterval(send, 350);
    deadline = windowApi.setTimeout(() => {
      child = null;
      stopProbe();
      if (opening) error('FinTerminal did not confirm that its window opened.');
      paint();
    }, opening ? 20000 : 3500);
    paint();
    return token;
  }
  function closeDesk() {
    windowApi.clearInterval(deskWatch);
    try { if (deskOpen()) desk.close(); } catch {}
    desk = null;
  }
  // The window keeps its name: asked for again while it is open - after the bank's page was read again, too - the same
  // terminal comes to the front as it is, never read anew over what is written in it.
  function openDesk() {
    if (deskOpen()) { try { desk.focus(); } catch {} return true; }
    const {availWidth = 1440, availHeight = 900, availLeft = 0, availTop = 0} = windowApi.screen || {};
    const width = Math.min(1280, Math.round(availWidth * 2 / 3)), height = Math.min(900, Math.round(availHeight * 0.8));
    const left = Math.max(availLeft, Math.min((windowApi.screenX || 0) + 48, availLeft + availWidth - width));
    const top = Math.max(availTop, Math.min((windowApi.screenY || 0) + 48, availTop + availHeight - height));
    let opened = null;
    try { opened = windowApi.open('', TERMINAL_NAME, 'popup=yes,width=' + width + ',height=' + height + ',left=' + left + ',top=' + top); } catch {}
    if (!opened) { error('The browser did not open FinTerminal. Try again.'); paint(); return false; }
    let fresh = false;
    try { fresh = opened.location.href === 'about:blank'; } catch {}
    try {
      if (fresh) opened.location.replace(new URL(FIN_TERMINAL_PATH, windowApi.location.href).href);
      else opened.focus();
    } catch {}
    desk = opened;
    windowApi.clearInterval(deskWatch);
    deskWatch = windowApi.setInterval(() => { if (!deskOpen()) { closeDesk(); paint(); } }, 400);
    paint();
    return true;
  }
  async function open() {
    if (launching) return;
    error('');
    if(canOpen()!==true){browser?.reset();error('FinTerminal access is required for this session.');return false;}
    let token;
    try {
      if (!nativeHost(windowApi)) {
        if (installedDesk(windowApi)) return openDesk();
        browser ??= createFinWindowController({root,view:windowApi,canOpen,fetcher,initialize,
          onError:error,onState:state=>{browserOpen=state.open;browserPending=state.pending;paint();}});
        return browser.open();
      }
      listen();
      token = discover(true);
      if (await openNative(windowApi, TERMINAL_NAME) === false) throw new Error('The device declined the FinTerminal window.');
    } catch (reason) {
      if (token && token !== probe) return;
      if (child) return;
      stopProbe();
      error(reason.message);
      paint();
    }
  }
  function shut() {
    closeDesk();
    browser?.close();
    if (child) channel?.postMessage({type:'terminal-close', id:child});
    child = null;
    stopProbe();
    paint();
  }
  function refresh() {
    if (channel && !launching) discover(false);
  }
  function bind(container=root) {
    const selector = '[data-fin-terminal-controls]';
    panel = container.matches?.(selector) ? container : container.querySelector?.(selector);
    if (!panel) return;
    panel.querySelector('[data-fin-terminal-switch]').onclick = () => {
      if (browserOpen) shut();
      else if(browserPending)return;
      else if (deskOpen()) { closeDesk(); paint(); }
      else if (child) channel?.postMessage({type:'terminal-close', id:child});
      else void open();
    };
    if (nativeHost(windowApi) && windowApi.BroadcastChannel && !channel) {
      listen();
      refresh();
      windowApi.addEventListener('focus', refresh);
    }
    paint();
  }
  function close() {
    shut();
    // End this controller's session before broadcasting. Its old channel must
    // not deliver our own session change to an immediately reopened terminal.
    browser?.dispose();
    browser = null;
    error('');
    if (windowApi.BroadcastChannel) {
      listen().postMessage({type:'session-changed'});
      channel.close();
      channel = null;
    }
    windowApi.removeEventListener('focus', refresh);
  }
  return {bind, close, open};
}
