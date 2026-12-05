import {startFinTerminal, signInOf} from './fin-terminal.mjs';
import {raiseBankWindow} from './bank-dialog.mjs';

const SESSION_CHANNEL = 'avis-fin-terminal-session';
const sessionKey = session => JSON.stringify([session.username ?? '', session.customerUserId ?? null, session.csrf ?? '']);
const ended = () => Object.assign(new Error('The FinTerminal session ended.'), {name:'AbortError'});

// The editors and their closures belong to the Payments page's lifetime. Only
// their original DOM moves to the external document; closing it never reloads
// the composer or installs a second set of form listeners.
function terminalScope(parent, terminal, fetcher, unauthorized) {
  let target = null, disposed = false;
  const events = new parent.EventTarget(), viewEvents = new parent.EventTarget();
  const abort = new parent.AbortController();
  const timers = new Map(), frames = new Map(), observers = new Set(), channels = new Set(), listeners = [];
  let frameId = 0;
  const active = () => !!target && !target.closed && !disposed;
  const notify = (emitter, type) => emitter.dispatchEvent(new parent.Event(type));
  const visibility = () => notify(events, 'visibilitychange');
  const focus = () => notify(viewEvents, 'focus');
  const listen = (emitter, type, callback, options) => {
    emitter.addEventListener(type, callback, options);
    listeners.push(() => emitter.removeEventListener(type, callback, options));
  };
  async function guardedFetch(path, init = {}) {
    if (disposed) throw ended();
    const request = new parent.AbortController();
    const cancel = () => request.abort();
    abort.signal.addEventListener('abort', cancel, {once:true});
    init.signal?.addEventListener('abort', cancel, {once:true});
    if (init.signal?.aborted) cancel();
    try {
      const response = await fetcher(path, {...init, signal:request.signal});
      if (disposed) throw ended();
      if (response.status === 401) { unauthorized(); throw ended(); }
      if (response.status === 403 && typeof response.clone === 'function') {
        const problem = await response.clone().json().catch(() => ({}));
        if (disposed) throw ended();
        if (problem?.code === 'FIN_TERMINAL_ACCESS') { unauthorized(); throw ended(); }
      }
      return response;
    } finally {
      abort.signal.removeEventListener('abort', cancel);
      init.signal?.removeEventListener('abort', cancel);
    }
  }
  const overrides = {
    fetch:guardedFetch,
    setTimeout(callback, delay, ...args) {
      if (disposed) return 0;
      const id = parent.setTimeout(() => { timers.delete(id); if (!disposed) callback(...args); }, delay);
      timers.set(id, 'timeout'); return id;
    },
    clearTimeout(id) { parent.clearTimeout(id); timers.delete(id); },
    setInterval(callback, delay, ...args) {
      if (disposed) return 0;
      const id = parent.setInterval(() => { if (active() && root.visibilityState !== 'hidden') callback(...args); }, delay);
      timers.set(id, 'interval'); return id;
    },
    clearInterval(id) { parent.clearInterval(id); timers.delete(id); },
    requestAnimationFrame(callback) {
      if (!active()) return 0;
      const host = target, id = ++frameId;
      const handle = host.requestAnimationFrame(time => { frames.delete(id); if (!disposed && target === host) callback(time); });
      frames.set(id, {host, handle}); return id;
    },
    cancelAnimationFrame(id) {
      const frame = frames.get(id); if (frame) frame.host.cancelAnimationFrame(frame.handle); frames.delete(id);
    },
    addEventListener(type, callback, options) { listen(viewEvents, type, callback, options); },
    removeEventListener(type, callback, options) { viewEvents.removeEventListener(type, callback, options); },
    // Neither bank navigation nor the native application host belongs to this
    // browser runtime. PDF actions use the currently attached FIN document.
    avisDesktop:undefined, avisWindowClose:undefined, frameElement:null, opener:null,
  };
  for (const name of ['MutationObserver', 'ResizeObserver']) if (typeof parent[name] === 'function') {
    overrides[name] = function(callback) {
      if (disposed) return {observe(){},disconnect(){},unobserve(){},takeRecords(){return [];}};
      const observer = new parent[name]((...args) => { if (!disposed) callback(...args); });
      observers.add(observer); return observer;
    };
  }
  if (typeof parent.BroadcastChannel === 'function') overrides.BroadcastChannel = function(name) {
    const channel = new parent.BroadcastChannel(name); channels.add(channel); return channel;
  };
  const view = new Proxy(overrides, {get(object, name) {
    if (Object.hasOwn(object, name)) return object[name];
    if (name === 'document') return active() ? target.document : parent.document;
    if (name === 'location') return new URL('/fin-terminal' + (active() ? '' : '#fin-closed'), parent.location.href);
    if (name === 'top' || name === 'parent' || name === 'self' || name === 'window') return view;
    if (name === 'closed') return !active();
    if (name === 'focus') return () => { if (active()) target.focus(); };
    if (name === 'innerWidth' || name === 'innerHeight' || name === 'devicePixelRatio') return (target || parent)[name];
    const value = parent[name];
    return typeof value === 'function' ? value.bind(parent) : value;
  }});
  const root = {
    defaultView:view,
    querySelector(selector) { return terminal.matches(selector) ? terminal : terminal.querySelector(selector); },
    querySelectorAll(selector) { return terminal.matches(selector) ? [terminal, ...terminal.querySelectorAll(selector)] : terminal.querySelectorAll(selector); },
    createElement(...args) { return parent.document.createElement(...args); },
    createTextNode(...args) { return parent.document.createTextNode(...args); },
    get activeElement() { return active() ? target.document.activeElement : null; },
    get visibilityState() { return active() ? target.document.visibilityState : 'hidden'; },
    get hidden() { return root.visibilityState === 'hidden'; },
    hasFocus() { return active() && target.document.hasFocus(); },
    addEventListener(type, callback, options) { listen(type === 'visibilitychange' ? events : terminal, type, callback, options); },
    removeEventListener(type, callback, options) { (type === 'visibilitychange' ? events : terminal).removeEventListener(type, callback, options); },
  };
  function detach() {
    if (!target) return;
    target.document.removeEventListener('visibilitychange', visibility);
    target.removeEventListener('focus', focus);
    target = null;
    visibility();
    // Existing PDF channels release their document when the external FIN closes.
    notify(viewEvents, 'pagehide');
    for (const id of [...frames.keys()]) overrides.cancelAnimationFrame(id);
  }
  return {
    root, view, fetcher:guardedFetch,
    attach(next) {
      if (disposed) throw ended();
      target = next;
      target.document.addEventListener('visibilitychange', visibility);
      target.addEventListener('focus', focus);
      visibility();
    },
    detach,
    dispose() {
      if (disposed) return;
      detach(); disposed = true; abort.abort();
      for (const [id, kind] of timers) kind === 'interval' ? parent.clearInterval(id) : parent.clearTimeout(id);
      timers.clear();
      for (const observer of observers) observer.disconnect(); observers.clear();
      for (const channel of channels) channel.close(); channels.clear();
      for (const remove of listeners) remove(); listeners.length = 0;
    },
  };
}

export function createFinWindowController({
  root = document, view = root.defaultView, fetcher = (...args) => view.fetch(...args),
  canOpen = () => true, onState = () => {}, onError = () => {},
  initialize = startFinTerminal,
} = {}) {
  const storage = root.createElement('template');
  let terminal = null, scope = null, runtime = null, runtimePromise = null, identity = null;
  let child = null, pending = null, launchAbort = null, childBinding = null;
  let generation = 0, pageActive = true, disposed = false, saved = null, lastFocused = null;
  const paint = () => onState({open:!!child && !child.closed && !!terminal && terminal.isConnected, pending:!!pending});
  const focusEditor = event => { if (terminal?.contains(event.target)) lastFocused = event.target; };
  function capture() {
    if (!terminal) return null;
    const document = terminal.ownerDocument, element = terminal.contains(document.activeElement) ? document.activeElement : lastFocused;
    return {element, start:element?.selectionStart, end:element?.selectionEnd, direction:element?.selectionDirection,
      scroll:[document.scrollingElement || document.documentElement, ...terminal.querySelectorAll('*')]
        .filter(node => node.scrollTop || node.scrollLeft).map(node => [node === document.scrollingElement || node === document.documentElement ? null : node, node.scrollTop, node.scrollLeft])};
  }
  function restore(target) {
    if (child !== target || !terminal || target.closed) return;
    const element = saved?.element;
    if (element && terminal.contains(element)) {
      element.focus({preventScroll:true});
      if (Number.isInteger(saved.start) && typeof element.setSelectionRange === 'function') {
        try { element.setSelectionRange(saved.start, saved.end, saved.direction || 'none'); } catch {}
      }
    }
    for (const [node, top, left] of saved?.scroll || []) {
      const scroll = node || target.document.scrollingElement || target.document.documentElement;
      scroll.scrollTop = top; scroll.scrollLeft = left;
    }
  }
  function release(target) {
    if (child !== target) return;
    if (terminal?.ownerDocument === target.document && terminal.isConnected) saved = capture();
    if (childBinding) {
      target.removeEventListener('pagehide', childBinding);
      childBinding = null;
    }
    scope?.detach();
    // PDFs keep their existing renderer, scoped inside the external FIN document.
    target.document.querySelectorAll('[data-fin-panel]').forEach(panel => panel.dispatchEvent(new target.Event('fin-panel-close')));
    if (terminal) storage.content.append(terminal);
    child = null;
    paint();
  }
  function close() {
    ++generation;
    launchAbort?.abort(); launchAbort = null; pending = null;
    const target = child;
    if (target) { release(target); if (!target.closed) target.close(); }
    paint();
  }
  function discardTerminal() {
    runtime?.dispose(); scope?.dispose();
    terminal?.removeEventListener('focusin', focusEditor);
    storage.content.replaceChildren(); terminal?.remove();
    terminal = scope = runtime = runtimePromise = identity = saved = lastFocused = null;
  }
  function reset() { close(); discardTerminal(); }
  function revoke() { reset(); onError('FinTerminal access is required for this session.'); }

  function styles(target, signal) {
    const doc = target.document;
    doc.title = 'FinTerminal ISO 20022'; doc.documentElement.lang = 'en';
    const meta = doc.createElement('meta'); meta.name = 'viewport'; meta.content = 'width=device-width, initial-scale=1'; doc.head.append(meta);
    return Promise.all(['/fin-terminal.css', '/fin-panel.css'].map(path => new Promise((resolve, reject) => {
      const link = doc.createElement('link'); link.rel = 'stylesheet'; link.href = new URL(path, view.location.href).href;
      const finish = error => {
        view.clearTimeout(timer); signal.removeEventListener('abort', cancelled);
        link.removeEventListener('load', loaded); link.removeEventListener('error', failed);
        if (error) reject(error); else resolve();
      };
      const loaded = () => finish(), failed = () => finish(new Error('The FIN layout did not load. Open FinTerminal to retry.'));
      const cancelled = () => finish(ended());
      const timer = view.setTimeout(failed, 20000);
      link.addEventListener('load', loaded); link.addEventListener('error', failed);
      signal.addEventListener('abort', cancelled, {once:true});
      if (signal.aborted) { cancelled(); return; }
      doc.head.append(link);
    })));
  }

  async function launch(serial, requested, abort) {
    let target;
    const current = () => !disposed && pageActive && serial === generation && !abort.signal.aborted;
    try {
      target = await requested;
      if (!current() || !target || target.closed) {
        if (target && target !== child && !target.closed) target.close();
        return false;
      }
      child = target;
      childBinding = () => { if (child === target) close(); };
      target.addEventListener('pagehide', childBinding);
      const fetchForLaunch = (path, init = {}) => fetcher(path, {...init, signal:abort.signal});
      const session = await signInOf(fetchForLaunch);
      if (!current()) return false;
      if (!session) {
        if (session === null) discardTerminal();
        throw new Error(session === null ? 'FinTerminal access is required for this session.' : 'The bank session could not be checked. Open FinTerminal to retry.');
      }
      if (identity && identity !== sessionKey(session)) discardTerminal();
      if (terminal) {
        // A retained editor still needs the server's full named FIN grant.
        // /api/session exposes the presentation flag, but this protected route
        // also checks the current principal and name before any DOM is shown.
        let access;
        try { access = await fetchForLaunch('/api/fin-terminal/access', {credentials:'same-origin', cache:'no-store'}); }
        catch { throw new Error('FinTerminal access could not be checked. Open FinTerminal to retry.'); }
        if (!current()) return false;
        if (!access.ok) {
          const problem = await access.json().catch(() => ({}));
          if (!current()) return false;
          const denied = access.status === 401 || (access.status === 403 && problem?.code === 'FIN_TERMINAL_ACCESS');
          if (denied) discardTerminal();
          throw new Error(denied ? 'FinTerminal access is required for this session.' : 'FinTerminal access could not be checked. Open FinTerminal to retry.');
        }
      } else {
        const response = await fetchForLaunch('/fin-terminal', {credentials:'same-origin', cache:'no-store', headers:{accept:'text/html'}});
        if (!response.ok) throw new Error([401,403].includes(response.status) ? 'FinTerminal access is required for this session.' : 'FinTerminal could not load. Open FinTerminal to retry.');
        const html = await response.text();
        if (!current()) return false;
        const source = new view.DOMParser().parseFromString(html, 'text/html').querySelector('[data-fin-terminal]');
        if (!source) throw new Error('FinTerminal could not load. Open FinTerminal to retry.');
        terminal = root.importNode(source, true); terminal.hidden = true;
        storage.content.append(terminal);
        terminal.addEventListener('focusin', focusEditor);
        identity = sessionKey(session);
        const owner = terminalScope(view, terminal, fetcher, () => { if (scope === owner) revoke(); });
        scope = owner;
      }
      await styles(target, abort.signal);
      if (!current()) return false;
      scope.attach(target);
      if (!runtime) {
        const owner = scope;
        runtimePromise ??= Promise.resolve().then(() => {
          if (scope !== owner) throw ended();
          return initialize({root:owner.root, fetcher:owner.fetcher, windowApi:owner.view,
            host:{session, onRevoke:() => { if (scope === owner) revoke(); },
              acceptSession:next => scope === owner && identity === sessionKey(next), isCurrent:() => scope === owner && !disposed}});
        }).then(created => { if (scope === owner) runtime = created; else created?.dispose(); return created; }, reason => {
          // A partially initialized composer may already have element listeners.
          // Destroy its entire scope before retrying; never touch a newer one.
          if (scope === owner) discardTerminal();
          throw reason;
        });
        await runtimePromise;
      } else await runtime.check(session);
      if (!current() || !terminal || target.closed) return false;
      target.document.body.append(terminal);
      // An open registration dialog moves with its fields. Reattach the bank's
      // existing document-level Escape/drag handlers to this new PiP document.
      for (const dialog of terminal.querySelectorAll('dialog[open][data-bank-window]')) raiseBankWindow(dialog);
      restore(target);
      paint();
      return true;
    } catch (reason) {
      if (!current()) return false;
      if (target && child === target) release(target);
      if (target && !target.closed) target.close();
      onError(reason?.name === 'NotAllowedError' ? 'The browser did not allow the FIN window. Open FinTerminal to retry.' : reason?.message || 'The browser did not open FinTerminal. Try again.');
      abort.abort();
      return false;
    } finally {
      if (!current() && target && target !== child && !target.closed) target.close();
    }
  }

  function open() {
    if (disposed || !pageActive) return Promise.resolve(false);
    if (canOpen() !== true) { reset(); onError('FinTerminal access is required for this session.'); return Promise.resolve(false); }
    if (pending) return pending;
    if (child && !child.closed) { child.focus(); return Promise.resolve(true); }
    if (child) release(child);
    const pip = view.documentPictureInPicture;
    onError('');
    if (view.top !== view || typeof pip?.requestWindow !== 'function') {
      onError('This browser does not support an external FIN window.'); return Promise.resolve(false);
    }
    if (pip.window && !pip.window.closed) {
      onError('Close the other floating window before opening FinTerminal.'); return Promise.resolve(false);
    }
    const serial = ++generation, abort = new view.AbortController(); launchAbort = abort;
    let requested;
    // The request runs in the original click, before any permission fetch or
    // module initialization can consume the browser's transient activation.
    try { requested = pip.requestWindow({width:1024, height:720, disallowReturnToOpener:true}); }
    catch (reason) { requested = Promise.reject(reason); }
    const request = launch(serial, requested, abort).finally(() => {
      if (pending !== request) return;
      pending = null; launchAbort = null; paint();
    });
    pending = request; paint(); return request;
  }
  const pagehide = event => { pageActive = false; if (event.persisted) close(); else dispose(); };
  const pageshow = event => { if (event.persisted && !disposed) pageActive = true; };
  async function sessionChanged() {
    const owner = scope, key = identity;
    close();
    if (!owner) return;
    const serial = generation, session = await signInOf(fetcher);
    if (disposed || generation !== serial || scope !== owner) return;
    // Another tab can announce the same restored sign-in. Keep that draft
    // inert; only a new, authorized click may display it again.
    if (session === null || (session && sessionKey(session) !== key)) discardTerminal();
  }
  let sessionChannel;
  if (typeof view.BroadcastChannel === 'function') {
    sessionChannel = new view.BroadcastChannel(SESSION_CHANNEL);
    sessionChannel.onmessage = ({data}) => {
      if (data?.type === 'signed-out') reset();
      else if (data?.type === 'session-changed') void sessionChanged();
    };
  }
  function dispose() {
    if (disposed) return;
    reset(); disposed = true; pageActive = false;
    sessionChannel?.close();
    view.removeEventListener('pagehide', pagehide); view.removeEventListener('pageshow', pageshow);
  }
  view.addEventListener('pagehide', pagehide); view.addEventListener('pageshow', pageshow);
  return {open, close, reset, dispose};
}
