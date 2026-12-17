/**
 * Compact zero-dependency browser bootstrap for `<cf-live>` (Mode A Server Fragments + Mode B Client Islands).
 * Served at `GET /_live/boot.js`.
 */
export const CF_LIVE_BOOT_SCRIPT = `(()=>{
const W=window,D=document,Q=[];let T=0;
function swap(el,html){const m=el.getAttribute("swap")||"innerHTML";if(m==="outerHTML"){el.outerHTML=html}else{el.innerHTML=html}}
async function flush(){
  T=0;const batch=Q.splice(0,Q.length);if(!batch.length)return;
  const items=batch.map((b,i)=>({id:"l"+i,name:b.name,params:b.params}));
  try{
    const res=await fetch("/_live/batch",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({url:location.pathname,items})});
    if(!res.ok)return;
    const data=await res.json();
    for(const r of data.items||[]){
      const idx=Number(r.id.slice(1)),t=batch[idx];
      if(!t)continue;
      if(r.status==="ok"&&typeof r.html==="string")swap(t.el,r.html);
      else if(r.status==="disabled")t.el.removeAttribute("data-live-pending");
    }
  }catch{}
}
function enqueue(el){
  const name=el.getAttribute("name");if(!name)return;
  let params;try{const raw=el.getAttribute("params");if(raw)params=JSON.parse(raw)}catch{}
  Q.push({el,name,params});if(!T)T=setTimeout(flush,16);
}
async function mountIsland(el){
  const island=el.getAttribute("island");if(!island||!/^[a-z0-9-]+$/i.test(island)||el.__cfMounted)return;
  el.__cfMounted=1;
  try{
    const mod=await import("/_live/islands/"+island+".js");
    let props={};try{const p=el.getAttribute("props");if(p)props=JSON.parse(p)}catch{}
    if(typeof mod.mount==="function")mod.mount(el,props);
    else if(typeof mod.default==="function")mod.default(el,props);
  }catch{}
}
function activate(el){if(el.hasAttribute("island"))mountIsland(el);else enqueue(el)}
function observe(el){
  const tr=el.getAttribute("trigger")||"load";
  if(tr==="load"){activate(el)}
  else if(tr==="idle"){("requestIdleCallback"in W?W.requestIdleCallback:setTimeout)(()=>activate(el))}
  else if(tr==="interaction"){const h=()=>{el.removeEventListener("pointerenter",h);el.removeEventListener("focusin",h);el.removeEventListener("click",h);activate(el)};el.addEventListener("pointerenter",h,{once:true});el.addEventListener("focusin",h,{once:true});el.addEventListener("click",h,{once:true})}
  else if("IntersectionObserver"in W){const io=new IntersectionObserver((es)=>{if(es.some(e=>e.isIntersecting)){io.disconnect();activate(el)}},{rootMargin:"120px"});io.observe(el)}
  else{activate(el)}
}
function scan(){D.querySelectorAll("cf-live").forEach(observe)}
W.__cfLive={refresh(name){D.querySelectorAll("cf-live").forEach((el)=>{if(el.getAttribute("name")===name)enqueue(el)})}};
if(D.readyState==="loading")D.addEventListener("DOMContentLoaded",scan);else scan();
})();`;
