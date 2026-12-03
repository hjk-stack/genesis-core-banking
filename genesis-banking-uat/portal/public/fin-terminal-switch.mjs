// Requested by the bank owner with the FinTerminal ISO 20022 specification: "That must be a further SWITCH to be opened in
// the payments in sovereign admin". Its own section under the Manual IP-Handler, the same switch; the terminal is a window of
// this bank (/fin-terminal) sharing its sign-in.
export const FIN_TERMINAL_PATH='/fin-terminal';
export const FIN_TERMINAL_WINDOW='avis-fin-terminal';
export const FIN_TERMINAL_CHANNEL='avis-fin-terminal-session';
// A FinTerminal whose sign-in had ended went to the sign-in from here; signed in again, the desk brings it back (app.mjs).
export const FIN_TERMINAL_RETURN='avisFinTerminalAfterSignIn';

export function finTerminalControls(){
 return '<section class="panel ip-admin-controls fin-terminal-controls" data-fin-terminal-controls aria-label="FinTerminal administrator controls">'+
  '<div class="ip-admin-management"><div class="ip-admin-control-title"><h2>FinTerminal ISO 20022</h2><div class="ip-admin-switch-state">'+
  '<button type="button" class="pos-liquid-switch ip-liquid-slider" role="switch" aria-label="FinTerminal ISO 20022" aria-checked="false" data-fin-terminal-switch data-state="CLOSED"><span class="pos-liquid-knob" aria-hidden="true"></span></button></div></div>'+
  '<p class="form-error" role="alert" data-fin-terminal-error></p></div></section>';
}

// A browser hands only this public route to the native app. The bank admits the
// operator in its own session before rendering the terminal or answering an API.
export function createFinTerminalSwitch({root=document,windowApi=root.defaultView}={}){
 let panel=null,channel=null,active=false;
 const native=windowApi.avisDesktop?.isElectron && typeof windowApi.avisDesktop.openWindow==='function';
 const mobile=()=>/Android|iPhone|iPad|iPod/i.test(windowApi.navigator?.userAgent||'') ||
  (windowApi.navigator?.platform==='MacIntel' && windowApi.navigator.maxTouchPoints>1);
 const button=()=>panel?.querySelector('[data-fin-terminal-switch]');
 function paint(){
  const control=button();if(!control)return;
  if(native){
   control.dataset.state=active?'ACTIVE':'CLOSED';
   control.setAttribute('aria-checked',String(active));
  }else{
   control.removeAttribute('role');control.removeAttribute('aria-checked');
   control.className='fin-terminal-launch';control.textContent=mobile()?'Open terminal':'Open in AVIS';
   control.setAttribute('aria-label',mobile()?'Open FinTerminal':'Open FinTerminal in AVIS');
  }
 }
 function send(type){
  try{const c=new windowApi.BroadcastChannel(FIN_TERMINAL_CHANNEL);c.postMessage({type});c.close();}catch{}
 }
 function listen(){
  if(!native||channel)return;
  try{
   channel=new windowApi.BroadcastChannel(FIN_TERMINAL_CHANNEL);
   channel.onmessage=({data})=>{
    if(data?.type==='terminal-open'||data?.type==='terminal-closed'){
     active=data.type==='terminal-open';paint();
    }
   };
  }catch{}
 }
 function open(){
  const slot=panel?.querySelector('[data-fin-terminal-error]');if(slot)slot.textContent='';
  try{
   if(native){
    if(active){send('close-terminal');return;}
    const screen=windowApi.screen;
    windowApi.avisDesktop.openWindow(new URL(FIN_TERMINAL_PATH,windowApi.location.origin).href,{
     name:FIN_TERMINAL_WINDOW,title:'',width:Math.round((screen?.availWidth||1440)*2/3),height:Math.round((screen?.availHeight||900)*2/3)
    });
   }else if(mobile()){
    try{windowApi.sessionStorage?.setItem('avisFinTerminalAfterAdmission',FIN_TERMINAL_PATH);}catch{}
    windowApi.location.assign(FIN_TERMINAL_PATH);
   }else{
    const link=new URL('avisland://service-window');
    link.searchParams.set('target','https://bank.avispay.online/fin-terminal');
    link.searchParams.set('key',FIN_TERMINAL_WINDOW);
    windowApi.location.assign(link.href);
   }
  }catch{if(slot)slot.textContent='Could not open FinTerminal.';}
 }
 function bind(container=root){
  const next=container.matches?.('[data-fin-terminal-controls]')?container:container.querySelector?.('[data-fin-terminal-controls]');
  if(!next)return;
  panel=next;button().onclick=open;listen();paint();
  if(native)send('find-terminal');
 }
 function close(){
  active=false;paint();if(channel){channel.close();channel=null;}send('session-changed');
 }
 return {bind,close};
}
