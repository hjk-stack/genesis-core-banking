// Reported directly, with a picture of the FinTerminal's floating window and the browser's black bar over it (9 Dec): "Try
// to remove the black header. The x must be on the page not in the black header", and of the way Google describes for a
// window without it: "Ok make the bank in that". That black bar belongs to the browser's floating window and no page can take
// it off. The bank says of itself, as avis.land does, that it may open in a window of its own: opened so from Chrome or Edge
// on a computer, its pages have no tabs, no address and no bar of the browser's - the window keeps only the computer's own
// buttons, and the FinTerminal opens as one more such window (public/fin-terminal-switch.mjs). Its name is given blank
// there, so no text stands above the page (avis.land's title-bar.mjs: "No address bar, and remove the app's name");
// phones and every other browser read "AVISPay".
export const BLANK_APP_NAME='⠀';
export const installedAppName=(agent='')=>
 /Chrome\/|Edg\//.test(agent)&&/Windows NT|Macintosh|X11|CrOS/.test(agent)&&!/Mobile|Android|iPhone|iPad/.test(agent)?BLANK_APP_NAME:'AVISPay';

export function bankAppManifest(agent=''){
 const name=installedAppName(String(agent||''));
 return {id:'/',name,short_name:name,start_url:'/',scope:'/',
  // On a computer the window has no title bar and the page itself runs up to its top edge; everywhere else it opens as before.
  display:'standalone',display_override:['window-controls-overlay'],background_color:'#ffffff',theme_color:'#ffffff',
  // The standard AVIS emblem, the same two files as avis.land's own.
  icons:[{src:'/app-icon-192.png',sizes:'192x192',type:'image/png',purpose:'any maskable'},
   {src:'/app-icon-512.png',sizes:'512x512',type:'image/png',purpose:'any maskable'}]};
}
