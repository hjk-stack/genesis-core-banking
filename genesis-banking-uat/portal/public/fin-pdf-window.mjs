// A finished PDF (a transaction slip or the interbank protocol) shown in its own free-floating window, without a browser address bar,
// with the print option inside it (the bank owner: "convert into free floating popup window without address bar ... here must be the
// print option"). It is the same floating reader the IP-handler proof already uses (public/checkout-ip.mjs, styles.css
// .ip-proof-dialog): a draggable, resizable dialog with the PDF in a frame and a Print button. No download is forced.
const esc=value=>String(value).replace(/[&<>"]/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[character]));

export function openPdfWindow(root,blob,{title='Document'}={}){
 const view=root.defaultView||globalThis,url=view.URL.createObjectURL(blob);
 const own=root.createElement('dialog');own.className='ip-proof-dialog fin-pdf-window';
 own.innerHTML='<div class="dialog-heading ip-proof-handle"><h2>'+esc(title)+'</h2>'
  +'<button type="button" class="close" aria-label="Close">×</button></div>'
  +'<div class="ip-proof-toolbar"><button type="button" data-fin-pdf-print>Print</button></div>'
  +'<iframe title="'+esc(title)+'"></iframe>';
 root.body.append(own);own.show();
 const handle=own.querySelector('.ip-proof-handle'),frame=own.querySelector('iframe');
 const close=()=>{try{view.URL.revokeObjectURL(url);}catch{/* already gone */}own.remove();};
 own.oncancel=event=>{event.preventDefault();close();};
 own.querySelector('.close').onclick=close;
 // The print option inside the window: the browser's print dialog on the PDF itself; where the frame cannot be reached, the window.
 own.querySelector('[data-fin-pdf-print]').onclick=()=>{try{frame.contentWindow.focus();frame.contentWindow.print();}catch{try{view.print();}catch{/* nothing to print */}}};
 // Moved by its header, kept on the screen (the same as the IP-handler reader).
 handle.onpointerdown=event=>{
  if(event.button!==0||event.target.closest('button'))return;
  const box=own.getBoundingClientRect(),startX=event.clientX,startY=event.clientY;handle.setPointerCapture(event.pointerId);
  handle.onpointermove=move=>{if(!handle.hasPointerCapture(move.pointerId))return;own.style.margin='0';
   own.style.left=Math.max(0,Math.min(view.innerWidth-box.width,box.left+move.clientX-startX))+'px';
   own.style.top=Math.max(0,Math.min(view.innerHeight-box.height,box.top+move.clientY-startY))+'px';};
  const release=move=>{if(handle.hasPointerCapture(move.pointerId))handle.releasePointerCapture(move.pointerId);handle.onpointermove=null;};
  handle.onpointerup=release;handle.onpointercancel=release;
 };
 frame.src=url;
 return {dialog:own,close};
}
