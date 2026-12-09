import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

// Book search. localStorage.bookFixture holds comma-separated modes:
//   loading    a temporary copy of the title field remains until hydration completes
//   swap       the title field is replaced by a new element on the first keystroke (as Wikipedia does)
//   redraw     the Search button is replaced and moved when hovered
//   ambiguous  a second, identical Search button appears
//   unverified submitting does nothing
const books = `<!doctype html><meta charset="utf-8"><title>Book search</title><style>body{background:#eef8ff}</style><main>
<h1>Book search</h1><form action="/results"><fieldset>
<label for="q">Book title</label><input id="q" name="q" type="search" required>
<label for="format">Format</label><select id="format" name="format"><option>Any</option><option>Paperback</option><option>Hardcover</option></select>
<label><input name="stock" type="checkbox">In stock</label>
<button>Search</button><div id="suggestions"></div></fieldset></form></main><script>
const modes=(localStorage.bookFixture||"").split(","),btn=document.querySelector("button"),q=document.querySelector("#q");
document.querySelector("form").addEventListener("input", e => {
  if(e.target.name!=="q")return;
  const heading=document.createElement("h3");
  const prefix=document.createElement("span");prefix.textContent="Suggestion: ";
  const first=document.createElement("b"),rest=document.createElement("span");
  first.textContent=e.target.value.slice(0,3).toUpperCase();
  rest.textContent=e.target.value.slice(3);
  heading.append(prefix,first,rest);
  document.querySelector("#suggestions").replaceChildren(heading);
});
if (modes.includes("loading")) {
  const placeholder = q.cloneNode();
  q.removeAttribute("id");
  q.setAttribute("aria-label", "Book title");
  placeholder.removeAttribute("id");
  placeholder.setAttribute("aria-label", "Book title");
  q.before(placeholder);
  document.addEventListener("input", () => {
    if (placeholder.isConnected) sessionStorage.typedBeforeReady = "true";
  });
  window.addEventListener("load", () => setTimeout(() => {
    placeholder.remove();
    q.id = "q";
    sessionStorage.hydrated = "true";
  }, 1400));
}
if(modes.includes("no-field"))q.remove();
if(modes.includes("swap"))q.addEventListener("input",()=>{const fresh=q.cloneNode();fresh.removeAttribute("id");fresh.setAttribute("aria-label","Book title");fresh.value=q.value;q.replaceWith(fresh);fresh.focus();fresh.setSelectionRange(fresh.value.length,fresh.value.length);},{once:true});
if(modes.includes("ambiguous"))btn.after(btn.cloneNode(true));
if (modes.includes("redraw")) btn.onmouseenter = () => {
  const fresh = btn.cloneNode(true);
  fresh.style.marginLeft = (btn.offsetWidth + 80) + "px";
  fresh.addEventListener("click", e => {
    if (e.isTrusted) sessionStorage.redrawnSearchClicks = Number(sessionStorage.redrawnSearchClicks || 0) + 1;
  });
  btn.replaceWith(fresh);
};
if(modes.includes("unverified"))document.querySelector("form").onsubmit=e=>e.preventDefault();
</script>`;

const results = `<!doctype html><meta charset="utf-8"><title>Book results</title><style>body{background:#fff2dc}</style><main>
<h1></h1><p></p><button onclick="document.querySelector('[role=status]').hidden=false">Details</button><span role="status" hidden>Available</span><script>const q=new URLSearchParams(location.search);
document.querySelector("h1").textContent="Results for "+q.get("q");
document.querySelector("p").textContent=q.get("format")+(q.has("stock")?" · In stock":"");</script></main>`;

// Shop with real-site patterns: a styled checkbox whose input is invisible,
// product cards with identical “Add to cart” buttons, a fixed cookie bar and
// an alert that echoes the product. localStorage.shopFixture:
//   reorder  cards swap order and Gift wrap starts checked
//   missing  The Hobbit is sold out (its card is gone)
const shop = `<!doctype html><meta charset="utf-8"><title>Shop</title><main>
<h1>Shop</h1><p id="intro">Pick a book for the holidays.</p>
<label style="cursor:pointer"><input id="gift" type="checkbox" style="opacity:0;position:absolute"><span>🎁 Gift wrap</span></label>
<div style="height:1400px"></div><div class="cards"></div><p role="alert" hidden></p><div style="height:700px"></div></main>
<div style="position:fixed;left:0;right:0;bottom:0;height:96px;background:#222;color:#fff;padding:12px">We use cookies to remember your cart.</div>
<script>
const mode=localStorage.shopFixture||"",titles=mode==="reorder"?["The Hobbit","Dune"]:mode==="missing"?["Dune"]:["Dune","The Hobbit"];
document.querySelector("#gift").checked=mode==="reorder";
for(const title of titles){const card=document.createElement("div");card.innerHTML="<h3></h3><button>Add to cart</button>";card.querySelector("h3").textContent=title;
card.querySelector("button").onclick=()=>{const a=document.querySelector("[role=alert]");a.textContent="Added "+title+" to cart";a.hidden=false;};
document.querySelector(".cards").append(card);}
</script>`;

// A delegated disclosure with no button role. Expanding it replaces the header.
const thread = `<!doctype html><meta charset="utf-8"><title>Thread</title>
<style>.preview{cursor:pointer;position:relative;padding:16px}.star{position:absolute;left:45%;width:10%}</style>
<main><h1>Thread</h1></main><script>
const main = document.querySelector("main"), mode = localStorage.threadFixture;
const previews = mode === "missing" ? ["First note"] : ["First note", "Second note"];
if (mode === "reorder") previews.reverse();
if (mode === "duplicate") previews.push("Second note");
for (const preview of previews) {
  const item = document.createElement("article");
  item.innerHTML = '<header class="preview" aria-label="Open item"><b>Same sender</b> <span></span><button class="star">Star</button></header>';
  item.querySelector("span").textContent = preview;
  if (location.search === "?stars") {
    const star = item.querySelector(".star");
    star.id = "star-" + preview.replace(" ", "-");
    star.setAttribute("aria-pressed", "false");
    star.onclick = () => star.setAttribute("aria-pressed", "true");
  }
  if (location.search === "?icon") {
    item.dataset.recordId = preview;
    const caption = document.createElement("span");
    caption.textContent = preview;
    const icon = item.querySelector(".preview");
    icon.replaceChildren();
    icon.removeAttribute("aria-label");
    item.append(caption);
  }
  main.append(item);
}
if (location.search === "?older") {
  const more = document.createElement("button");
  more.textContent = "Older messages";
  main.prepend(more);
  const items = main.querySelectorAll("article");
  for (const item of items) item.hidden = mode !== "already";
  more.onclick = () => { for (const item of items) item.hidden = false; };
}
main.onclick = e => {
  if (e.target.closest(".star")) { main.dataset.starred = "true"; return; }
  const row = e.target.closest(".preview");
  if (row && mode !== "no-change") row.replaceWith("Full message: " + (row.parentElement.dataset.recordId || row.querySelector("span").textContent));
};
</script>`;

const workspace = `<!doctype html><meta charset="utf-8"><title>Notes</title>
<style>[contenteditable]{min-height:1.5em;border:1px solid} [popover]{inset:0 0 auto auto}</style>
<main><h1>Notes</h1>
<details><summary>Options</summary><p>Display options</p></details>
<button popovertarget="tip">Help</button><div id="tip" popover="manual">Help is open</div>
<div tabindex="0" aria-controls="filters">Filters</div><div id="filters" hidden>Filter settings</div>
<div contenteditable aria-label="Note"></div>
<div contenteditable="plaintext-only" aria-label="Category"></div>
<button id="open-report">Open report</button>
</main><script>
const mode = localStorage.workspaceFixture;
if (mode === "redirect") location.replace("#workspace/login");
document.querySelector("main").addEventListener("click", e => {
  if (e.target.closest("[aria-controls=filters]")) document.querySelector("#filters").hidden = false;
  if (e.target.closest("#open-report")) {
    const category = document.querySelector("[aria-label=Category]").innerText;
    const note = document.querySelector("[aria-label=Note]").innerText;
    location.hash = (mode === "wrong" ? "archive/" : "reports/") + encodeURIComponent(category) +
      "?" + new URLSearchParams({ note: mode === "wrong-query" ? "unrelated" : note });
  }
});
</script>`;

const reveal = `<!doctype html><meta charset="utf-8"><title>Interaction fixture</title><main><h1>Interaction fixture</h1>
<p>Reveal the result with a browser click.</p><div id="control"></div><p role="status" hidden>Revealed</p>
<label><input id="disable" type="checkbox">Disable response in fresh tabs</label><input id="prefilled" style="background:red" value="ordinary prefilled value"></main>
<script>
if(localStorage.privateFixture)document.body.append(document.createTextNode("sk-fixture000000000000"));
const root=document.querySelector('#control').attachShadow({mode:'open'});
root.innerHTML='<button>Reveal</button>';
const disabled=document.querySelector('#disable');
disabled.checked=localStorage.disabled==='true';
disabled.onchange=()=>localStorage.disabled=String(disabled.checked);
root.querySelector('button').onclick=e=>{if(e.isTrusted && localStorage.disabled!=='true')document.querySelector('[role=status]').hidden=false;};
</script>`;

export function fixture() {
  return createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    res.end({ "/books": books, "/results": results, "/shop": shop, "/thread": thread, "/workspace": workspace }[pathname] ?? reveal);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  fixture().listen(4173, "127.0.0.1", () => console.log("Open http://127.0.0.1:4173/"));
