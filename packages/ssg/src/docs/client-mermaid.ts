import type { DocsMermaidConfig } from "./types.ts";

export const DEFAULT_MERMAID_SCRIPT_URL =
  "https://cdn.jsdelivr.net/npm/mermaid@12/dist/mermaid.esm.min.mjs";
export const DEFAULT_MERMAID_FALLBACK_URL = "https://unpkg.com/mermaid@12/dist/mermaid.esm.min.mjs";

export interface ResolvedMermaidClientConfig {
  scriptUrl: string;
  fallbackScriptUrl?: string;
  cssUrl?: string;
}

export function resolveMermaidClientConfig(
  input?: boolean | DocsMermaidConfig,
): ResolvedMermaidClientConfig | null {
  if (input === false) return null;
  if (typeof input === "object" && input.enabled === false) return null;

  const scriptUrl =
    (typeof input === "object" ? input.scriptUrl?.trim() : "") || DEFAULT_MERMAID_SCRIPT_URL;
  const fallbackRaw =
    typeof input === "object" && input.fallbackScriptUrl !== undefined
      ? input.fallbackScriptUrl.trim()
      : DEFAULT_MERMAID_FALLBACK_URL;
  const fallbackScriptUrl = fallbackRaw && fallbackRaw !== scriptUrl ? fallbackRaw : undefined;
  const cssUrl = typeof input === "object" ? input.cssUrl?.trim() || undefined : undefined;

  return { scriptUrl, fallbackScriptUrl, cssUrl };
}

export function buildMermaidClientSnippet(config: ResolvedMermaidClientConfig | null): string {
  if (!config) {
    return "function refreshMermaidTheme(){}";
  }

  const urls = [config.scriptUrl, config.fallbackScriptUrl].filter((u): u is string => Boolean(u));
  const urlsJson = JSON.stringify(urls);
  const cssJson = JSON.stringify(config.cssUrl || "");

  return `var mermaidTargets=[];
var mermaidApi=null;
var mermaidPromise=null;
var mermaidLastDark=null;
var mermaidCounter=0;
var mermaidUrls=${urlsJson};
var mermaidCssUrl=${cssJson};
function isDarkColorMode(){
  return root.classList.contains("dark")||root.dataset.colorMode==="dark";
}
function ensureMermaidCss(){
  if(!mermaidCssUrl)return;
  if(document.querySelector('link[data-rin-mermaid-css="true"]'))return;
  var link=document.createElement("link");
  link.rel="stylesheet";
  link.href=mermaidCssUrl;
  link.setAttribute("data-rin-mermaid-css","true");
  document.head.appendChild(link);
}
function loadScriptFallback(url){
  return new Promise(function(resolve,reject){
    var s=document.createElement("script");
    s.src=url;
    s.async=true;
    s.onload=function(){resolve(window.mermaid||null);};
    s.onerror=function(){reject(new Error("Failed to load "+url));};
    document.head.appendChild(s);
  });
}
function loadMermaidFromUrl(url){
  return import(url).then(function(mod){
    var api=(mod&&mod.default)||mod||window.mermaid;
    if(api&&typeof api.render==="function")return api;
    return loadScriptFallback(url);
  }).catch(function(){
    if(window.mermaid&&typeof window.mermaid.render==="function")return window.mermaid;
    return loadScriptFallback(url);
  }).then(function(api){
    if(api&&typeof api.render==="function")return api;
    throw new Error("Mermaid API unavailable");
  });
}
function getMermaidApi(){
  if(mermaidApi)return Promise.resolve(mermaidApi);
  if(mermaidPromise)return mermaidPromise;
  ensureMermaidCss();
  var idx=0;
  function tryNext(){
    if(idx>=mermaidUrls.length)return Promise.reject(new Error("Failed to load Mermaid"));
    var url=mermaidUrls[idx++];
    return loadMermaidFromUrl(url).catch(function(){return tryNext();});
  }
  mermaidPromise=tryNext().then(function(api){
    mermaidApi=api;
    return api;
  }).catch(function(err){
    mermaidPromise=null;
    throw err;
  });
  return mermaidPromise;
}
var MERMAID_LIGHT_VARS={
  background:"transparent",
  mainBkg:"#ffe4e6",
  primaryColor:"#ffe4e6",
  primaryBorderColor:"#f43f5e",
  primaryTextColor:"#18181b",
  secondaryColor:"#e0f2fe",
  secondaryBorderColor:"#0ea5e9",
  secondaryTextColor:"#18181b",
  tertiaryColor:"#ede9fe",
  tertiaryBorderColor:"#8b5cf6",
  tertiaryTextColor:"#18181b",
  textColor:"#18181b",
  nodeTextColor:"#18181b",
  nodeBorder:"#f43f5e",
  lineColor:"#64748b",
  arrowheadColor:"#64748b",
  defaultLinkColor:"#64748b",
  edgeLabelBackground:"#ffffff",
  labelBackgroundColor:"#ffffff",
  clusterBkg:"#f8fafc",
  clusterBorder:"#cbd5e1",
  actorBkg:"#e0f2fe",
  actorBorder:"#0ea5e9",
  actorTextColor:"#18181b",
  actorLineColor:"#94a3b8",
  signalColor:"#475569",
  signalTextColor:"#18181b",
  noteBkgColor:"#fef3c7",
  noteBorderColor:"#f59e0b",
  noteTextColor:"#18181b",
  stateBkg:"#ede9fe",
  stateBorder:"#8b5cf6",
  stateLabelColor:"#18181b",
  transitionColor:"#64748b",
  transitionLabelColor:"#334155",
  borderColorArray:["#f43f5e","#0ea5e9","#8b5cf6","#10b981","#f59e0b","#06b6d4","#6366f1","#d946ef","#f97316","#14b8a6","#3b82f6","#ec4899"],
  bkgColorArray:["#ffe4e6","#e0f2fe","#ede9fe","#d1fae5","#fef3c7","#cffafe","#e0e7ff","#fae8ff","#ffedd5","#ccfbf1","#dbeafe","#fce7f3"],
  dropShadow:"none",
  nodeShadow:false,
  fontFamily:"inherit",
  fontSize:"14px"
};
var MERMAID_DARK_VARS={
  background:"transparent",
  mainBkg:"#3f1926",
  primaryColor:"#3f1926",
  primaryBorderColor:"#fb7185",
  primaryTextColor:"#f4f4f5",
  secondaryColor:"#133144",
  secondaryBorderColor:"#38bdf8",
  secondaryTextColor:"#f4f4f5",
  tertiaryColor:"#2a204a",
  tertiaryBorderColor:"#a78bfa",
  tertiaryTextColor:"#f4f4f5",
  textColor:"#f4f4f5",
  nodeTextColor:"#f4f4f5",
  nodeBorder:"#fb7185",
  lineColor:"#94a3b8",
  arrowheadColor:"#94a3b8",
  defaultLinkColor:"#94a3b8",
  edgeLabelBackground:"#27272a",
  labelBackgroundColor:"#27272a",
  clusterBkg:"#232328",
  clusterBorder:"#52525b",
  actorBkg:"#133144",
  actorBorder:"#38bdf8",
  actorTextColor:"#f4f4f5",
  actorLineColor:"#64748b",
  signalColor:"#cbd5e1",
  signalTextColor:"#f4f4f5",
  noteBkgColor:"#3d2c12",
  noteBorderColor:"#fbbf24",
  noteTextColor:"#fef3c7",
  stateBkg:"#2a204a",
  stateBorder:"#a78bfa",
  stateLabelColor:"#f4f4f5",
  transitionColor:"#94a3b8",
  transitionLabelColor:"#e4e4e7",
  borderColorArray:["#fb7185","#38bdf8","#a78bfa","#34d399","#fbbf24","#22d3ee","#818cf8","#e879f9","#fb923c","#2dd4bf","#60a5fa","#f472b6"],
  bkgColorArray:["#3f1926","#133144","#2a204a","#11352a","#3d2c12","#11343d","#1f254a","#3b1c45","#3f2414","#113634","#172c4a","#401a30"],
  dropShadow:"none",
  nodeShadow:false,
  fontFamily:"inherit",
  fontSize:"14px"
};
var MERMAID_THEME_CSS=".node rect,.node circle,.node ellipse,.node polygon,.node path,.cluster rect,.label-container,.edgeLabel rect,.edgeLabel .labelBkg,.statediagram-state rect,.actor,.note,.branchLabelBkg{filter:none!important;box-shadow:none!important}.nodeLabel{font-weight:500;line-height:1.45}.edgeLabel .labelBkg{border-radius:6px;padding:2px 6px}.edgeLabel p,.edgeLabel span{font-size:12.5px;font-weight:500}";
function configureMermaid(api,dark){
  mermaidLastDark=dark;
  api.initialize({
    startOnLoad:false,
    theme:dark?"redux-dark-color":"redux-color",
    look:"neo",
    themeVariables:dark?MERMAID_DARK_VARS:MERMAID_LIGHT_VARS,
    themeCSS:MERMAID_THEME_CSS,
    securityLevel:"strict",
    fontFamily:"inherit"
  });
}
function stripMermaidShadows(container){
  container.querySelectorAll("filter").forEach(function(el){
    if(el.parentNode)el.parentNode.removeChild(el);
  });
  container.querySelectorAll("[filter]").forEach(function(el){
    el.removeAttribute("filter");
  });
}
function renderOneMermaid(api,container,source){
  mermaidCounter+=1;
  var id="rin-mmd-"+Date.now()+"-"+mermaidCounter;
  return api.render(id,source).then(function(res){
    container.innerHTML=res&&res.svg?res.svg:"";
    stripMermaidShadows(container);
    if(res&&typeof res.bindFunctions==="function")res.bindFunctions(container);
    return true;
  }).catch(function(){
    var orphan=document.getElementById(id);
    if(orphan&&orphan.parentNode)orphan.parentNode.removeChild(orphan);
    var orphanWrap=document.getElementById("d"+id);
    if(orphanWrap&&orphanWrap.parentNode)orphanWrap.parentNode.removeChild(orphanWrap);
    return false;
  });
}
function refreshMermaidTheme(){
  if(!mermaidApi||mermaidTargets.length===0)return;
  var dark=isDarkColorMode();
  if(dark===mermaidLastDark)return;
  configureMermaid(mermaidApi,dark);
  Promise.all(mermaidTargets.map(function(t){
    return renderOneMermaid(mermaidApi,t.container,t.source);
  }));
}
(function initMermaid(){
  var pres=Array.prototype.slice.call(document.querySelectorAll('.rin-prose pre[data-language="mermaid"]'));
  if(pres.length===0)return;
  pres.forEach(function(pre){pre.setAttribute("data-rin-mermaid-state","loading");});
  getMermaidApi().then(function(api){
    configureMermaid(api,isDarkColorMode());
    return pres.reduce(function(chain,pre){
      return chain.then(function(){
        var codeEl=pre.querySelector("code");
        var source=(codeEl?codeEl.textContent:pre.textContent)||"";
        if(!source.trim()){
          pre.removeAttribute("data-rin-mermaid-state");
          return;
        }
        var container=document.createElement("div");
        container.className="rin-mermaid";
        container.setAttribute("data-language","mermaid");
        return renderOneMermaid(api,container,source).then(function(ok){
          if(!ok){
            pre.removeAttribute("data-rin-mermaid-state");
            return;
          }
          pre.setAttribute("data-rin-mermaid-state","rendered");
          if(pre.parentNode)pre.parentNode.replaceChild(container,pre);
          mermaidTargets.push({container:container,source:source});
        });
      });
    },Promise.resolve()).then(function(){
      if(isDarkColorMode()!==mermaidLastDark)refreshMermaidTheme();
    });
  }).catch(function(){
    pres.forEach(function(pre){pre.removeAttribute("data-rin-mermaid-state");});
  });
})();`;
}
