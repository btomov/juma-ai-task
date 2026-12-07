import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
export function fixture() {
  return createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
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
