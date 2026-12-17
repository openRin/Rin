import { createHash } from "node:crypto";
import { withBase } from "../paths.ts";
import { buildMermaidClientSnippet, resolveMermaidClientConfig } from "./client-mermaid.ts";
import type { DocsMermaidConfig } from "./types.ts";

export const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem("rin-docs-theme")||"auto";var d=m==="dark"||(m==="auto"&&window.matchMedia("(prefers-color-scheme:dark)").matches);var r=document.documentElement;r.classList.toggle("dark",d);r.dataset.colorMode=d?"dark":"light";r.dataset.themeMode=m}catch(e){}})();`;

function buildClientScriptBody(mermaidSnippet: string): string {
  return `(function(){
var root=document.documentElement;
var mq=window.matchMedia?window.matchMedia("(prefers-color-scheme: dark)"):null;

function applyThemeMode(mode){
  var m=mode==="light"||mode==="dark"?mode:"auto";
  var isDark=m==="dark"||(m==="auto"&&mq&&mq.matches);
  root.classList.toggle("dark",Boolean(isDark));
  root.dataset.colorMode=isDark?"dark":"light";
  root.dataset.themeMode=m;
  try{localStorage.setItem("rin-docs-theme",m);}catch(e){}
  document.querySelectorAll("[data-rin-mode]").forEach(function(btn){
    btn.setAttribute("aria-pressed",btn.getAttribute("data-rin-mode")===m?"true":"false");
  });
  refreshMermaidTheme();
}

try{applyThemeMode(localStorage.getItem("rin-docs-theme")||"auto");}catch(e){}

if(mq&&mq.addEventListener){
  mq.addEventListener("change",function(){
    if(root.dataset.themeMode==="auto")applyThemeMode("auto");
  });
}

document.querySelectorAll("[data-rin-theme-toggle]").forEach(function(themeBtn){
  themeBtn.addEventListener("click",function(){
    applyThemeMode(root.classList.contains("dark")?"light":"dark");
  });
});

document.querySelectorAll("[data-rin-mode]").forEach(function(btn){
  btn.addEventListener("click",function(){
    applyThemeMode(btn.getAttribute("data-rin-mode")||"auto");
  });
});

document.querySelectorAll("[data-rin-dropdown]").forEach(function(dd){
  var trigger=dd.querySelector("[data-rin-dropdown-trigger]");
  if(!trigger)return;
  trigger.addEventListener("click",function(e){
    e.stopPropagation();
    var open=dd.getAttribute("data-open")==="true";
    document.querySelectorAll("[data-rin-dropdown]").forEach(function(other){
      other.setAttribute("data-open","false");
      var ot=other.querySelector("[data-rin-dropdown-trigger]");
      if(ot)ot.setAttribute("aria-expanded","false");
    });
    dd.setAttribute("data-open",open?"false":"true");
    trigger.setAttribute("aria-expanded",open?"false":"true");
  });
});
document.addEventListener("click",function(){
  document.querySelectorAll("[data-rin-dropdown]").forEach(function(dd){
    dd.setAttribute("data-open","false");
    var t=dd.querySelector("[data-rin-dropdown-trigger]");
    if(t)t.setAttribute("aria-expanded","false");
  });
});

var drawer=document.querySelector("[data-rin-mobile-drawer]");
var backdrop=document.querySelector("[data-rin-mobile-backdrop]");
var menuBtn=document.querySelector("[data-rin-menu-toggle]");
var closeDrawerBtn=document.querySelector("[data-rin-mobile-close]");
function setDrawer(open){
  if(!drawer)return;
  drawer.setAttribute("data-open",open?"true":"false");
  if(backdrop)backdrop.setAttribute("data-open",open?"true":"false");
  if(menuBtn)menuBtn.setAttribute("aria-expanded",open?"true":"false");
  document.body.style.overflow=open?"hidden":"";
}
if(menuBtn)menuBtn.addEventListener("click",function(){
  setDrawer(drawer&&drawer.getAttribute("data-open")!=="true");
});
if(closeDrawerBtn)closeDrawerBtn.addEventListener("click",function(){setDrawer(false);});
if(backdrop)backdrop.addEventListener("click",function(){setDrawer(false);});

function copyText(text,btn){
  var done=function(){
    btn.setAttribute("data-copied","true");
    var prev=btn.textContent;
    btn.textContent=btn.getAttribute("data-copied-label")||"Copied";
    setTimeout(function(){
      btn.removeAttribute("data-copied");
      btn.textContent=prev;
    },1600);
  };
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done).catch(function(){});
  }
}

document.querySelectorAll(".rin-prose pre, [data-rin-copy-snippet]").forEach(function(el){
  if(el.tagName==="PRE"&&(el.getAttribute("data-language")||"").toLowerCase()==="mermaid")return;
  var codeEl=el.querySelector("code");
  if(!codeEl)return;
  var host=el;
  if(el.tagName==="PRE"){
    var parent=el.parentElement;
    if(parent&&parent.classList.contains("rin-code-block")){
      host=parent;
    }else if(el.parentNode){
      var wrap=document.createElement("div");
      wrap.className="rin-code-block";
      el.parentNode.insertBefore(wrap,el);
      wrap.appendChild(el);
      host=wrap;
    }
  }
  if(host.querySelector(":scope > .rin-copy-btn"))return;
  var btn=document.createElement("button");
  btn.type="button";
  btn.className="rin-copy-btn";
  btn.textContent=root.lang==="zh"?"复制":"Copy";
  btn.setAttribute("data-copied-label",root.lang==="zh"?"已复制":"Copied");
  btn.addEventListener("click",function(){copyText(codeEl.textContent||"",btn);});
  host.appendChild(btn);
});

var tocCard=document.querySelector("[data-rin-toc]");
var tocLinks=Array.prototype.slice.call(document.querySelectorAll("[data-rin-toc] a[href^='#']"));
if(tocLinks.length>0){
  var tocItems=tocLinks.map(function(a){
    var id=decodeURIComponent(a.getAttribute("href").slice(1));
    var el=document.getElementById(id);
    return el?{link:a,target:el}:null;
  }).filter(Boolean);
  var activeTocLink=null;
  var setActiveToc=function(nextLink){
    if(nextLink===activeTocLink)return;
    activeTocLink=nextLink;
    tocLinks.forEach(function(a){a.classList.toggle("is-active",a===nextLink);});
    if(tocCard&&nextLink&&tocCard.scrollHeight>tocCard.clientHeight){
      var top=nextLink.offsetTop;
      var bottom=top+nextLink.offsetHeight;
      var viewTop=tocCard.scrollTop;
      var viewBottom=viewTop+tocCard.clientHeight;
      if(top<viewTop+12){
        tocCard.scrollTop=Math.max(0,top-12);
      }else if(bottom>viewBottom-12){
        tocCard.scrollTop=bottom-tocCard.clientHeight+12;
      }
    }
  };
  var updateActiveToc=function(){
    if(tocItems.length===0)return;
    var atBottom=window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-2;
    if(atBottom){
      setActiveToc(tocItems[tocItems.length-1].link);
      return;
    }
    var current=tocItems[0].link;
    for(var i=0;i<tocItems.length;i++){
      if(tocItems[i].target.getBoundingClientRect().top<=112){
        current=tocItems[i].link;
      }else{
        break;
      }
    }
    setActiveToc(current);
  };
  var tocRaf=0;
  var scheduleTocUpdate=function(){
    if(tocRaf)return;
    tocRaf=window.requestAnimationFrame(function(){
      tocRaf=0;
      updateActiveToc();
    });
  };
  window.addEventListener("scroll",scheduleTocUpdate,{passive:true});
  window.addEventListener("resize",scheduleTocUpdate,{passive:true});
  window.addEventListener("hashchange",scheduleTocUpdate);
  updateActiveToc();
}

${mermaidSnippet}

var modal=document.querySelector("[data-rin-search-modal]");
var searchInput=document.querySelector("[data-rin-search-input]");
var searchResults=document.querySelector("[data-rin-search-results]");
var searchEmpty=document.querySelector("[data-rin-search-empty]");
var searchIndexUrl=modal?modal.getAttribute("data-search-index"):"";
var cachedEntries=null;
var activeIdx=-1;

function esc(s){
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function highlightMatch(text,q){
  if(!q)return esc(text);
  var idx=text.toLowerCase().indexOf(q.toLowerCase());
  if(idx===-1)return esc(text);
  return esc(text.slice(0,idx))+"<mark>"+esc(text.slice(idx,idx+q.length))+"</mark>"+esc(text.slice(idx+q.length));
}

function renderResults(q){
  if(!searchResults||!cachedEntries)return;
  var query=q.trim().toLowerCase();
  if(!query){
    searchResults.innerHTML="";
    if(searchEmpty)searchEmpty.hidden=false;
    activeIdx=-1;
    return;
  }
  var tokens=query.split(/s+/).filter(Boolean);
  var scored=[];
  for(var i=0;i<cachedEntries.length;i++){
    var item=cachedEntries[i];
    var hay=(item.title+" "+(item.section||"")+" "+item.excerpt).toLowerCase();
    var ok=true;
    for(var t=0;t<tokens.length;t++){
      if(hay.indexOf(tokens[t])===-1){ok=false;break;}
    }
    if(!ok)continue;
    var score=0;
    if(item.title.toLowerCase().indexOf(query)!==-1)score+=10;
    if(item.section&&item.section.toLowerCase().indexOf(query)!==-1)score+=6;
    if(!item.section)score+=2;
    scored.push({item:item,score:score});
  }
  scored.sort(function(a,b){return b.score-a.score;});
  var top=scored.slice(0,12);
  if(searchEmpty)searchEmpty.hidden=top.length>0;
  searchResults.innerHTML=top.map(function(row,idx){
    var it=row.item;
    var head=it.section?highlightMatch(it.title,tokens[0])+" · "+highlightMatch(it.section,tokens[0]):highlightMatch(it.title,tokens[0]);
    return '<a class="rin-search-item'+(idx===0?' is-selected':'')+'" href="'+esc(it.url)+'">'+
      '<div class="rin-search-item-title">'+head+'</div>'+
      '<div class="rin-search-item-excerpt">'+highlightMatch(it.excerpt,tokens[0])+'</div>'+
    '</a>';
  }).join("");
  activeIdx=top.length>0?0:-1;
}

function openSearch(){
  if(!modal)return;
  modal.hidden=false;
  document.body.style.overflow="hidden";
  if(searchInput){searchInput.focus();searchInput.select();}
  if(!cachedEntries&&searchIndexUrl){
    fetch(searchIndexUrl).then(function(r){return r.json();}).then(function(data){
      cachedEntries=Array.isArray(data)?data:[];
      if(searchInput&&searchInput.value)renderResults(searchInput.value);
    }).catch(function(){cachedEntries=[];});
  }
}

function closeSearch(){
  if(!modal)return;
  modal.hidden=true;
  document.body.style.overflow="";
}

document.querySelectorAll("[data-rin-search-trigger]").forEach(function(btn){
  btn.addEventListener("click",openSearch);
});
if(modal){
  modal.addEventListener("click",function(e){if(e.target===modal)closeSearch();});
  var closeBtn=modal.querySelector("[data-rin-search-close]");
  if(closeBtn)closeBtn.addEventListener("click",closeSearch);
}
if(searchInput){
  searchInput.addEventListener("input",function(){renderResults(searchInput.value);});
  searchInput.addEventListener("keydown",function(e){
    var items=searchResults?searchResults.querySelectorAll(".rin-search-item"):[];
    if(e.key==="ArrowDown"&&items.length>0){
      e.preventDefault();
      activeIdx=(activeIdx+1)%items.length;
    }else if(e.key==="ArrowUp"&&items.length>0){
      e.preventDefault();
      activeIdx=(activeIdx-1+items.length)%items.length;
    }else if(e.key==="Enter"&&activeIdx>=0&&items[activeIdx]){
      e.preventDefault();
      items[activeIdx].click();
      return;
    }else{return;}
    for(var i=0;i<items.length;i++)items[i].classList.toggle("is-selected",i===activeIdx);
  });
}

document.addEventListener("keydown",function(e){
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){
    e.preventDefault();
    if(modal&&!modal.hidden)closeSearch();else openSearch();
  }else if(e.key==="Escape"){
    if(modal&&!modal.hidden)closeSearch();
    setDrawer(false);
    document.querySelectorAll("[data-rin-dropdown]").forEach(function(dd){dd.setAttribute("data-open","false");});
  }
});
})();`;
}

export function buildDocsClientAsset(
  base: string,
  mermaid?: boolean | DocsMermaidConfig,
): {
  path: string;
  href: string;
  content: string;
} {
  const snippet = buildMermaidClientSnippet(resolveMermaidClientConfig(mermaid));
  const body = buildClientScriptBody(snippet);
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 8);
  const relPath = `assets/docs.${hash}.js`;
  return {
    path: relPath,
    href: withBase(base, relPath),
    content: body,
  };
}
