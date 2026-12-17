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
function configureMermaid(api,dark){
  mermaidLastDark=dark;
  api.initialize({
    startOnLoad:false,
    theme:dark?"dark":"neutral",
    securityLevel:"strict",
    fontFamily:"inherit"
  });
}
function renderOneMermaid(api,container,source){
  mermaidCounter+=1;
  var id="rin-mmd-"+Date.now()+"-"+mermaidCounter;
  return api.render(id,source).then(function(res){
    container.innerHTML=res&&res.svg?res.svg:"";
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
