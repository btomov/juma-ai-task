import { importArchive } from "./import";
import { preview } from "./preview";
import { downloadArchive, olderRuns, readRecordings } from "./archive";
import {
  playbackDelay,
  saveBlocker,
  stepDelaysMs,
  summary,
  verification,
  type Draft,
  type Result,
  type Step,
  type Task,
} from "../shared";

const el = (id: string) => document.getElementById(id)!;
el("version").textContent = "v" + chrome.runtime.getManifest().version;
const tabSelect = el("tabs") as HTMLSelectElement;
const nameInput = el("name") as HTMLInputElement;
const runSelect = el("saved-runs") as HTMLSelectElement;
const pace = el("step-delay") as HTMLSelectElement;
for (const ms of stepDelaysMs) {
  const label =
    ms === 0 ? "No pause" : ms === 1000 ? "1 second" : ms / 1000 + " seconds";
  pace.add(new Option(label, String(ms)));
}
pace.onchange = async () => {
  try {
    await chrome.storage.local.set({ stepDelayMs: Number(pace.value) });
  } catch {
    el("error").textContent = "Could not save your playback speed.";
  }
};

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

// The run chosen under Saved run. It stays shown until a newer run arrives.
let picked: { head: string; id: string } | undefined;
runSelect.onchange = () => {
  picked = { head: runSelect.options[0].value, id: runSelect.value };
  void render();
};

let renderVersion = 0;
async function render() {
  const version = ++renderVersion;
  const [{ draft, running }, { lastRun, stepDelayMs }, recordings] =
    await Promise.all([
      chrome.storage.session.get(["draft", "running"]),
      chrome.storage.local.get(["lastRun", "stepDelayMs"]),
      readRecordings(),
    ]);
  const last = lastRun as Result | undefined;
  const runs =
    last && !running ? [last, ...(await olderRuns(last.runId))] : [];
  if (version !== renderVersion) return;
  const d = draft as Draft | undefined;
  pace.value = String(playbackDelay(stepDelayMs));
  pace.disabled = !!running;
  (el("record") as HTMLButtonElement).disabled = !!running || !tabSelect.value;
  renderRecording(d);
  renderLibrary(recordings, !!d || !!running);
  renderRuns(runs, running as string | undefined);
}

function renderRecording(d: Draft | undefined) {
  const steps = d?.steps ?? [];
  el("setup").hidden = !!d;
  el("capture").hidden = !d;
  el("instruction").textContent =
    d?.issue ||
    (steps.length
      ? `${steps.length} step${steps.length === 1 ? "" : "s"} · ` +
        summary(steps.at(-1)!)
      : "Perform the task in the selected tab, then review the recorded steps.");
  el("review").hidden = !d || !!d.issue || !!d.reviewed;
  el("details").hidden = !d?.reviewed;
  const blocker = d?.reviewed ? d.issue || saveBlocker(steps) : "";
  (el("save") as HTMLButtonElement).disabled = !!blocker;
  el("save-reason").textContent = blocker;
  const checks = el("check");
  if (!d?.reviewed) checks.replaceChildren();
  else if (!checks.children.length)
    checks.append(...steps.map((s, i) => checkItem(s, i, steps)));
}

function checkItem(step: Step, index: number, steps: Step[]) {
  const item = document.createElement("li");
  const title = document.createElement("strong");
  title.textContent = summary(step);
  const note = document.createElement("div");
  note.textContent = verification(step, steps);
  if (!step.check) item.className = "unverified";
  item.append(title, note);
  if (step.input?.example !== undefined) {
    const label = document.createElement("label");
    label.className = "choice";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.value = String(index);
    label.append(box, " Keep example value “" + step.input.example + "”");
    item.append(label);
  } else if (step.action === "fill") item.append("Input value withheld");
  return item;
}

function renderLibrary(recordings: Task[], busy: boolean) {
  const library = el("library");
  library.replaceChildren();
  if (!recordings.length)
    library.textContent = "Saved recordings will appear here.";
  for (const rec of recordings) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = rec.name;
    const run = button("Run", () => openInputs(rec));
    const remove = button("Delete", () => {
      if (
        confirm("Delete “" + rec.name + "”? Agents will no longer see this tool.")
      )
        void act("delete", { id: rec.id });
    });
    run.disabled = remove.disabled = busy;
    remove.setAttribute("aria-label", "Delete " + rec.name);
    row.append(name, run, button("Export", () => exportFile(rec)), remove);
    library.append(row);
  }
}

function button(text: string, onclick: () => unknown) {
  const item = document.createElement("button");
  item.textContent = text;
  item.className = "secondary";
  item.onclick = onclick;
  return item;
}

// Asks for a value for each fill step, prefilled with any shared example.
function openInputs(rec: Task) {
  const fills = rec.steps.flatMap((s, i) => (s.action === "fill" ? [i] : []));
  if (!fills.length) return act("run", { id: rec.id });
  el("task-name").textContent = rec.name;
  el("inputs").replaceChildren(
    ...fills.map((i) => {
      const step = rec.steps[i];
      const label = document.createElement("label");
      label.textContent = step.target.label || "Text input " + (i + 1);
      const box = step.input?.multiline ? document.createElement("textarea") : document.createElement("input");
      box.name = String(i);
      box.autocomplete = "off";
      box.value = step.input?.example ?? "";
      label.append(box);
      return label;
    }),
  );
  const form = el("parameters") as HTMLFormElement;
  form.hidden = false;
  form.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea")?.focus();
  form.onsubmit = (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    closeInputs();
    void act("run", { id: rec.id, values });
  };
}

function renderRuns(runs: Result[], running?: string) {
  const keep = picked && picked.head === runs[0]?.runId;
  const shown = (keep && runs.find((r) => r.runId === picked!.id)) || runs[0];
  el("activity").hidden = !running && !shown;
  el("stop").hidden = !running;
  el("run-exports").hidden = !!running || !shown;
  runSelect.replaceChildren(
    ...runs.map((r) => new Option(runLabel(r), r.runId)),
  );
  if (shown) runSelect.value = shown.runId;
  el("outcomes").replaceChildren(
    ...(shown?.steps ?? []).map((step, index) => {
      const row = document.createElement("li");
      row.textContent = step.action + " · " + step.outcome;
      if (shown!.recording?.steps[index]?.action === "fill") {
        const value = shown!.inputs?.[index];
        const input = document.createElement("div");
        input.textContent =
          value === undefined ? "Input value withheld" : "Input · " + value;
        row.append(input);
      }
      if (step.outcome !== "pending")
        row.append(preview(step.screenshot, shown!.runId, index));
      return row;
    }),
  );
  el("status").textContent = running
    ? "Running " + running + "…"
    : shown
      ? shown.outcome.toUpperCase() + " · " + shown.reason
      : "";
}

function runLabel(run: Result) {
  const time = run.startedAt
    ? new Date(run.startedAt).toLocaleString()
    : run.runId.slice(0, 8);
  return (run.recording?.name ?? "Run") + " · " + run.outcome + " · " + time;
}

async function exportFile(task?: Task, result?: Result) {
  try {
    await downloadArchive(task, result);
  } catch (error) {
    el("error").textContent =
      error instanceof Error ? error.message : "Could not export the saved file.";
  }
}
el("export-run").onclick = async () => {
  const key = "run_" + runSelect.value;
  const run = (await chrome.storage.local.get(key))[key] as Result | undefined;
  if (run) await exportFile(undefined, run);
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
        results.push(file.name + " — " + (await importArchive(file)));
      } catch (e) {
        const reason = e instanceof Error ? e.message : "Import failed.";
        results.push(file.name + " — " + reason);
      }
    }
    status.textContent = results.join("\n");
    await render();
  } finally {
    importButton.disabled = false;
  }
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

chrome.storage.onChanged.addListener(() => void render());
window.addEventListener("focus", () => tabs().then(render));
tabs().then(render);
void chrome.runtime.sendMessage({ type: "connect" }).catch(() => {});
