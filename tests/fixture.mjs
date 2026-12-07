import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
export function fixture() {
  return createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/books") {
      res.end(`<!doctype html><meta charset="utf-8"><title>Book search</title><main>
      <h1>Book search</h1><form action="/results">
      <label for="q">Book title</label><input id="q" name="q" type="search" required>
      <label for="format">Format</label><select id="format" name="format"><option>Any</option><option>Paperback</option><option>Hardcover</option></select>
      <label><input name="stock" type="checkbox">In stock</label>
      <button>Search</button></form></main><script>
      const btn=document.querySelector("button"),mode=localStorage.bookFixture;
      if(mode==="ambiguous")btn.after(btn.cloneNode(true));
      if(mode==="redraw")btn.onmouseenter=()=>{const fresh=btn.cloneNode(true);fresh.style.marginLeft="24px";btn.replaceWith(fresh);};
      if(mode==="unverified")document.querySelector("form").onsubmit=e=>e.preventDefault();
      </script>`);
      return;
    }
    if (url.pathname === "/results") {
      res.end(`<!doctype html><meta charset="utf-8"><title>Book results</title><main>
        <h1></h1><p></p><button onclick="document.querySelector('[role=status]').hidden=false">Details</button><span role="status" hidden>Available</span><script>const q=new URLSearchParams(location.search);
        document.querySelector("h1").textContent="Results for "+q.get("q");
        document.querySelector("p").textContent=q.get("format")+(q.has("stock")?" · In stock":"");</script></main>`);
      return;
    }
    res.end(`<!doctype html><meta charset="utf-8"><title>Interaction fixture</title><main><h1>Interaction fixture</h1>
    <p>Reveal the result with a browser click.</p><div id="control"></div><p role="status" hidden>Revealed</p>
    <label><input id="disable" type="checkbox">Disable response in fresh tabs</label></main>
    <script>
    const root=document.querySelector('#control').attachShadow({mode:'open'});
    root.innerHTML='<button>Reveal</button>';
    const disabled=document.querySelector('#disable');
    disabled.checked=localStorage.disabled==='true';
    disabled.onchange=()=>localStorage.disabled=String(disabled.checked);
    root.querySelector('button').onclick=e=>{if(e.isTrusted && localStorage.disabled!=='true')document.querySelector('[role=status]').hidden=false;};
    </script>`);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  fixture().listen(4173, "127.0.0.1", () =>
    console.log("Open http://127.0.0.1:4173/"),
  );
