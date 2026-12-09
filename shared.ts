// Each stdio client owns a local server. Two slots let Code and Desktop share Chrome.
declare const __BRIDGE_PORTS__: number[];
export const bridgePorts = __BRIDGE_PORTS__;
export const stepDelaysMs = [0, 500, 1000, 2000, 3000];
export function playbackDelay(value: unknown): number {
  return typeof value === "number" && stepDelaysMs.includes(value) ? value : 1000;
}

export interface Target {
  role: string;
  tag?: string; // Native tag of a custom click surface.
  // Digests of the accessible name and identifying attributes, for matching.
  name: string;
  id: string;
  testId: string;
  scope: string;
  // Readable name for the panel and viewer; withheld inputs appear as {field}.
  label: string;
}
export const customRole = "clickable item";
export const hasTargetIdentity = (t: Target) =>
  Boolean(t.name || t.id || t.testId || (t.role === customRole && t.tag && t.scope));

export interface Landmark {
  role: string;
  identity: string;
  label: string;
}
export type Region = { id: string; kind: string; items: string[] };
export type PathPart = { folded: string; digest: string; format: string };
export type Route = {
  parts: PathPart[];
  hashParts?: PathPart[];
  query: Record<string, string>;
  location: string;
  document: string;
  headings: string[];
  titles: string[];
};
export interface Observation {
  origin: string;
  pathDigest: string;
  hashPathDigest?: string;
  landmarks: Landmark[];
  regions?: Region[];
  invalid?: string[];
  // Readable sentences for alerts and invalid fields, keyed like errors().
  errorText?: Record<string, string>;
  route?: Route;
  controls?: string[];
}
export interface State {
  property: string;
  value: string;
}
// Hashed evidence for matching input echoes in action checks.
export type KnownInput = {
  digest: string;
  words: number;
  label: string;
  hidden: boolean;
};

export type Action = "click" | "fill" | "select" | "enter";
export type Segment =
  | { literal: string }
  | { format: string }
  | { input: number; separator: string };
export type Navigation = {
  kind: "navigation";
  origin: string;
  segments: Segment[];
  hashSegments?: Segment[];
  query: { key: string; input: number }[];
  roles: string[];
  text: { input: number; source: "headings" | "titles" }[];
};
export type Verification =
  | { kind: "state"; state: State }
  | { kind: "appearance"; landmark: Landmark }
  | {
      kind: "region";
      id: string;
      label: string;
      change: "added" | "removed" | "replaced";
    }
  | { kind: "linked"; source: "headings" | "titles"; input: number }
  | Navigation
  | { kind: "value" }
  | { kind: "available"; target: Target };
export interface InputEvidence {
  variants: Record<string, string>;
  multiline?: boolean;
  words?: number;
  echo?: string;
  example?: string;
}
export type Box = [x: number, y: number, width: number, height: number];
// Coordinates use the original CSS viewport, regardless of image compression.
export type Screenshot =
  | (({ data: string } | { imageId: string }) & {
      width: number;
      height: number;
      target?: Box;
    })
  | { reason: string };

export interface Step {
  screenshot?: Screenshot;
  action: Action;
  target: Target;
  before: Observation;
  initial: State | null;
  check?: Verification;
  expectedErrors?: string[];
  option?: string;
  input?: InputEvidence;
}
export interface Task {
  description?: string;
  id: string;
  name: string;
  start: string;
  steps: Step[];
}
// Messages between the panel, worker and content script; fields depend on
// `type`.
export type Message = { type: string; [field: string]: any };
// Run inputs keyed by the index of their fill step.
export type Values = Record<string, string>;
export interface StepOutcome {
  screenshot?: Screenshot;
  action: string;
  outcome: "passed" | "satisfied" | "stopped" | "pending";
  detail: string;
}
export interface Result {
  startedAt?: string;
  recording?: Task;
  finalOrigin?: string;
  runId: string;
  recordingId?: string;
  inputs?: Values;
  steps?: StepOutcome[];
  outcome: "passed" | "stopped";
  verifiedSteps: number;
  reason: string;
}
export interface Draft {
  tabId: number;
  start: string;
  steps: Step[];
  share: boolean;
  reviewed?: boolean;
  issue?: string;
}

export const isTask = (value: unknown): value is Task =>
  !!value && Array.isArray((value as Task).steps);
export const targetName = (t: Target) =>
  t.label ? "“" + t.label + "”" : "the " + t.role;
export const inputName = (step: Step | undefined, index: number) =>
  "{" + (step?.target.label || "input " + (index + 1)) + "}";

export function summary(step: Step) {
  const label = step.target.label || step.target.role;
  const name = step.target.role === customRole && label === customRole ? "item" : label;
  return (
    {
      fill: "Fill ",
      select: "Choose an option in ",
      enter: "Press Enter in ",
      click: "Click ",
    }[step.action] + name
  );
}
export function saveBlocker(steps: Step[]): string {
  if (!steps.length) return "Record an action before saving.";
  const missing = steps.flatMap((step, index) => step.check ? [] : [index + 1]);
  if (!missing.length) return "";
  const which = missing.length === 1 ? "step " + missing[0] : "steps " + missing.join(", ");
  return "Save is disabled because " + which + " could not be verified.";
}

export function verification(step: Step, steps: Step[] = []) {
  const c = step.check;
  if (!c) return "The recorder couldn’t identify a page change it could check on replay.";
  switch (c.kind) {
    case "state":
      if (c.state.property === "visible item text") return "The item shows the recorded content";
      if (c.state.property === "disclosure open" || c.state.property === "popover open")
        return "The " + (c.state.property === "popover open" ? "popover" : "disclosure") +
          (c.state.value === "true" ? " opens" : " closes");
      if (c.state.property === "controlled panel visible")
        return c.state.value === "true" ? "The linked panel becomes visible" : "The linked panel is hidden";
      return c.state.property === "selected option"
        ? "The recorded option is selected"
        : "Control changes to " + c.state.property + " = " + c.state.value;
    case "appearance":
      return (c.landmark.label || c.landmark.role) + " becomes visible";
    case "region":
      return c.label + " items " + c.change;
    case "linked":
      return (
        "The page " +
        (c.source === "headings" ? "heading" : "title") +
        " contains " +
        inputName(steps[c.input], c.input)
      );
    case "value":
      return "Field matches the run input";
    case "navigation":
      return (
        "Navigates to the recorded route" +
        (c.text.length || c.query.length ? " for the run input" : "")
      );
    case "available":
      return targetName(c.target) + " becomes available";
  }
}
