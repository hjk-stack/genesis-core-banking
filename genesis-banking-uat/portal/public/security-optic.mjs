// Project and shade the same three-dimensional assembly on touch devices and desktop.
export function mountSecurityOptic(canvas){
 const win=canvas.ownerDocument.defaultView;
 if(!win.CanvasRenderingContext2D)return;
 const ctx=canvas.getContext('2d');if(!ctx)return;
 const host=canvas.parentElement,caption=host.querySelector('[data-optic-status]'),pause=host.querySelector('[data-optic-pause]');
 const tau=Math.PI*2,mesh=[],motion=win.matchMedia('(prefers-reduced-motion: reduce)');
 let yaw=-.38,pitch=-.22,phase=.2,last=0,frame=0,visible=true,paused=false,pointer=null,state='idle',speed=0;
 const colors=[[96,118,124],[169,137,76],[87,143,132]];
 const transform=(point,a,b)=>{const [x,y,z]=point,xx=x*Math.cos(a)+z*Math.sin(a),zz=z*Math.cos(a)-x*Math.sin(a);return [xx,y*Math.cos(b)-zz*Math.sin(b),y*Math.sin(b)+zz*Math.cos(b)]};
 // Cut three independent metal hoops, with alternating polished and brushed faces.
 for(const [ring,radius,tilt] of [[0,85,.46],[1,70,1.12],[2,55,-.72]]){
  const point=(a,b)=>transform([(radius+3.5*Math.cos(b))*Math.cos(a),3.5*Math.sin(b),(radius+3.5*Math.cos(b))*Math.sin(a)],0,tilt);
  for(let i=0;i<52;i++)for(let j=0;j<6;j++){
   const a=tau*i/52,b=tau*j/6;
   mesh.push({ring,points:[point(a,b),point(a+tau/52,b),point(a+tau/52,b+tau/6),point(a,b+tau/6)]});
  }
 }
 const spherePoint=(lat,lon)=>[28*Math.sin(lat)*Math.cos(lon),31*Math.cos(lat),28*Math.sin(lat)*Math.sin(lon)];
 for(let i=0;i<8;i++)for(let j=0;j<14;j++){
  const a=Math.PI*i/8,b=tau*(j+.5*(i%2))/14;
  mesh.push({ring:3,points:[spherePoint(a,b),spherePoint(a,b+tau/14),spherePoint(a+Math.PI/8,b+tau/28)]});
  mesh.push({ring:3,points:[spherePoint(a+Math.PI/8,b-tau/28),spherePoint(a,b),spherePoint(a+Math.PI/8,b+tau/28)]});
 }
 const project=([x,y,z])=>{const scale=350/(350-z);return [140+x*scale,112-y*scale];};
 function paint(){
  ctx.setTransform(canvas.width/280,0,0,canvas.height/240,0,0);ctx.clearRect(0,0,280,240);
  const active=state==='submitting'||state==='finalizing';
  const shadow=ctx.createRadialGradient(140,0,1,140,0,90);shadow.addColorStop(0,'rgba(48,66,71,.24)');shadow.addColorStop(1,'rgba(48,66,71,0)');
  ctx.save();ctx.translate(0,189);ctx.scale(1,.21);ctx.fillStyle=shadow;ctx.fillRect(28,-100,224,200);ctx.restore();
  for(let i=0;i<3;i++){ctx.beginPath();ctx.ellipse(140,181,97-i*7,21-i*1.7,0,0,tau);ctx.strokeStyle=i===1?'#c0a783':'#cbd7d5';ctx.lineWidth=.7;ctx.stroke();}
  const geometry=mesh.map(face=>{
   const angle=yaw+phase*[.69,-.57,.85,.4][face.ring]+face.ring*.7;
   const pts=face.points.map(p=>transform(p,angle,pitch-.35));
   return {ring:face.ring,pts,z:pts.reduce((sum,p)=>sum+p[2],0)/pts.length};
  }).sort((a,b)=>a.z-b.z);
  for(const {ring,pts} of geometry){
   const [a,b,c]=pts,u=b.map((n,i)=>n-a[i]),v=c.map((n,i)=>n-a[i]);
   const nx=u[1]*v[2]-u[2]*v[1],ny=u[2]*v[0]-u[0]*v[2],nz=u[0]*v[1]-u[1]*v[0],length=Math.hypot(nx,ny,nz)||1;
   const light=Math.abs((-.42*nx+.75*ny+.51*nz)/length),glint=Math.pow(light,6);
   const base=ring===3?(active?[27,177,150]:[42,117,112]):colors[ring];
   const rgb=base.map(n=>Math.round(Math.min(255,n*(.50+.56*light)+112*glint)));
   ctx.fillStyle='rgb('+rgb.join(',')+')';ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=.48;ctx.beginPath();
   pts.forEach((p,i)=>{const [x,y]=project(p);if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);});
   ctx.closePath();ctx.fill();ctx.stroke();
  }
  if(active||state==='booked'){
   const count=active?9:3;
   for(let i=0;i<count;i++){const a=phase*2+tau*i/count;const [x,y]=project(transform([90*Math.cos(a),8*Math.sin(2*a),90*Math.sin(a)],yaw,pitch-.5));
    ctx.beginPath();ctx.arc(x,y,active?2.8:1.5,0,tau);ctx.fillStyle=i%2?'#009b83':'#bb832c';ctx.fill();}
  }
 }
 function animating(){return state==='submitting'||state==='finalizing';}
 function stop(){win.cancelAnimationFrame(frame);frame=0;}
 function tick(now){frame=0;if(!visible||paused||motion.matches||!animating()||canvas.ownerDocument.hidden)return;
  if(now-last>=32){const dt=Math.min((now-last)/1000,.08);last=now;speed+=(4.7-speed)*Math.min(1,dt*5);phase+=speed*dt;paint();}
  frame=win.requestAnimationFrame(tick);
 }
 function sync(){stop();paint();if(visible&&!paused&&!motion.matches&&animating()){last=win.performance.now();frame=win.requestAnimationFrame(tick);}}
 function stage(event){
  state=event.detail?.state||'idle';
  const labels={submitting:'Submitting conversion',finalizing:'Awaiting Solana finalization',booked:'Booked on Solana',failed:'Conversion failed'};
  if(caption){caption.textContent=labels[state]||'';caption.hidden=!caption.textContent;}
  host.dataset.opticState=state;if(!animating())speed=0;sync();
 }
 const lifetime=new win.AbortController(),opts={signal:lifetime.signal};
 canvas.addEventListener('pointerdown',e=>{if(pointer||e.button!==0)return;pointer={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);},opts);
 canvas.addEventListener('pointermove',e=>{if(pointer?.id!==e.pointerId)return;yaw+=(e.clientX-pointer.x)*.014;pitch=Math.max(-1.4,Math.min(1.4,pitch+(e.clientY-pointer.y)*.012));pointer.x=e.clientX;pointer.y=e.clientY;paint();},opts);
 canvas.addEventListener('lostpointercapture',()=>{pointer=null;},opts);
 canvas.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(e.key))return;e.preventDefault();if(e.key==='Home'){yaw=-.38;pitch=-.22;}else if(e.key==='ArrowLeft'||e.key==='ArrowRight')yaw+=e.key==='ArrowLeft'?-.18:.18;else pitch+=e.key==='ArrowUp'?-.14:.14;paint();},opts);
 pause?.addEventListener('click',()=>{paused=!paused;pause.setAttribute('aria-pressed',String(paused));pause.textContent=paused?'Resume motion':'Pause motion';sync();},opts);
 canvas.addEventListener('security-optic-state',stage,opts);motion.addEventListener('change',sync,opts);canvas.ownerDocument.addEventListener('visibilitychange',sync,opts);
 const observer=new win.IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});observer.observe(canvas);paint();
 return ()=>{stop();observer.disconnect();lifetime.abort();};
}
