// A finished PDF (a transaction slip or the interbank protocol) shown in its own free-floating window, over the page, without a
// browser address bar and without a header or a white frame around it - only the PDF floats, with a print option (the bank owner:
// "convert into free floating popup window without address bar ... here must be the print option"; "Remove the header text and the
// white framed window and only popup free floating the pdf"). No download is forced.
// Every style is set through the CSSOM (element.style), never an injected <style> or a style="" attribute, because the page's
// Content-Security-Policy (style-src 'self') blocks those but allows programmatic styles.
const esc=value=>String(value).replace(/[&<>"]/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[character]));

export function openPdfWindow(root,blob,{title='Document'}={}){
 const view=root.defaultView||globalThis,url=view.URL.createObjectURL(blob);
 const own=root.createElement('dialog');own.setAttribute('aria-label',title);
 // The floating window itself: fixed over the page, large and readable, white to the edge like the document it holds, no border and
 // no black (the bank owner: "Remove the black pdf handling window").
 own.style.cssText='position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(900px,94vw);height:min(90vh,1150px);'
  +'max-width:94vw;max-height:92vh;margin:0;padding:0;border:none;border-radius:0;outline:none;box-shadow:none;background:#ffffff;'
  +'overflow:hidden;z-index:2147483000;display:flex;flex-direction:column';
 // A thin strip, the colour of the page, holds only the print and close buttons - no title text (the bank owner: "Remove the header
 // text").
 const bar=root.createElement('div');bar.style.cssText='display:flex;justify-content:flex-end;gap:8px;padding:2px 4px;background:#ffffff;cursor:move;touch-action:none;flex:0 0 auto';
 const print=root.createElement('button'),shut=root.createElement('button');
 print.type='button';print.textContent='Print';
 shut.type='button';shut.setAttribute('aria-label','Close');shut.textContent='✕';
 for(const button of [print,shut])button.style.cssText='background:#eceef1;color:#1a1b1f;border:1px solid #d7d9df;border-radius:7px;padding:7px 14px;font:600 13px Inter,Arial,sans-serif;cursor:pointer';
 bar.append(print,shut);
 // The PDF fills the rest of the window, edge to edge, white, no frame.
 const frame=root.createElement('iframe');frame.title=esc(title);
 frame.style.cssText='flex:1 1 auto;width:100%;border:none;outline:none;background:#ffffff;display:block';
 own.append(bar,frame);root.body.append(own);own.show();
 const close=()=>{try{view.URL.revokeObjectURL(url);}catch{/* already gone */}own.remove();};
 own.oncancel=event=>{event.preventDefault();close();};
 shut.onclick=close;
 // The print option: the browser's print dialog on the PDF itself; where the frame cannot be reached, the window.
 print.onclick=()=>{try{frame.contentWindow.focus();frame.contentWindow.print();}catch{try{view.print();}catch{/* nothing to print */}}};
 // Moved by its strip, kept on the screen; once moved, it is pinned by its corner (the centring transform is dropped).
 bar.onpointerdown=event=>{
  if(event.button!==0||event.target.closest('button'))return;
  const box=own.getBoundingClientRect();own.style.transform='none';own.style.left=box.left+'px';own.style.top=box.top+'px';
  const startX=event.clientX,startY=event.clientY;bar.setPointerCapture(event.pointerId);
  bar.onpointermove=move=>{if(!bar.hasPointerCapture(move.pointerId))return;
   own.style.left=Math.max(0,Math.min(view.innerWidth-box.width,box.left+move.clientX-startX))+'px';
   own.style.top=Math.max(0,Math.min(view.innerHeight-box.height,box.top+move.clientY-startY))+'px';};
  const release=move=>{if(bar.hasPointerCapture(move.pointerId))bar.releasePointerCapture(move.pointerId);bar.onpointermove=null;};
  bar.onpointerup=release;bar.onpointercancel=release;
 };
 // iOS Safari does not render PDFs in iframes from blob: URLs; a base64 data URL works everywhere.
 const iOS=/iPad|iPhone|iPod/.test(view.navigator?.userAgent)||(view.navigator?.platform==='MacIntel'&&view.navigator?.maxTouchPoints>1);
 if(iOS){const reader=new view.FileReader();reader.onload=()=>{frame.src=reader.result;};reader.readAsDataURL(blob);}
 else frame.src=url;
 return {dialog:own,close};
}
