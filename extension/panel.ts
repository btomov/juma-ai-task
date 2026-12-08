import { importArchive } from "./import";
import { preview } from "./preview";
import { downloadArchive } from "./archive";
import {
  isTask,
  manualStepDelay,
  stepDelaysMs,
  summary,
  verification,
  type Draft,
  type Result,
  type Task,
} from "../shared";
const el = (id: string) => document.getElementById(id)!;
el("version").textContent = "v" + chrome.runtime.getManifest().version;
const tabSelect = el("tabs") as HTMLSelectElement;
const pace = el("step-delay") as HTMLSelectElement;
for (const ms of stepDelaysMs) {
  const label = ms === 0 ? "No pause" : ms === 1000 ? "1 second" : (ms / 1000) + " seconds";
  pace.add(new Option(label, String(ms)));
}
pace.onchange = async () => {
  try {
    await chrome.storage.local.set({ stepDelayMs: Number(pace.value) });
  } catch {
    el("error").textContent = "Could not save your playback speed.";
  }
};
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
let renderVersion = 0;
async function render() {
  const version = ++renderVersion;
  const [{ draft, running }, saved] = await Promise.all([
    chrome.storage.session.get(["draft", "running"]),
    chrome.storage.local.get(["recordings", "lastRun", "stepDelayMs"]),
  ]);
  const last = saved.lastRun as Result | undefined;
  let displayedRun = last;
  if (last && selection?.head === last.runId && selection.id !== last.runId) {
    const key = "run_" + selection.id;
    const savedRun = (await chrome.storage.local.get(key))[key] as Result | undefined;
    displayedRun = savedRun ?? last;
  }
  if (version !== renderVersion) return;
  pace.value = String(manualStepDelay(saved.stepDelayMs));
  pace.disabled = !!running;
  const recordings = ((saved.recordings ?? []) as unknown[]).filter(isTask);
  const d = draft as Draft | undefined;
  el("setup").hidden = !!d;
  el("capture").hidden = !d;
  (el("record") as HTMLButtonElement).disabled = !!running || !tabSelect.value;
  const steps = d?.steps ?? [];
  el("instruction").textContent =
    d?.issue ||
    (steps.length
      ? steps.length +
        " step" +
        (steps.length === 1 ? "" : "s") +
        " · " +
        summary(steps.at(-1)!)
      : "Perform the task in the selected tab, then review the recorded steps.");
  el("review").hidden = !d || !!d.issue || !!d.reviewed;
  el("details").hidden = !d?.reviewed;
  (el("save") as HTMLButtonElement).disabled =
    !steps.length || steps.some((s) => !s.check);
  if (d?.reviewed && !el("check").children.length) {
    steps.forEach((s, i) => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = summary(s);
      const note = document.createElement("div");
      note.textContent = verification(s, steps);
      item.append(title, note);
      if (s.input?.example !== undefined) {
        const label = document.createElement("label");
        label.className = "choice";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = true;
        box.value = String(i);
        label.append(box, " Keep example value “" + s.input.example + "”");
        item.append(label);
      } else if (s.action === "fill") item.append("Input value withheld");
      el("check").append(item);
    });
  } else if (!d?.reviewed) el("check").replaceChildren();
  el("library").replaceChildren();
  if (!recordings.length)
    el("library").textContent = "Saved recordings will appear here.";
  for (const rec of recordings as Task[]) {
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("span");
    label.textContent = rec.name;
    const run = document.createElement("button");
    run.textContent = "Run";
    run.className = "secondary";
    run.disabled = !!d || !!running;
    run.onclick = () => {
      const fields = rec.steps
        .map((s, i) => ({ s, i }))
        .filter(({ s }) => s.action === "fill");
      if (!fields.length) return act("run", { id: rec.id });
      el("inputs").replaceChildren();
      el("task-name").textContent = rec.name;
      for (const { s, i } of fields) {
        const label = document.createElement("label");
        label.textContent = s.target.label || "Text input " + (i + 1);
        const box = document.createElement("input");
        box.name = String(i);
        box.autocomplete = "off";
        box.value = s.input?.example ?? "";
        label.append(box);
        el("inputs").append(label);
      }
      const form = el("parameters") as HTMLFormElement;
      form.hidden = false;
      form.querySelector("input")?.focus();
      form.onsubmit = (e) => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        closeInputs();
        void act("run", { id: rec.id, values });
      };
    };
    const remove = document.createElement("button");
    remove.textContent = "Delete";
    remove.className = "secondary";
    remove.disabled = run.disabled;
    remove.setAttribute("aria-label", "Delete " + rec.name);
    remove.onclick = () => {
      if (confirm("Delete “" + rec.name + "”? Agents will no longer see this tool."))
        void act("delete", { id: rec.id });
    };
    const saveFile = document.createElement("button");
    saveFile.textContent = "Export";
    saveFile.className = "secondary";
    saveFile.onclick = () => exportFile(rec);
    row.append(label, run, saveFile, remove);
    el("library").append(row);
  }
  el("activity").hidden = !running && !displayedRun;
  el("stop").hidden = !running;
  el("run-exports").hidden = !!running || !displayedRun;
  if (!running && last) void listRuns(last).catch(() => {
    listedRun = "";
    el("error").textContent = "Could not read the run history.";
  });
  el("outcomes").replaceChildren();
  if (!running && displayedRun?.steps)
    for (const [index, step] of displayedRun.steps.entries()) {
      const row = document.createElement("li");
      row.textContent = step.action + " · " + step.outcome;
      if (displayedRun.recording?.steps[index]?.action === "fill") {
        const input = document.createElement("div");
        input.textContent = displayedRun.inputs?.[index] === undefined
          ? "Input value withheld" : "Input · " + displayedRun.inputs[index];
        row.append(input);
      }
      if (step.outcome !== "pending") row.append(preview(step.screenshot, displayedRun.runId, index));
      el("outcomes").append(row);
    }
  el("status").textContent = running
    ? "Running " + running + "…"
    : displayedRun
      ? displayedRun.outcome.toUpperCase() + " · " + displayedRun.reason
      : "";
}
const runSelect = el("saved-runs") as HTMLSelectElement;
let selection: { head: string; id: string } | undefined;
runSelect.onchange = () => {
  selection = { head: listedRun, id: runSelect.value };
  void render();
};
let listedRun = "";
async function listRuns(last: Result) {
  if (listedRun === last.runId) return;
  listedRun = last.runId;
  const exportButton = el("export-run") as HTMLButtonElement;
  exportButton.disabled = true;
  const local = chrome.storage.local;
  const keys = typeof local.getKeys === "function" ? await local.getKeys() : Object.keys(await local.get(null));
  const history = Object.values(await local.get(keys.filter((key) => key.startsWith("run_")))) as Result[];
  const previous = history.filter((r) => r.runId !== last.runId)
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
  if (listedRun !== last.runId) return;
  runSelect.replaceChildren(...[last, ...previous].map((r) => {
    const time = r.startedAt ? new Date(r.startedAt).toLocaleString() : r.runId.slice(0, 8);
    return new Option((r.recording?.name ?? "Run") + " · " + r.outcome + " · " + time, r.runId);
  }));
  if (selection?.head === last.runId && previous.some(r => r.runId === selection!.id))
    runSelect.value = selection.id;
  exportButton.disabled = false;
}
async function exportFile(task?: Task, result?: Result) {
  try {
    await downloadArchive(task, result);
  } catch (error) {
    el("error").textContent = error instanceof Error ? error.message : "Could not export the saved file.";
  }
}
el("export-run").onclick = async () => {
  const key = "run_" + runSelect.value;
  const saved = await chrome.storage.local.get([key, "lastRun", "recordings"]);
  const last = saved.lastRun as Result | undefined;
  const run = (saved[key] ?? (last?.runId === runSelect.value && last)) as Result | undefined;
  if (!run) return;
  const source = (saved.recordings as Task[] | undefined)?.find((r) => r.id === run.recordingId);
  await exportFile(source, run);
};
const picker = el("import-files") as HTMLInputElement;
const importButton = el("import") as HTMLButtonElement;
importButton.onclick = () => picker.click();
picker.onchange = async () => {
  const files = Array.from(picker.files ?? []);
  picker.value = "";
  if (!files.length) return;
  importButton.disabled = true;
  const status = el("import-status");
  status.textContent = "Importing…";
  const results: string[] = [];
  try {
    for (const file of files) {
      try {
        results.push(file.name + " — " + await importArchive(file));
      } catch (e) {
        results.push(file.name + " — " + (e instanceof Error ? e.message : "Import failed."));
      }
    }
    status.textContent = results.join("\n");
    await render();
  } finally { importButton.disabled = false; }
};
function closeInputs() {
  el("parameters").hidden = true;
  el("inputs").replaceChildren();
}
el("cancel-inputs").onclick = closeInputs;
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
  closeInputs();
  nameInput.value = "";
  (el("description") as HTMLInputElement).value = "";
  return act("record", {
    tabId: Number(tabSelect.value),
    share: (el("share") as HTMLInputElement).checked,
  });
};
el("save").onclick = () =>
  act("save", {
    name: nameInput.value,
    description: (el("description") as HTMLInputElement).value,
    withheld: Array.from(
      el("check").querySelectorAll<HTMLInputElement>("input:not(:checked)"),
      (box) => Number(box.value),
    ),
  });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.entries(changes).some(([key, change]) =>
    key.startsWith("run_") && change.newValue === undefined)) listedRun = "";
  void render();
});
window.addEventListener("focus", () => tabs().then(render));
tabs().then(render);
void chrome.runtime.sendMessage({ type: "connect" }).catch(() => {});
