import { describe, type Draft, type Recording, type Result } from "../shared";
const el = (id: string) => document.getElementById(id)!;
const tabSelect = el("tabs") as HTMLSelectElement;
const nameInput = el("name") as HTMLInputElement;
async function tabs() {
  const old = tabSelect.value;
  const items = (await chrome.tabs.query({ currentWindow: true }))
    .filter((t) => t.url?.match(/^https?:/))
    .sort((a, b) => Number(b.active) - Number(a.active));
  tabSelect.replaceChildren(
    ...items.map(
      (t) => new Option(t.title || new URL(t.url!).host, String(t.id)),
    ),
  );
  if (items.some((t) => String(t.id) === old)) tabSelect.value = old;
}
async function render() {
  const [{ draft, running }, saved] = await Promise.all([
    chrome.storage.session.get(["draft", "running"]),
    chrome.storage.local.get(["recordings", "lastRun"]),
  ]);
  const recordings = (saved.recordings ?? []) as Recording[];
  const lastRun = saved.lastRun as Result | undefined;
  const d = draft as Draft | undefined;
  el("setup").hidden = !!d;
  el("capture").hidden = !d;
  (el("record") as HTMLButtonElement).disabled = !!running || !tabSelect.value;
  el("instruction").textContent =
    d?.issue ||
    (d?.click
      ? "Captured a click on " +
        (d.click.target.label || d.click.target.role) +
        "."
      : "Click a control in the selected tab, then review its effect.");
  el("review").hidden = !d?.click || !!d.check;
  el("details").hidden = !d?.check;
  el("check").textContent = d?.check ? describe(d.check) : "";
  el("library").replaceChildren();
  if (!recordings.length)
    el("library").textContent = "Saved recordings will appear here.";
  for (const rec of recordings as Recording[]) {
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("span");
    label.textContent = rec.name;
    const run = document.createElement("button");
    run.textContent = "Run";
    run.className = "secondary";
    run.disabled = !!d || !!running;
    run.onclick = () => act("run", { id: rec.id });
    row.append(label, run);
    el("library").append(row);
  }
  el("activity").hidden = !running && !lastRun;
  el("stop").hidden = !running;
  el("status").textContent = running
    ? "Running " + running + "…"
    : lastRun
      ? lastRun.outcome.toUpperCase() + " · " + lastRun.reason
      : "";
}
async function act(type: string, fields = {}) {
  el("error").textContent = "";
  try {
    const response = await chrome.runtime.sendMessage({ type, ...fields });
    if (response.error) throw Error(response.error);
  } catch (e) {
    el("error").textContent =
      e instanceof Error ? e.message : "Operation interrupted.";
  }
  await render();
}
for (const type of ["review", "discard", "stop"])
  el(type).onclick = () => act(type);
el("record").onclick = () => {
  nameInput.value = "";
  return act("record", { tabId: Number(tabSelect.value) });
};
el("save").onclick = () => act("save", { name: nameInput.value });
chrome.storage.onChanged.addListener(render);
window.addEventListener("focus", () => tabs().then(render));
tabs().then(render);
