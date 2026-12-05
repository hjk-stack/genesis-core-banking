import {raiseBankWindow} from './bank-dialog.mjs';

// Each document has one bank desk. A PDF opened by a terminal belongs to the same desk.
export function panelDesk(view) {
 if (view.location?.search === '?window=1' && view.parent && view.parent !== view) {
  try {
   // Document PiP has an about:blank URL but inherits the bank's origin.
   // Reading its document enforces the browser's same-origin policy; comparing
   // URL origins would incorrectly reject this inherited-origin PDF host.
   const desk=view.parent.document, frame=view.frameElement;
   if (frame?.ownerDocument === desk && frame?.dataset.finPanelFrame !== undefined) return desk;
  } catch {}
 }
 return view.document;
}

export function openFinPanel(root, {name, title, hash='', onBeforeClose, onClose}) {
 const view=root.defaultView;
 const existing=[...root.querySelectorAll('[data-fin-panel]')].find(item=>item.dataset.finPanel===name);
 if(existing){existing.dispatchEvent(new view.Event('fin-panel-focus'));return existing;}
 const panel=root.createElement('section'), frame=root.createElement('iframe');
 const controls=root.createElement('div'), close=root.createElement('button'), grip=root.createElement('span');
 const minimize=root.createElement('button'),zoom=root.createElement('button');
 if(hash.startsWith('#avis-pdf-'))panel.setAttribute('data-fin-pdf','');
 panel.dataset.finPanel=name;panel.className='fin-floating-panel';panel.tabIndex=-1;
 panel.setAttribute('role','dialog');panel.setAttribute('aria-label',title);
 controls.className='fin-floating-controls';
 function button(control,action,label,symbol) {
  control.type='button';control.dataset.action=action;control.textContent=symbol;
  control.title=label+' '+title;control.setAttribute('aria-label',control.title);
 }
 button(close,'close','Close','×');button(minimize,'minimize','Minimise','−');button(zoom,'zoom','Maximise','+');
 function dock() {
  const count=Math.max(1,Math.floor(view.innerWidth/118));
  root.querySelectorAll('[data-fin-panel][data-minimized]').forEach((item,index)=>{
   item.style.setProperty('--dock-left',(index%count*118+4)+'px');
   item.style.setProperty('--dock-bottom',(Math.floor(index/count)*40+4)+'px');
  });
 }
 function restore() {
  panel.removeAttribute('data-minimized');frame.hidden=false;zoom.disabled=false;
  button(minimize,'minimize','Minimise','−');dock();
 }
 minimize.onclick=()=>{
  if(panel.hasAttribute('data-minimized')){restore();return;}
  panel.setAttribute('data-minimized','');frame.hidden=true;zoom.disabled=true;
  button(minimize,'minimize','Restore','+');dock();
 };
 zoom.onclick=()=>{
  const full=panel.toggleAttribute('data-maximized');
  button(zoom,'zoom',full?'Restore size of':'Maximise',full?'−':'+');
  zoom.setAttribute('aria-pressed',String(full));
 };
 panel.addEventListener('fin-panel-focus',()=>{restore();raiseBankWindow(panel);panel.focus();});
 grip.className='fin-floating-grip';grip.title='Move '+title;grip.setAttribute('aria-hidden','true');
 frame.dataset.finPanelFrame='';frame.title=title;frame.src='/fin-terminal?window=1'+hash;
 // Pointer and focus events inside a terminal or a PDF stay in its own document.
 frame.addEventListener('load',()=>{
  const content=frame.contentDocument;
  if(!content)return;
  for(const type of ['pointerdown','focusin'])content.addEventListener(type,()=>raiseBankWindow(panel),true);
 });
 let closing=false;
 const remove=()=>{
  if (closing || !panel.isConnected) return;
  closing=true;
  onBeforeClose?.();
  view.removeEventListener('resize', fit);
  panel.remove();dock();onClose?.();
 };
 const fit=()=>{
  dock();
  if (!panel.style.left || panel.hasAttribute('data-minimized') || panel.hasAttribute('data-maximized')) return;
  const r=panel.getBoundingClientRect();
  panel.style.left=Math.max(0,Math.min(r.left,view.innerWidth-r.width))+'px';
  panel.style.top=Math.max(0,Math.min(r.top,view.innerHeight-r.height))+'px';
 };
 close.onclick=remove;
 grip.onpointerdown=event=>{
  if(event.button!==0 || panel.hasAttribute('data-minimized') || panel.hasAttribute('data-maximized'))return;
  const rect=panel.getBoundingClientRect(), x=event.clientX, y=event.clientY;
  grip.setPointerCapture(event.pointerId);
  grip.onpointermove=move=>{
   if(move.pointerId!==event.pointerId)return;
   panel.style.transform='none';
   panel.style.left=Math.max(0,Math.min(view.innerWidth-rect.width,rect.left+move.clientX-x))+'px';
   panel.style.top=Math.max(0,Math.min(view.innerHeight-rect.height,rect.top+move.clientY-y))+'px';
  };
  grip.onlostpointercapture=()=>{grip.onpointermove=null;};
 };
 panel.addEventListener('fin-panel-close',remove);
 view.addEventListener('resize',fit);
 controls.append(close,minimize,zoom,grip);panel.append(frame,controls);root.body.append(panel);raiseBankWindow(panel);panel.focus();
 return panel;
}
