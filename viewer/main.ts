import {
  summary,
  verification,
  type Result,
  type Screenshot,
  type Task,
} from "../shared";
import passed from "./samples/wikipedia-passed.run.json";
import stopped from "./samples/wikipedia-stopped.run.json";
import recording from "./samples/bookshop.recording.json";

const sampleFiles = [passed, stopped, recording];
const labels: Record<string, string> = {
  passed: "Passed",
  satisfied: "Already satisfied",
  stopped: "Stopped",
  pending: "Not run",
  recorded: "Recorded",
};
const el = (id: string) => document.getElementById(id)!;
const select = el("samples") as HTMLSelectElement;
const file = el("file") as HTMLInputElement;
const node = (tag: string, text: string) => {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
};

type Archive = {
  format: string;
  version: number;
  kind: string;
  recording?: Task;
  run?: Result;
};
function read(data: Archive) {
  if (
    data?.format !== "show-me-once" ||
    data.version !== 1 ||
    !["run", "recording"].includes(data.kind)
  )
    throw Error("Choose a Show Me Once version 1 export.");
  const task = data.recording;
  const run = data.kind === "run" ? data.run : undefined;
  if (
    data.kind === "run" &&
    (!run || !["passed", "stopped"].includes(run.outcome))
  )
    throw Error("The run outcome is missing or invalid.");
  if ((task && !Array.isArray(task.steps)) || (run && !Array.isArray(run.steps)))
    throw Error("The timeline must contain a list of steps.");
  const count = run ? run.steps?.length : task?.steps?.length;
  if (!count || (task && task.steps.length !== count))
    throw Error("The timeline has incomplete steps.");
  const steps = Array.from({ length: count }, (_, i) => {
    const step = task?.steps[i],
      outcome = run?.steps?.[i];
    if (run && !outcome?.outcome)
      throw Error("A run step is missing its outcome.");
    const state = outcome?.outcome ?? "recorded";
    if (!Object.hasOwn(labels, state)) throw Error("Unknown step outcome.");
    const title = outcome?.action ?? (step && summary(step));
    if (typeof title !== "string") throw Error("A step is missing its action.");
    const value = run ? run.inputs?.[i] : step?.input?.example;
    const shot = run ? outcome?.screenshot : step?.screenshot;
    if (shot != null && typeof shot !== "object")
      throw Error("Invalid screenshot metadata.");
    return {
      title,
      state,
      check: step && verification(step, task?.steps),
      input: step?.action === "fill" ? (value ?? "Value withheld") : undefined,
      detail: outcome?.detail,
      shot,
    };
  });
  const first = steps.findIndex((s) => s.state === "stopped");
  return {
    name: task?.name || "Browser run",
    kind: run ? "Run" : "Recording",
    host: task && new URL(task.start).host,
    run,
    steps,
    selected: Math.max(0, first),
  };
}

function showImage(shot: Screenshot | undefined, state: string) {
  el("frame").hidden = true;
  el("missing").hidden = false;
  el("target").hidden = true;
  const img = el("image") as HTMLImageElement;
  img.removeAttribute("src");
  el("missing").textContent =
    state === "pending"
      ? "This step did not run."
      : shot && "reason" in shot
        ? shot.reason
        : state === "recorded"
          ? "Replay this recording to capture a screenshot."
          : "No screenshot is available.";
  if (
    !shot ||
    !("data" in shot) ||
    !/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(shot.data) ||
    !(
      Number.isFinite(shot.width) &&
      Number.isFinite(shot.height) &&
      shot.width > 0 &&
      shot.height > 0
    )
  )
    return;
  img.onerror = () => {
    el("frame").hidden = true;
    el("missing").hidden = false;
  };
  img.src = shot.data;
  el("frame").hidden = false;
  el("missing").hidden = true;
  if (
    Array.isArray(shot.target) &&
    shot.target.length === 4 &&
    shot.target.every(Number.isFinite)
  ) {
    const [x, y, w, h] = shot.target;
    Object.assign(el("target").style, {
      left: (x / shot.width) * 100 + "%",
      top: (y / shot.height) * 100 + "%",
      width: (w / shot.width) * 100 + "%",
      height: (h / shot.height) * 100 + "%",
    });
    el("target").hidden = false;
  }
}

function open(data: unknown) {
  const view = read(data as Archive);
  el("error").hidden = true;
  el("kind").textContent =
    view.kind + (view.run ? " · " + labels[view.run.outcome] : "");
  el("name").textContent = view.name;
  el("meta").textContent = [
    view.host,
    view.steps.length + (view.steps.length === 1 ? " step" : " steps"),
    view.run && view.run.verifiedSteps + " verified",
  ]
    .filter(Boolean)
    .join(" · ");
  const list = el("steps");
  function inspect(i: number) {
    const s = view.steps[i];
    list.querySelector("[aria-current]")?.removeAttribute("aria-current");
    list.children[i].firstElementChild?.setAttribute("aria-current", "step");
    el("position").textContent = "Step " + (i + 1) + " of " + view.steps.length;
    el("action").textContent = s.title;
    el("state").dataset.state = s.state;
    el("state").textContent = labels[s.state];
    const reason =
      s.state === "stopped" ? s.detail || view.run?.reason : undefined;
    el("stop-reason").hidden = !reason;
    el("stop-reason").textContent = reason ?? "";
    showImage(s.shot, s.state);
    el("details").replaceChildren();
    for (const [label, value] of [
      ["Input", s.input],
      ["Check", s.check],
    ]) {
      if (value !== undefined)
        el("details").append(
          node("dt", label!),
          node("dd", value || "(empty string)"),
        );
    }
  }
  list.replaceChildren(
    ...view.steps.map((s, i) => {
      const item = document.createElement("li"),
        button = document.createElement("button");
      item.dataset.state = s.state;
      const number = node("span", String(i + 1).padStart(2, "0"));
      number.className = "num";
      button.append(
        number,
        node("span", s.title),
        node("small", labels[s.state]),
      );
      button.onclick = () => inspect(i);
      item.append(button);
      return item;
    }),
  );
  inspect(view.selected);
}
let loadId = 0;
async function importFile(chosen?: File) {
  if (!chosen) return;
  const id = ++loadId;
  try {
    const data = JSON.parse(await chosen.text());
    if (id !== loadId) return;
    open(data);
    select.value = "";
  } catch (e) {
    if (id !== loadId) return;
    el("error").textContent =
      e instanceof SyntaxError
        ? "This file is not valid JSON."
        : e instanceof Error
          ? e.message
          : "Could not read the export.";
    el("error").hidden = false;
  }
}
el("open").onclick = () => file.click();
file.onchange = () => {
  void importFile(file.files?.[0]);
  file.value = "";
};
document.ondragover = (e) => {
  e.preventDefault();
  document.body.classList.add("dragging");
};
document.ondragleave = (e) => {
  if (!e.relatedTarget) document.body.classList.remove("dragging");
};
document.ondrop = (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  void importFile(e.dataTransfer?.files[0]);
};
[
  "Wikipedia · Passed run",
  "Wikipedia · Stopped run",
  "Bookshop · Recording",
].forEach((label, i) => select.add(new Option(label, String(i))));
select.onchange = () => {
  if (select.value !== "") {
    ++loadId;
    open(sampleFiles[Number(select.value)]);
  }
};
select.value = "0";
open(passed);
