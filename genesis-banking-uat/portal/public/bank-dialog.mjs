// Service forms keep their own close, save and cancel handlers. Confirmation prompts
// keep their native modal focus boundary while their headings can still be moved.
const desks=new WeakMap();
const headingSelector='header,.dialog-heading,.payment-heading,.account-window-handle,.fu-head,h1,h2';

function bindDesk(doc) {
 if(desks.has(doc))return desks.get(doc);
 const view=doc.defaultView;
 let front=10001;
 const raise=dialog=>{if((dialog?.open || dialog?.hasAttribute('data-fin-panel')) && Number(dialog.style.zIndex)!==front)dialog.style.zIndex=String(++front);};
 desks.set(doc,raise);
 for(const type of ['pointerdown','focusin'])doc.addEventListener(type,event=>{
  raise(event.target.closest?.('dialog[data-bank-window],[data-fin-panel]'));
 },true);
 doc.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.key!=='Escape'||doc.querySelector('dialog:modal'))return;
  const windows=[...doc.querySelectorAll('dialog[open][data-bank-window],[data-fin-panel]:not([data-minimized])')];
  const dialog=windows.sort((a,b)=>Number(b.style.zIndex)-Number(a.style.zIndex))[0];
  if(!dialog?.matches('dialog[data-bank-window]'))return;
  event.preventDefault();
  if(dialog.dispatchEvent(new view.Event('cancel',{cancelable:true})) && dialog.open)dialog.close();
 });
 doc.addEventListener('pointerdown',event=>{
  if(event.button!==0||event.target.closest('button,input,textarea,select,a,[contenteditable]'))return;
  const dialog=event.target.closest('dialog[open][data-bank-window]');
  const handle=dialog?.querySelector(headingSelector);
  if(!handle||!handle.contains(event.target)||handle.onpointerdown)return;
  const rect=dialog.getBoundingClientRect(),x=event.clientX,y=event.clientY;
  handle.setPointerCapture(event.pointerId);
  function move(e) {
   if(e.pointerId!==event.pointerId)return;
   dialog.style.margin='0';dialog.style.right='auto';dialog.style.bottom='auto';
   dialog.style.left=Math.max(0,Math.min(view.innerWidth-rect.width,rect.left+e.clientX-x))+'px';
   dialog.style.top=Math.max(0,Math.min(view.innerHeight-rect.height,rect.top+e.clientY-y))+'px';
  }
  handle.addEventListener('pointermove',move);
  handle.addEventListener('lostpointercapture',()=>handle.removeEventListener('pointermove',move),{once:true});
 });
 return raise;
}

export function raiseBankWindow(windowElement){
 bindDesk(windowElement.ownerDocument)(windowElement);
}

export function showBankDialog(dialog,{modal=false}={}) {
 dialog.dataset.bankWindow='';
 if(!dialog.open){
  if(modal)dialog.showModal();
  else if(typeof dialog.show==='function')dialog.show();
  else dialog.open=true;
 }
 raiseBankWindow(dialog);
}
