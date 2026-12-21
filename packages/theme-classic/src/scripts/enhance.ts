import { NAV_OVERFLOW_SOURCE } from "./nav-overflow.ts";

function minifyInlineScript(source: string): string {
  const out: string[] = [];
  let inStr: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (inStr) {
      out.push(ch);
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out.push(ch);
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch <= " ") {
      const prev = out[out.length - 1] ?? "";
      let j = i + 1;
      while (j < source.length && source[j]! <= " ") j += 1;
      const next = source[j] ?? "";
      const prevWord = /[\w$]/.test(prev);
      const nextWord = /[\w$]/.test(next);
      if (prevWord && nextWord) out.push(" ");
      i = j - 1;
      continue;
    }
    out.push(ch);
  }
  return out.join("");
}

export const HEAD_THEME_SCRIPT = [
  "(()=>{try{",
  'const saved=localStorage.getItem("rin-theme-mode");',
  'const pref=saved==="light"||saved==="dark"||saved==="auto"?saved:"auto";',
  'const dark=pref === "dark" || (pref === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);',
  "const root=document.documentElement;",
  'root.dataset.colorPreference=pref;root.dataset.colorMode=dark?"dark":"light";root.classList.toggle("dark",dark);',
  "}catch{}})();",
].join("");

export const BODY_ENHANCE_SCRIPT = minifyInlineScript(`(()=>{
const doc=document,win=window,root=doc.documentElement;
const q=(s,p=doc)=>p.querySelector(s),qa=(s,p=doc)=>p.querySelectorAll(s);
const media=win.matchMedia("(prefers-color-scheme: dark)");
const rm=win.matchMedia("(prefers-reduced-motion: reduce)");
const getOff=()=>parseFloat(getComputedStyle(root).getPropertyValue("--header-scroll-offset"))||96;
const modeBtns=qa("button[data-classic-mode]");
const applyMode=(pref)=>{
  const v=pref==="light"||pref==="dark"||pref==="auto"?pref:"auto";
  const d=v==="dark"||(v==="auto"&&media.matches);
  root.dataset.colorPreference=v;
  root.dataset.colorMode=d?"dark":"light";
  root.classList.toggle("dark",d);
  modeBtns.forEach((b)=>b.setAttribute("aria-pressed",String(b.dataset.classicMode===v)));
};
let saved="auto";
try{saved=localStorage.getItem("rin-theme-mode")||"auto";}catch{}
applyMode(saved);
modeBtns.forEach((b)=>b.addEventListener("click",()=>{
  const m=b.dataset.classicMode||"auto";
  applyMode(m);
  try{localStorage.setItem("rin-theme-mode",m);}catch{}
}));
media.addEventListener("change",()=>{if(root.dataset.colorPreference==="auto")applyMode("auto");});

const hdr=q(".classic-header");
if(hdr){
  const bh=hdr.dataset.behavior||"fixed";
  const cls=qa(".classic-compact-desktop,.classic-compact-mobile",hdr);
  let lastY=win.scrollY;
  const onScr=()=>{
    const y=win.scrollY,top=y<=24;
    for(const el of cls)el.classList.toggle("is-scrolled",!top);
    if(bh==="reveal")hdr.classList.toggle("is-hidden",!top&&y>=lastY);
    lastY=y;
  };
  win.addEventListener("scroll",onScr,{passive:true});
  onScr();
  const upOff=()=>root.style.setProperty("--header-scroll-offset",Math.ceil((hdr.getBoundingClientRect().height||0)+16)+"px");
  upOff();
  if("ResizeObserver" in win)new ResizeObserver(upOff).observe(hdr);
  win.addEventListener("resize",upOff);
}

const onDoc=(t,fn)=>doc.addEventListener(t,fn);
qa("[data-classic-menu-toggle]").forEach((tg)=>{
  const id=tg.getAttribute("aria-controls");
  const menu=id?doc.getElementById(id):null;
  if(!menu)return;
  const setO=(o)=>{
    tg.setAttribute("aria-expanded",String(o));
    tg.setAttribute("aria-label",o?tg.dataset.closeLabel||"Close menu":tg.dataset.openLabel||"Open menu");
    menu.classList.toggle("is-open",o);
  };
  tg.addEventListener("click",(ev)=>{ev.stopPropagation();setO(tg.getAttribute("aria-expanded")!=="true");});
  qa("a",menu).forEach((a)=>a.addEventListener("click",()=>setO(false)));
  onDoc("click",(ev)=>{if(!tg.contains(ev.target)&&!menu.contains(ev.target))setO(false);});
  onDoc("keydown",(ev)=>{if(ev.key==="Escape"&&tg.getAttribute("aria-expanded")==="true"){setO(false);if(typeof tg.focus==="function")tg.focus();}});
});

onDoc("click",(ev)=>{qa(".classic-rss-popover[open]").forEach((el)=>{if(!el.contains(ev.target))el.removeAttribute("open");});});
onDoc("keydown",(ev)=>{if(ev.key==="Escape")qa(".classic-rss-popover[open]").forEach((el)=>el.removeAttribute("open"));});

qa("[data-classic-dialog-open]").forEach((btn)=>{
  const id=btn.dataset.classicDialogOpen;
  const dlg=id?doc.getElementById(id):null;
  if(!dlg||typeof dlg.showModal!=="function")return;
  btn.addEventListener("click",()=>{if(!dlg.open)dlg.showModal();});
  qa("[data-classic-dialog-close]",dlg).forEach((c)=>c.addEventListener("click",()=>dlg.close()));
  let bd=false;
  dlg.addEventListener("pointerdown",(ev)=>{bd=ev.target===dlg;});
  dlg.addEventListener("click",(ev)=>{if(bd&&ev.target===dlg)dlg.close();bd=false;});
});

const resH=(link)=>{
  const h=link?link.getAttribute("href")||"":"";
  if(!h.startsWith("#")||h.length<=1)return null;
  const raw=h.slice(1);let dec=raw;
  try{dec=decodeURIComponent(raw);}catch{}
  return doc.getElementById(raw)||doc.getElementById(dec);
};
const mToc=q(".classic-mobile-toc");
const getTargetY=(tg)=>{
  const maxY=Math.max(0,(root.scrollHeight||0)-(win.innerHeight||0));
  return Math.min(maxY,Math.max(0,win.scrollY+tg.getBoundingClientRect().top-getOff()));
};
let tocLock=0,stopSettle=()=>{};
const goH=(tg)=>{
  if(!tg)return;
  stopSettle();
  if(mToc&&mToc.hasAttribute("open"))mToc.removeAttribute("open");
  const delta=tg.getBoundingClientRect().top-getOff();
  const fast=rm.matches||Math.abs(delta)>2*(win.innerHeight||0);
  let lastTop=getTargetY(tg);
  window.scrollTo({top:lastTop,behavior:fast?"auto":"smooth"});
  if(tg.id&&window.history&&window.history.replaceState){
    try{const h="#"+encodeURIComponent(tg.id);if(win.location.hash!==h)window.history.replaceState(null,"",h);}catch{}
  }
  const prose=q(".rin-prose");
  let sRaf=0,sTimer=0,ro=null,done=false;
  const realign=()=>{
    if(done)return;
    if(tg.isConnected===false){stop();return;}
    const nextTop=getTargetY(tg);
    if(Math.abs(nextTop-lastTop)>2){
      lastTop=nextTop;
      window.scrollTo({top:nextTop,behavior:"auto"});
    }
  };
  const schedRealign=()=>{
    if(done||sRaf)return;
    sRaf=requestAnimationFrame(()=>{sRaf=0;realign();});
  };
  const onLoad=(ev)=>{
    if(ev&&ev.target&&ev.target.tagName==="IMG")schedRealign();
  };
  const onIntent=()=>{stop();};
  const stop=()=>{
    if(done)return;
    done=true;
    tocLock=0;
    if(sTimer){clearTimeout(sTimer);sTimer=0;}
    if(sRaf){if(win.cancelAnimationFrame)win.cancelAnimationFrame(sRaf);sRaf=0;}
    if(ro){ro.disconnect();ro=null;}
    doc.removeEventListener("load",onLoad,true);
    for(const ev of ["wheel","touchstart","pointerdown","keydown"]){
      win.removeEventListener(ev,onIntent,true);
    }
    if(stopSettle===stop)stopSettle=()=>{};
  };
  stopSettle=stop;
  tocLock=Date.now()+2200;
  if(prose&&"ResizeObserver" in win){
    ro=new win.ResizeObserver(schedRealign);
    ro.observe(prose);
  }
  doc.addEventListener("load",onLoad,true);
  for(const ev of ["wheel","touchstart","pointerdown","keydown"]){
    win.addEventListener(ev,onIntent,{capture:true,passive:true});
  }
  sTimer=setTimeout(stop,2200);
};

if(mToc){
  mToc.addEventListener("click",(ev)=>{
    const l=ev.target&&ev.target.closest("a.rin-toc-link, a[data-rin-toc-link]");
    if(l){const tg=resH(l);if(tg){ev.preventDefault();goH(tg);}else mToc.removeAttribute("open");}
  });
}

let unbindToc=()=>{};
const bindToc=()=>{
  unbindToc();
  const dToc=q(".classic-desktop-toc");
  if(!dToc)return;
  const list=q(".rin-toc-list, [data-rin-toc-list]",dToc);
  const pairs=Array.from(qa("a.rin-toc-link[href^='#'], a[data-rin-toc-link][href^='#']",dToc)).map((l)=>{const h=resH(l);return h?{l,h}:null;}).filter(Boolean);
  let last=null,raf=0;
  const setA=(a)=>{
    if(!a)return;
    for(const p of pairs){if(p.l===a)p.l.setAttribute("aria-current","location");else p.l.removeAttribute("aria-current");}
    if(a!==last&&list&&list.scrollHeight>list.clientHeight){
      const lr=list.getBoundingClientRect(),ar=a.getBoundingClientRect();
      if(ar.top<lr.top+28||ar.bottom>lr.bottom-28){
        list.scrollTo({top:Math.max(0,list.scrollTop+(ar.top-lr.top)-(list.clientHeight-ar.height)/2),behavior:rm.matches?"auto":"smooth"});
      }
    }
    last=a;
  };
  const sync=()=>{
    if(!pairs.length||Date.now()<tocLock)return;
    const ty=getOff()+24;let ch=pairs[0];
    if(win.innerHeight+win.scrollY>=root.scrollHeight-4)ch=pairs[pairs.length-1];
    else{for(const p of pairs){if(p.h.getBoundingClientRect().top<=ty)ch=p;else break;}}
    setA(ch.l);
  };
  const sched=()=>{if(raf)return;raf=requestAnimationFrame(()=>{raf=0;sync();});};
  const onClick=(ev)=>{
    const l=ev.target&&ev.target.closest("a.rin-toc-link, a[data-rin-toc-link]");
    if(!l)return;
    const tg=resH(l);
    if(tg){ev.preventDefault();setA(l);goH(tg);}else setA(l);
  };
  dToc.addEventListener("click",onClick);
  win.addEventListener("scroll",sched,{passive:true});
  win.addEventListener("resize",sched,{passive:true});
  win.addEventListener("hashchange",sched);
  unbindToc=()=>{
    stopSettle();
    if(raf){if(win.cancelAnimationFrame)win.cancelAnimationFrame(raf);raf=0;}
    dToc.removeEventListener("click",onClick);
    win.removeEventListener("scroll",sched);
    win.removeEventListener("resize",sched);
    win.removeEventListener("hashchange",sched);
  };
  sync();
};
bindToc();
onDoc("rin:prose-unlocked",bindToc);
})();
${NAV_OVERFLOW_SOURCE}`);
