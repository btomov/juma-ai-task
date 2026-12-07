import type { Click, Landmark, Observation, State, Target } from "../shared";

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

const controls = "button,a[href],input[type=button],input[type=submit],input[type=checkbox],input[type=radio],[role=button],[role=link],[role=checkbox],[role=switch],summary";
const landmarks = "main,nav,form,aside,dialog,h1,h2,h3,h4,h5,h6,[role=heading],[role=status],[role=alert],[role=dialog],[role=main],[role=region],[role=navigation]";
const encoder = new TextEncoder();
function digest(text: string) {
  return text ? bytesToHex(sha256(encoder.encode(text))) : "";
}
function visible(el: Element) {
  return el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) && el.getClientRects().length > 0;
}
function role(el: Element): string {
  const explicit = el.getAttribute("role");
  const roles = ["heading","status","alert","dialog","main","region","navigation","form","button","link","switch","checkbox","radio"];
  if (explicit && roles.includes(explicit)) return explicit;
  if (/^H[1-6]$/.test(el.tagName)) return "heading";
  if (el instanceof HTMLInputElement) return ["checkbox","radio"].includes(el.type) ? el.type : "button";
  return ({A:"link",NAV:"navigation",ASIDE:"complementary",SUMMARY:"button"} as Record<string,string>)[el.tagName] ?? el.localName;
}
function name(el: Element) {
  const refs = el.getAttribute("aria-labelledby")?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(" ");
  const label = el instanceof HTMLInputElement ? Array.from(el.labels ?? [], l=>l.textContent).join(" ") : "";
  const own = ["button","link","heading"].includes(role(el)) ? el.textContent : "";
  return (refs || el.getAttribute("aria-label") || label || own || "").trim().replace(/\s+/g," ");
}
function state(el?: Element): State | null {
  if (!el) return null;
  if (el instanceof HTMLInputElement && ["radio","checkbox"].includes(el.type))
    return {property:"checked",value:String(el.checked)};
  for (const property of ["aria-checked","aria-expanded","aria-pressed"]) {
    const value = el.getAttribute(property);
    if (value === "true" || value === "false") return {property,value};
  }
  return null;
}
function identify(el: Element): Target {
  const container = el.parentElement?.closest("form,nav,dialog,section,main,[role=dialog],[role=region]");
  const evidence = [name(el), el.id, el.getAttribute("data-testid") ?? "", container ? name(container) : ""];
  const [label,id,testId,scope] = evidence.map(digest);
  return {role:role(el),name:label,id,testId,scope};
}
function snapshot(): Observation {
  const origin = location.origin;
  const path = location.pathname;
  const items = Array.from(document.querySelectorAll(landmarks)).filter(visible).map(el => ({
    role:role(el), identity:name(el) || el.id || ""
  }));
  return {origin,pathDigest:digest(path),landmarks:items.map(item=>({
    role:item.role,identity:digest(item.identity)
  }))};
}
async function matches(target: Target) {
  const candidates = Array.from(document.querySelectorAll(controls)).filter(el=>role(el) === target.role && visible(el));
  const evidence = await Promise.all(candidates.map(identify));
  return candidates.filter((_,i)=> (["name","id","testId","scope"] as const).every(k=>!target[k] || target[k] === evidence[i][k]));
}
async function probe(target: Target, point: boolean) {
  const items = await matches(target);
  if (items.length !== 1) return {count:items.length,state:null};
  const el = items[0];
  const result = {count:1,state:state(el)};
  if (!point || el.matches(":disabled,[aria-disabled=true]")) return result;
  el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
  const rect = () => {
    const b = el.getBoundingClientRect();
    return {x:(Math.max(0,b.left)+Math.min(innerWidth,b.right))/2,y:(Math.max(0,b.top)+Math.min(innerHeight,b.bottom))/2};
  };
  const a = rect();
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  const b = rect();
  if (!el.isConnected || a.x !== b.x || a.y !== b.y || !el.contains(document.elementFromPoint(b.x,b.y))) return result;
  return {...result,point:b};
}
function install() {
  let armed = false;
  let down: {el:Element; initial:State|null} | undefined;
  const control = (e:Event) => e.composedPath().find(node=>node instanceof Element && node.matches(controls)) as Element|undefined;
  window.addEventListener("pointerdown", e=>{
    if (!armed || !e.isTrusted) return;
    const el = control(e);
    down = el ? {el,initial:state(el)} : undefined;
  },true);
  window.addEventListener("click", e=>{
    if (!armed || !e.isTrusted) return;
    armed = false;
    const el = control(e);
    if (!el || e.button !== 0 || !down || down.el !== el) {
      void chrome.runtime.sendMessage({type:"unsupported"});
      return;
    }
    const initial = down.initial;
    const click: Click = {target:identify(el),before:snapshot(),initial};
    void chrome.runtime.sendMessage({type:"captured",click});
  },true);
  chrome.runtime.onMessage.addListener((msg,_sender,reply)=>{
    if (msg.type === "arm") { armed=true; down=undefined; reply(true); return; }
    if (msg.type === "disarm") {armed=false; reply(true); return;}
    const task = msg.type === "snapshot" ? snapshot() : msg.type === "probe" ? probe(msg.target,msg.point) : null;
    if (!task) return;
    Promise.resolve(task).then(reply,()=>reply(null));
    return true;
  });
}
const world = globalThis as typeof globalThis & {showMeOnceReady?:boolean};
if (!world.showMeOnceReady) {world.showMeOnceReady=true;install();}
