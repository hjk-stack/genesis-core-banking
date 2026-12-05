// Each document has one bank desk. A PDF opened by a terminal belongs to the same desk.
export function panelDesk(view) {
 if (view.location?.search === '?window=1' && view.parent && view.parent !== view) {
  try {
   if (view.parent.location.origin === view.location.origin && view.frameElement?.dataset.finPanelFrame !== undefined)
    return view.parent.document;
  } catch {}
 }
 return view.document;
}

export function openFinPanel(root, {name, title, hash='', onClose}) {
 const view=root.defaultView;
 const existing=[...root.querySelectorAll('[data-fin-panel]')].find(item=>item.dataset.finPanel===name);
 if(existing){existing.focus();return existing;}
 const panel=root.createElement('section'), frame=root.createElement('iframe');
 const controls=root.createElement('div'), close=root.createElement('button'), grip=root.createElement('span');
 panel.dataset.finPanel=name;panel.className='fin-floating-panel';panel.tabIndex=-1;
 panel.setAttribute('role','dialog');panel.setAttribute('aria-label',title);
 controls.className='fin-floating-controls';
 close.type='button';close.textContent='×';close.setAttribute('aria-label','Close '+title);
 grip.className='fin-floating-grip';grip.title='Move '+title;grip.setAttribute('aria-hidden','true');
 frame.dataset.finPanelFrame='';frame.title=title;frame.src='/fin-terminal?window=1'+hash;
 const remove=()=>{
  if (!panel.isConnected) return;
  view.removeEventListener('resize', fit);
  panel.remove();onClose?.();
 };
 const fit=()=>{
  if (!panel.style.left) return;
  const r=panel.getBoundingClientRect();
  panel.style.left=Math.max(0,Math.min(r.left,view.innerWidth-r.width))+'px';
  panel.style.top=Math.max(0,Math.min(r.top,view.innerHeight-r.height))+'px';
 };
 close.onclick=remove;
 grip.onpointerdown=event=>{
  if(event.button!==0)return;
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
 controls.append(close,grip);panel.append(frame,controls);root.body.append(panel);panel.focus();
 return panel;
}
