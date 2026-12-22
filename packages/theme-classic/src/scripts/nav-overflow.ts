export const NAV_OVERFLOW_SOURCE = `(()=>{
const doc=document,win=window;
const q=(s,p)=>p.querySelector(s),qa=(s,p)=>p.querySelectorAll(s);
const navs=Array.from(qa("nav[data-rin-nav-overflow]",doc));
if(!navs.length)return;

const triggerSel=":scope>button[aria-controls]";
const noHover=()=>Boolean(win.matchMedia&&win.matchMedia("(hover: none), (pointer: coarse)").matches);
let tipEl=null,activeTipLink=null;
const hideTip=()=>{
  activeTipLink=null;
  if(tipEl)tipEl.hidden=true;
};
const showTip=(link)=>{
  const txt=link&&link.getAttribute?link.getAttribute("data-rin-menu-tooltip"):"";
  if(!txt||!doc.body||noHover()){hideTip();return;}
  if(link.hasAttribute("title"))link.removeAttribute("title");
  if(!tipEl){
    tipEl=doc.createElement("div");
    tipEl.className="classic-nav-tooltip";
    tipEl.setAttribute("role","tooltip");
    tipEl.hidden=true;
    doc.body.appendChild(tipEl);
  }
  activeTipLink=link;
  tipEl.textContent=txt;
  tipEl.style.left="0px";
  tipEl.style.top="0px";
  tipEl.hidden=false;
  const r=link.getBoundingClientRect();
  const tr=tipEl.getBoundingClientRect();
  const menu=link.closest?link.closest(".classic-nav-menu"):null;
  const mr=menu?menu.getBoundingClientRect():null;
  const vw=win.innerWidth||doc.documentElement.clientWidth||0;
  const vh=win.innerHeight||doc.documentElement.clientHeight||0;
  let left=r.left+(r.width-tr.width)/2;
  if(vw)left=Math.max(8,Math.min(left,vw-tr.width-8));
  const preferAbove=Boolean(mr&&mr.bottom-r.bottom>=20);
  let top=preferAbove?r.top-tr.height-6:r.bottom+6;
  if(preferAbove&&top<8)top=r.bottom+6;
  else if(!preferAbove&&vh&&top+tr.height>vh-8)top=Math.max(8,r.top-tr.height-6);
  tipEl.style.left=Math.round(left)+"px";
  tipEl.style.top=Math.round(top)+"px";
};

const closeAll=(keep)=>{
  hideTip();
  for(const nav of navs){
    qa(".classic-nav-dropdown",nav).forEach((d)=>{
      if(d===keep)return;
      const b=q(triggerSel,d);
      const m=q(":scope>.classic-nav-menu",d);
      if(b)b.setAttribute("aria-expanded","false");
      if(m){m.hidden=true;m.style.left="";m.style.right="";}
    });
  }
};

const clampMenu=(m)=>{
  if(!m||m.hidden)return;
  m.style.left="";
  m.style.right="";
  const vw=win.innerWidth||doc.documentElement.clientWidth||0;
  if(!vw)return;
  let r=m.getBoundingClientRect();
  if(r.right>vw-8){
    m.style.left="auto";
    m.style.right="0";
    r=m.getBoundingClientRect();
  }
  if(r.left<8){
    const pr=m.offsetParent?m.offsetParent.getBoundingClientRect().left:0;
    m.style.left=Math.round(8-pr)+"px";
    m.style.right="auto";
  }
};

doc.addEventListener("click",(ev)=>{
  const t=ev.target;
  const btn=t&&t.closest?t.closest(".classic-nav-dropdown>button[aria-controls]"):null;
  if(btn){
    const d=btn.parentElement;
    const m=d?q(":scope>.classic-nav-menu",d):null;
    if(!m)return;
    ev.stopPropagation();
    const open=btn.getAttribute("aria-expanded")!=="true";
    closeAll(open?d:null);
    btn.setAttribute("aria-expanded",String(open));
    m.hidden=!open;
    if(open)clampMenu(m);
    return;
  }
  const link=t&&t.closest?t.closest(".classic-nav-menu a"):null;
  if(link){closeAll(null);return;}
  if(!t||!t.closest||!t.closest(".classic-nav-dropdown"))closeAll(null);
});

doc.addEventListener("keydown",(ev)=>{
  if(ev.key!=="Escape")return;
  const active=doc.activeElement;
  let returnBtn=null;
  for(const nav of navs){
    qa(".classic-nav-dropdown",nav).forEach((d)=>{
      const b=q(triggerSel,d);
      if(b&&b.getAttribute("aria-expanded")==="true"){
        if(!returnBtn||(active&&d.contains(active)))returnBtn=b;
      }
    });
  }
  closeAll(null);
  if(returnBtn&&typeof returnBtn.focus==="function")returnBtn.focus();
});

doc.addEventListener("focusin",(ev)=>{
  const t=ev.target;
  if(!t||!t.closest)return;
  closeAll(t.closest(".classic-nav-dropdown"));
  const link=t.closest(".classic-nav-menu a[data-rin-menu-tooltip]");
  if(link){
    let vis=true;
    try{vis=link.matches(":focus-visible");}catch{vis=true;}
    if(vis)showTip(link);
  }
});

doc.addEventListener("focusout",(ev)=>{
  if(activeTipLink&&(ev.target===activeTipLink||(activeTipLink.contains&&activeTipLink.contains(ev.target))))hideTip();
  const next=ev.relatedTarget;
  if(!next)return;
  const d=ev.target&&ev.target.closest?ev.target.closest(".classic-nav-dropdown"):null;
  if(d&&!d.contains(next))closeAll(next.closest?next.closest(".classic-nav-dropdown"):null);
});

doc.addEventListener("mouseover",(ev)=>{
  const t=ev.target;
  const link=t&&t.closest?t.closest(".classic-nav-menu a[data-rin-menu-tooltip]"):null;
  if(link)showTip(link);
});

doc.addEventListener("mouseout",(ev)=>{
  if(!activeTipLink)return;
  const next=ev.relatedTarget;
  if(!next||!activeTipLink.contains(next))hideTip();
});

doc.addEventListener("scroll",hideTip,true);

const getGroupLabel=(btn)=>{
  const sr=q(".rin-nav-label-sr",btn);
  if(sr)return (sr.textContent||"").trim();
  let txt="";
  for(const node of btn.childNodes){
    if(node.nodeType===3)txt+=node.nodeValue||"";
  }
  return txt.trim()||(btn.textContent||"").trim();
};

const makeMenuLink=(src,preserveIconOnly)=>{
  const a=src.cloneNode(true);
  a.removeAttribute("data-rin-nav-item");
  a.removeAttribute("data-rin-tooltip");
  if(!preserveIconOnly)a.removeAttribute("data-rin-menu-tooltip");
  a.removeAttribute("role");
  a.className=preserveIconOnly&&src.classList.contains("is-icon-only")?"classic-nav-menu-link is-icon-only":"classic-nav-menu-link";
  a.hidden=false;
  return a;
};

const fillSlot=(slot,overflow)=>{
  const frag=doc.createDocumentFragment();
  for(const item of overflow){
    if(item.hasAttribute("data-rin-nav-group")){
      const grp=doc.createElement("div");
      grp.className="classic-nav-menu-group";
      const btn=q(triggerSel,item);
      const heading=doc.createElement("div");
      heading.className="classic-nav-menu-heading";
      heading.textContent=btn?getGroupLabel(btn):"";
      grp.appendChild(heading);
      qa(":scope>.classic-nav-menu a",item).forEach((child)=>{
        grp.appendChild(makeMenuLink(child,true));
      });
      frag.appendChild(grp);
    }else if(item.tagName==="A"){
      frag.appendChild(makeMenuLink(item,false));
    }
  }
  slot.replaceChildren(frag);
};

const num=(v)=>parseFloat(v)||0;
const controllers=navs.map((nav)=>{
  const variant=nav.dataset.navVariant||"pill";
  const bar=nav.closest(variant==="compact"?".classic-compact-desktop":".classic-desktop-bar");
  const moreWrap=q(":scope>[data-rin-nav-more]",nav);
  if(!bar||!moreWrap)return null;
  const moreBtn=q(triggerSel,moreWrap);
  const moreMenu=q(":scope>.classic-nav-menu",moreWrap);
  const autoSlot=moreMenu?q("[data-rin-nav-auto-slot]",moreMenu):null;
  const foldedSlot=moreMenu?q(".classic-nav-folded-slot",moreMenu):null;
  const items=Array.from(qa(":scope>[data-rin-nav-item]",nav));
  const hasFolded=Boolean(foldedSlot&&foldedSlot.children.length>0);
  if(!moreBtn||!moreMenu||!autoSlot)return null;

  let widths=[],moreW=0,padX=0,lastSig="";
  const isVisible=()=>bar.offsetParent!==null&&bar.getBoundingClientRect().width>0;

  const measure=()=>{
    if(!isVisible())return false;
    const prev=items.map((el)=>el.hidden);
    const prevMore=moreWrap.hidden;
    for(const el of items)el.hidden=false;
    moreWrap.hidden=false;
    const ns=getComputedStyle(nav);
    padX=num(ns.paddingLeft)+num(ns.paddingRight);
    widths=items.map((el)=>Math.ceil(el.getBoundingClientRect().width));
    moreW=Math.ceil(moreWrap.getBoundingClientRect().width);
    for(let i=0;i<items.length;i+=1)items[i].hidden=prev[i];
    moreWrap.hidden=prevMore;
    return true;
  };

  const getAvail=()=>{
    const bs=getComputedStyle(bar);
    const barW=bar.clientWidth-num(bs.paddingLeft)-num(bs.paddingRight);
    const brand=q(".classic-brand",bar);
    const brandCap=variant==="compact"?0.4:0.32;
    const brandW=brand?Math.min(Math.ceil(brand.scrollWidth),Math.floor(barW*brandCap)):0;
    const gap=num(bs.columnGap||bs.gap);
    const right=q(".classic-header-right",bar);
    if(variant==="compact"){
      const rs=right?getComputedStyle(right):null;
      const rGap=rs?num(rs.columnGap||rs.gap):0;
      const ctrl=right&&right.lastElementChild!==nav?right.lastElementChild:null;
      const ctrlW=ctrl?Math.ceil(ctrl.getBoundingClientRect().width):0;
      return Math.max(0,barW-brandW-ctrlW-gap-rGap-padX-8);
    }
    const ctrlW=right?Math.ceil(right.getBoundingClientRect().width):0;
    const sideW=Math.max(brandW,ctrlW);
    return Math.max(0,barW-sideW*2-gap*2-padX-8);
  };

  const sync=()=>{
    if(!isVisible())return;
    if((!widths.length&&items.length)||!moreW){if(!measure())return;}
    const avail=getAvail();
    let total=0;
    for(let i=0;i<widths.length;i+=1)total+=widths[i];
    let keep=items.length;
    if(hasFolded||total>avail){
      const budget=avail-moreW;
      let used=0;
      keep=0;
      for(let i=0;i<widths.length;i+=1){
        if(used+widths[i]<=budget){used+=widths[i];keep=i+1;}
        else break;
      }
    }
    const overflow=items.slice(keep);
    const sig=String(keep)+":"+String(items.length);
    if(sig!==lastSig){
      lastSig=sig;
      for(let i=0;i<items.length;i+=1){
        const hide=i>=keep;
        items[i].hidden=hide;
        if(hide&&items[i].hasAttribute("data-rin-nav-group")){
          const gb=q(triggerSel,items[i]);
          const gm=q(":scope>.classic-nav-menu",items[i]);
          if(gb)gb.setAttribute("aria-expanded","false");
          if(gm){gm.hidden=true;gm.style.left="";gm.style.right="";}
        }
      }
      fillSlot(autoSlot,overflow);
      const showMore=hasFolded||overflow.length>0;
      moreWrap.hidden=!showMore;
      if(!showMore){moreBtn.setAttribute("aria-expanded","false");moreMenu.hidden=true;}
      const activeInMore=Boolean(moreMenu.querySelector('[aria-current="page"],[data-active="true"]'));
      if(activeInMore)moreBtn.dataset.hasActive="true";
      else delete moreBtn.dataset.hasActive;
    }
    qa(".classic-nav-dropdown>.classic-nav-menu:not([hidden])",nav).forEach(clampMenu);
  };

  let raf=0;
  const sched=()=>{if(raf)return;raf=requestAnimationFrame(()=>{raf=0;sync();});};
  const refresh=()=>{measure();lastSig="";sync();};
  if("ResizeObserver" in win)new win.ResizeObserver(sched).observe(bar);
  win.addEventListener("resize",sched,{passive:true});
  sync();
  return refresh;
}).filter(Boolean);

if(doc.fonts&&doc.fonts.ready){
  doc.fonts.ready.then(()=>{for(const fn of controllers)fn();}).catch(()=>{});
}
})();`;
