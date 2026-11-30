// The bank owner: "Add a 3d interactive intelligent organic artwork to the node so we see how the software connects and works".
// Drawn only from the bank's own readings of its node (fin-node.mjs, every 30 seconds): a cell for each real peer, Geth and
// Lighthouse as two living cores joined by their private link, the chain as a spiral grown to block X of Y, blocks flowing in
// from the peers at the measured speed, and the guarded channel from the node to the bank pulsing at each new reading. The bank
// cannot read Lighthouse's own numbers: its link shows alive while Geth receives the chain. three.js is the bank's own copy
// (server.mjs), loaded only when the last page is first shown.
const CAP=64,SEGMENTS=240,TURNS=3,POOL=48,ADDRESS='eth-node.genesis.internal';
const COLOURS={synced:0x34d399,syncing:0xf59f0b,starting:0xf59f0b,behind:0xf87171,unreachable:0xf87171};
const STATES=['synced','syncing','starting','behind'],GHOST=0x1f2d45,MUTED=0x8fa0b8,BANK=0xcfd8e6;
const whole=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const span=(state,block,highest)=>state==='synced'||state==='behind'&&block>0?1:block!==null&&highest?Math.min(1,block/highest):0;

// What the picture shows, from this reading and the last good one before it: nothing else is drawn.
export function artModel(node,previous=null){
 const state=STATES.includes(node?.state)?node.state:'unreachable',live=state!=='unreachable',block=whole(node?.block);
 const at=Date.parse(node?.checkedAt),before=Date.parse(previous?.checkedAt),earlier=whole(previous?.block);
 return {state,colour:COLOURS[state],block,highest:whole(node?.highest),peers:live?whole(node?.peers)??0:0,
  progress:live?span(state,block,whole(node?.highest)):previous?span(previous.state,earlier,whole(previous.highest)):0,
  rate:live&&block!==null&&earlier!==null&&at>before&&block>=earlier?(block-earlier)/((at-before)/1000):null,
  linked:state==='synced'||state==='syncing',read:live&&Number.isFinite(at)?at:null};
}

// Seconds between two blocks flowing in: one for every real block up to one a second; faster syncs flow faster, never a blur.
export function flowEvery(rate){return rate>0?rate<=1?1/rate:1/Math.min(24,1+4*Math.log10(rate)):null;}

const speed=rate=>rate>=10?Math.round(rate).toLocaleString('de-DE')+' blocks/s':rate>=1?rate.toFixed(1).replace('.',',')+' blocks/s'
 :rate>0?'a block every '+Math.round(1/rate)+' s':'';
// A tapped part's live figure.
export function artFigure(part,model,words){
 if(part==='geth')return 'Geth · '+words;
 if(part==='lighthouse')return 'Lighthouse · link '+(model.linked?'alive':'quiet');
 if(part==='peers')return [model.peers+' peers',speed(model.rate)].filter(Boolean).join(' · ');
 if(part==='chain')return 'Chain · '+(model.progress*100).toFixed(model.progress<1?1:0).replace('.',',')+' %';
 return ADDRESS+' · '+(model.read?'read '+new Date(model.read).toLocaleTimeString():'not reachable');
}

const VERTEX=`uniform float time,amp,seed;varying vec3 vNormal,vView;
void main(){vec3 p=position;
float w=sin(p.x*3.1+time*.9+seed)*.5+sin(p.y*3.7+time*1.3+seed*2.)*.35+sin(p.z*4.3+time*.7+seed*3.)*.25;
p+=normal*w*amp;vec4 mv=modelViewMatrix*vec4(p,1.);vNormal=normalize(normalMatrix*normal);vView=-mv.xyz;gl_Position=projectionMatrix*mv;}`;
const FRAGMENT=`uniform vec3 colour;uniform float glow;varying vec3 vNormal,vView;
void main(){float rim=pow(1.-max(dot(normalize(vNormal),normalize(vView)),0.),2.2);
gl_FragColor=vec4(colour*(.16+.5*glow)+colour*rim*(.85+glow),.5+.5*rim);
#include <colorspace_fragment>
}`;

export function createFinNodeArt({root=document,view=root.defaultView||globalThis,load=()=>import('./three.module.js')}={}){
 const box=root.querySelector('[data-fin-node-art]'),figure=box?.querySelector('[data-fin-node-figure]');
 if(!box||!figure)return null;
 if(typeof view.WebGLRenderingContext!=='function'){box.hidden=true;return null;}
 let model=artModel(null),last=null,words='',art=null,loading=null,on=false,frame=0;
 const calm=view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches===true;

 function build(T){
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  renderer.setPixelRatio(Math.min(view.devicePixelRatio||1,2));renderer.setClearColor(0,0);
  const canvas=renderer.domElement,scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.1,80),world=new T.Group();
  box.prepend(canvas);scene.add(world,new T.AmbientLight(0xffffff,.7));world.rotation.x=.3;
  const sun=new T.DirectionalLight(0xffffff,2.4);sun.position.set(2,3,4);scene.add(sun);
  const white=new T.Color(0xffffff),tone=new T.Color(),ghost=new T.Color(GHOST),v=new T.Vector3();
  const organic=(seed,amp)=>new T.ShaderMaterial({uniforms:{time:{value:0},amp:{value:amp},seed:{value:seed},colour:{value:new T.Color(MUTED)},
   glow:{value:0}},vertexShader:VERTEX,fragmentShader:FRAGMENT,transparent:true,depthWrite:false});
  const glowing=(colour,opacity=.9)=>new T.MeshBasicMaterial({color:colour,transparent:true,opacity,blending:T.AdditiveBlending,depthWrite:false});
  const between=(a,ra,b,rb,lift)=>{const d=b.clone().sub(a).normalize(),from=a.clone().addScaledVector(d,ra),to=b.clone().addScaledVector(d,-rb);
   return new T.CatmullRomCurve3([from,from.clone().lerp(to,.5).add(lift),to]);};

  // Geth and Lighthouse, and their private link with its two pulses.
  const geth=new T.Mesh(new T.IcosahedronGeometry(.62,12),organic(0,.07)),lighthouse=new T.Mesh(new T.IcosahedronGeometry(.4,10),organic(4,.05));
  lighthouse.position.set(1.45,.8,-.3);
  const linkCurve=between(geth.position,.62,lighthouse.position,.4,new T.Vector3(0,.18,.15));
  const link=new T.Mesh(new T.TubeGeometry(linkCurve,40,.03,8,false),glowing(MUTED,.6));
  const pulses=[0,1].map(()=>new T.Mesh(new T.SphereGeometry(.05,12,12),glowing(0xffffff)));
  // The chain: a shell-like spiral of blocks winding out and down from Geth's base, lit from the first block to the newest.
  const spiralAt=(s,target)=>{const a=s*TURNS*Math.PI*2,r=.78+s*1.25;return target.set(Math.cos(a)*r,-.78-s*.5+Math.sin(a*2)*.02,Math.sin(a)*r);};
  const chain=new T.InstancedMesh(new T.BoxGeometry(.03,.03,.085),new T.MeshBasicMaterial({color:0xffffff}),SEGMENTS),dummy=new T.Object3D();
  for(let i=0;i<SEGMENTS;i++){spiralAt(i/(SEGMENTS-1),dummy.position);dummy.lookAt(spiralAt((i+1)/(SEGMENTS-1),v));dummy.updateMatrix();
   chain.setMatrixAt(i,dummy.matrix);chain.setColorAt(i,ghost);}
  const tip=new T.Mesh(new T.SphereGeometry(.06,16,16),glowing(0xffffff));
  // A cell for each real peer, and the blocks flowing from them into Geth.
  const skin=organic(7,.025);skin.uniforms.glow.value=2.4;skin.blending=T.AdditiveBlending;const cells=Array.from({length:CAP},()=>Object.assign(new T.Mesh(new T.IcosahedronGeometry(.085,3),skin),{visible:false}));
  const homes=cells.map(()=>new T.Vector3()),spark=glowing(0xffffff);
  const flows=Array.from({length:POOL},()=>({mesh:Object.assign(new T.Mesh(new T.BoxGeometry(.045,.045,.045),spark),{visible:false}),t:0,from:new T.Vector3(),bend:new T.Vector3()}));
  // The bank, a crisp crystal, at the end of its guarded channel to the node.
  const bank=new T.Mesh(new T.OctahedronGeometry(.26,0),new T.MeshPhongMaterial({color:BANK,specular:0xffffff,shininess:90,flatShading:true}));
  bank.add(new T.LineSegments(new T.EdgesGeometry(bank.geometry),new T.LineBasicMaterial({color:0xffffff,transparent:true,opacity:.8})));
  const channel=new T.Mesh(new T.BufferGeometry(),glowing(MUTED,.55)),beam=Object.assign(new T.Mesh(new T.SphereGeometry(.065,12,12),glowing(0xffffff)),{visible:false});
  const guards=[0,1,2].map(()=>new T.Mesh(new T.TorusGeometry(.12,.012,8,40),glowing(0xffffff,.3)));
  world.add(geth,lighthouse,link,...pulses,chain,tip,...cells,...flows.map(flow=>flow.mesh),bank,channel,beam,...guards);
  let shown=-1,distance=8,zoom=1,lit=0,flash=0,sending=-1,waiting=0,turned=-1e9,previous=0,hideAt=0;
  bank.position.set(-2.05,.9,.35);
  const channelCurve=between(geth.position,.62,bank.position,.26,new T.Vector3(0,.25,.2));channel.geometry=new T.TubeGeometry(channelCurve,48,.028,8,false);
  guards.forEach((ring,i)=>{channelCurve.getPointAt(.3+.2*i,ring.position);ring.lookAt(v.copy(ring.position).add(channelCurve.getTangentAt(.3+.2*i)));});
  // The peers' shell is round about the turning axis, so turning never swings a cell toward the eye.
  function place(){
   const n=Math.min(model.peers,CAP);shown=n;
   cells.forEach((cell,i)=>{cell.visible=i<n;if(i>=n)return;const y=1-2*(i+.5)/n,r=Math.sqrt(1-y*y),a=i*2.399963;
    homes[i].set(Math.cos(a)*r*2.5,y*1.7,Math.sin(a)*r*2.5);cell.position.copy(homes[i]);});
  }
  function fit(){
   const w=box.clientWidth,h=box.clientHeight;if(!w||!h)return;
   renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
   const half=Math.tan(T.MathUtils.degToRad(camera.fov/2));distance=Math.max(2.1/half,2.9/(half*camera.aspect))+1.3;
  }
  function apply(){
   const colour=new T.Color(model.colour);
   geth.material.uniforms.colour.value.copy(colour);
   lighthouse.material.uniforms.colour.value.setHex(model.linked?model.colour:model.state==='unreachable'?COLOURS.unreachable:MUTED);
   lighthouse.material.uniforms.glow.value=model.linked?.7:.15;
   link.material.color.setHex(model.linked?model.colour:GHOST);link.material.opacity=model.linked?.6:.25;
   skin.uniforms.colour.value.copy(colour);spark.color.copy(colour).lerp(white,.4);channel.material.color.copy(colour);
   lit=Math.round(model.progress*SEGMENTS);
   for(let i=0;i<SEGMENTS;i++)chain.setColorAt(i,i<lit?tone.copy(colour).multiplyScalar(.45+.55*(i+1)/lit):ghost);
   chain.instanceColor.needsUpdate=true;if(Math.min(model.peers,CAP)!==shown)place();
  }
  function spawn(){
   const flow=flows.find(item=>!item.mesh.visible);if(!flow||!shown)return;
   flow.from.copy(cells[Math.floor(Math.random()*shown)].position);flow.bend.copy(flow.from).multiplyScalar(.45);flow.bend.y+=.6;
   flow.t=0;flow.mesh.position.copy(flow.from);flow.mesh.visible=true;
  }
  function step(now){
   frame=view.requestAnimationFrame(step);
   const t=now/1000,dt=Math.min(.1,previous?t-previous:0);previous=t;
   if(!calm&&t-turned>6)world.rotation.y+=dt*.06;
   for(const material of [geth.material,lighthouse.material,skin])material.uniforms.time.value=calm?0:t;
   const glow=geth.material.uniforms.glow;glow.value=.2+(glow.value-.2)*Math.exp(-dt*3);
   for(let i=0;i<shown;i++)cells[i].position.set(homes[i].x+Math.sin(t*.4+i)*.05,homes[i].y+Math.sin(t*.53+i*1.7)*.05,homes[i].z+Math.cos(t*.37+i)*.05);
   const every=model.linked?flowEvery(model.rate):null;
   if(every&&shown){waiting=Math.min(waiting+dt,every*3);while(waiting>=every){waiting-=every;spawn();}}else waiting=0;
   for(const flow of flows){
    if(!flow.mesh.visible)continue;flow.t+=dt/1.6;
    if(flow.t>=1){flow.mesh.visible=false;geth.material.uniforms.glow.value=1;flash=1;continue;}
    const u=flow.t,k=(1-u)*(1-u),m=2*(1-u)*u;
    flow.mesh.position.set(flow.from.x*k+flow.bend.x*m,flow.from.y*k+flow.bend.y*m,flow.from.z*k+flow.bend.z*m);flow.mesh.rotation.x+=dt*3;
   }
   pulses.forEach((pulse,k)=>{pulse.visible=model.linked;if(pulse.visible){const u=(t*.45+k*.5)%1;linkCurve.getPointAt(k?u:1-u,pulse.position);}});
   tip.visible=lit>0&&model.state!=='unreachable';flash*=Math.exp(-dt*2.5);
   if(tip.visible){spiralAt((lit-1)/(SEGMENTS-1),tip.position);tip.scale.setScalar(1+(calm?0:.3*Math.sin(t*3))+flash);}
   if(sending>=0){sending+=dt/1.4;beam.visible=sending<1;if(beam.visible)channelCurve.getPointAt(sending,beam.position);else sending=-1;}
   guards.forEach((ring,i)=>{ring.material.opacity=.3+.6*(sending>=0?Math.max(0,1-Math.abs(sending-(.3+.2*i))*6):0);});
   camera.position.set(0,.2,distance*zoom);camera.lookAt(0,-.15,0);renderer.render(scene,camera);
  }
  // Drag to turn, pinch or scroll to zoom, tap a part for its live figure.
  const pointers=new Map(),clamp=(value,low,high)=>Math.min(high,Math.max(low,value));let moved=0,pinch=0,downAt=0;
  const gap=()=>{const [a,b]=[...pointers.values()];return Math.hypot(a.x-b.x,a.y-b.y)||1;};
  canvas.addEventListener('pointerdown',event=>{canvas.setPointerCapture?.(event.pointerId);pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
   if(pointers.size===1){moved=0;downAt=event.timeStamp;}pinch=pointers.size===2?gap():0;});
  canvas.addEventListener('pointermove',event=>{
   const point=pointers.get(event.pointerId);if(!point)return;const dx=event.clientX-point.x,dy=event.clientY-point.y;point.x=event.clientX;point.y=event.clientY;
   if(pointers.size===1){moved+=Math.abs(dx)+Math.abs(dy);world.rotation.y+=dx*.008;world.rotation.x=clamp(world.rotation.x+dy*.006,-.9,1.2);turned=event.timeStamp/1000;}
   else if(pointers.size===2){const g=gap();zoom=clamp(zoom*pinch/g,.55,1.8);pinch=g;moved+=99;}
  });
  const lift=event=>{const point=pointers.get(event.pointerId);pointers.delete(event.pointerId);
   if(event.type==='pointerup'&&point&&!pointers.size&&moved<6&&event.timeStamp-downAt<500)pick(event);};
  canvas.addEventListener('pointerup',lift);canvas.addEventListener('pointercancel',lift);
  canvas.addEventListener('wheel',event=>{event.preventDefault();zoom=clamp(zoom*Math.exp(event.deltaY*.0015),.55,1.8);},{passive:false});
  function pick(event){
   const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top,parts=[['geth',[geth.position],44],
    ['lighthouse',[lighthouse.position],36],['bank',[bank.position,channelCurve.getPointAt(.5,new T.Vector3())],30],
    ...cells.slice(0,shown).map(cell=>['peers',[cell.position],22]),
    ['chain',Array.from({length:16},(_,i)=>spiralAt(i/15,new T.Vector3())),20]];
   let best=null;world.updateMatrixWorld();
   for(const [part,points,reach] of parts)for(const point of points){
    v.copy(point).applyMatrix4(world.matrixWorld).project(camera);if(v.z>1)continue;
    const sx=(v.x+1)/2*rect.width,sy=(1-v.y)/2*rect.height,score=Math.hypot(sx-x,sy-y)/reach;
    if(score<=1&&(!best||score<best.score))best={part,sx,sy,score};
   }
   view.clearTimeout(hideAt);if(!best){figure.hidden=true;return;}
   // Measured at the left edge, where it has the whole width, then set above the part (below it near the top), inside the box.
   figure.textContent=artFigure(best.part,model,words);figure.hidden=false;figure.style.left='0px';figure.style.top='0px';
   const w=figure.offsetWidth,h=figure.offsetHeight;figure.style.left=clamp(best.sx-w/2,6,rect.width-w-6)+'px';
   figure.style.top=(best.sy-h-14>=6?best.sy-h-14:Math.min(best.sy+16,rect.height-h-6))+'px';
   hideAt=view.setTimeout(()=>{figure.hidden=true;},5000);
  }
  if(typeof view.ResizeObserver==='function')new view.ResizeObserver(fit).observe(box);
  fit();apply();
  return {apply,send(){sending=0;},start(){if(!frame){previous=0;frame=view.requestAnimationFrame(step);}},stop(){view.cancelAnimationFrame(frame);frame=0;}};
 }

 return {
  // Each answer of the bank (fin-node.mjs). The bank's same 30-second reading, asked again, changes nothing and sends nothing.
  reading(node,text){
   words=text;const next=artModel(node,last);if(next.read!==null&&next.read===model.read)return;
   model=next;if(model.read!==null)last=node;art?.apply();if(model.read!==null)art?.send();
  },
  // Runs only while the last page is shown and the window is in view; three.js is fetched the first time.
  run(next){
   on=next;
   if(!on){art?.stop();return;}
   if(art){art.start();return;}
   loading??=load().then(T=>{art=build(T);if(on)art.start();}).catch(()=>{box.hidden=true;});
  }
 };
}
