import { createHash } from "node:crypto";
import { withBase } from "../paths.ts";

export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("rin-docs-theme");var d=t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme:dark)").matches);var r=document.documentElement;r.classList.toggle("dark",d);r.dataset.colorMode=d?"dark":"light"}catch(e){}})();`;

const CLIENT_SCRIPT_BODY = `(function(){
var root=document.documentElement;
var themeBtn=document.querySelector("[data-rin-theme-toggle]");
if(themeBtn){
  themeBtn.addEventListener("click",function(){
    var next=!root.classList.contains("dark");
    root.classList.toggle("dark",next);
    root.dataset.colorMode=next?"dark":"light";
    try{localStorage.setItem("rin-docs-theme",next?"dark":"light");}catch(e){}
  });
}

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

var sidebar=document.querySelector("[data-rin-sidebar]");
var backdrop=document.querySelector("[data-rin-sidebar-backdrop]");
var menuBtn=document.querySelector("[data-rin-menu-toggle]");
function setSidebar(open){
  if(!sidebar)return;
  sidebar.setAttribute("data-open",open?"true":"false");
  if(backdrop)backdrop.setAttribute("data-open",open?"true":"false");
  if(menuBtn)menuBtn.setAttribute("aria-expanded",open?"true":"false");
}
if(menuBtn)menuBtn.addEventListener("click",function(){
  setSidebar(sidebar&&sidebar.getAttribute("data-open")!=="true");
});
if(backdrop)backdrop.addEventListener("click",function(){setSidebar(false);});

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

document.querySelectorAll(".rin-prose pre, [data-rin-copy-snippet]").forEach(function(pre){
  if(pre.querySelector(".rin-copy-btn"))return;
  var codeEl=pre.querySelector("code");
  if(!codeEl)return;
  var btn=document.createElement("button");
  btn.type="button";
  btn.className="rin-copy-btn";
  btn.textContent=root.lang==="zh"?"复制":"Copy";
  btn.setAttribute("data-copied-label",root.lang==="zh"?"已复制":"Copied");
  btn.addEventListener("click",function(){copyText(codeEl.textContent||"",btn);});
  pre.appendChild(btn);
});

var tocLinks=Array.prototype.slice.call(document.querySelectorAll("[data-rin-toc] a[href^='#']"));
if(tocLinks.length>0&&"IntersectionObserver"in window){
  var map=new Map();
  tocLinks.forEach(function(a){
    var id=decodeURIComponent(a.getAttribute("href").slice(1));
    var el=document.getElementById(id);
    if(el)map.set(el,a);
  });
  var setActive=function(activeLink){
    tocLinks.forEach(function(a){a.classList.toggle("is-active",a===activeLink);});
  };
  var io=new IntersectionObserver(function(entries){
    for(var i=0;i<entries.length;i++){
      if(entries[i].isIntersecting){
        var link=map.get(entries[i].target);
        if(link)setActive(link);
        break;
      }
    }
  },{rootMargin:"-80px 0px -70% 0px"});
  map.forEach(function(_a,el){io.observe(el);});
}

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
    setSidebar(false);
    document.querySelectorAll("[data-rin-dropdown]").forEach(function(dd){dd.setAttribute("data-open","false");});
  }
});
})();`;

export function buildDocsClientAsset(base: string): {
  path: string;
  href: string;
  content: string;
} {
  const hash = createHash("sha256").update(CLIENT_SCRIPT_BODY).digest("hex").slice(0, 8);
  const relPath = `assets/docs.${hash}.js`;
  return {
    path: relPath,
    href: withBase(base, relPath),
    content: CLIENT_SCRIPT_BODY,
  };
}
