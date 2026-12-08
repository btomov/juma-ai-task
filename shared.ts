// Each stdio client owns a local server. Two slots let Code and Desktop share Chrome.
declare const __BRIDGE_PORTS__: number[];
export const bridgePorts = __BRIDGE_PORTS__;
export const stepDelaysMs = [0, 500, 1000, 2000, 3000];
export function manualStepDelay(value: unknown): number {
  return typeof value === "number" && stepDelaysMs.includes(value) ? value : 1000;
}

export interface Target {
  role: string;
  // Digests of the accessible name and identifying attributes, for matching.
  name: string;
  id: string;
  testId: string;
  scope: string;
  // Present when the recorder excluded suggestion content from group names.
  strictScope?: true;
  // Readable name for the panel and viewer; withheld inputs appear as {field}.
  label: string;
}
export interface Landmark {
  role: string;
  identity: string;
  label: string;
}
export type Region = { id: string; kind: string; items: string[] };
export type PathPart = { folded: string; digest: string; format: string };
export type Route = {
  parts: PathPart[];
  query: Record<string, string>;
  location: string;
  document: string;
  headings: string[];
  titles: string[];
};
export interface Observation {
  origin: string;
  pathDigest: string;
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
// A typed value the page may echo. Only its digest crosses into the page.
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
  words?: number;
  echo?: string;
  example?: string;
}
export type Box = [x: number, y: number, width: number, height: number];
// Coordinates use the original CSS viewport, regardless of image compression.
export type Screenshot =
  | (({ data: string } | { imageId: string }) & { width: number; height: number; target?: Box })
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
  const name = step.target.label || step.target.role;
  return (
    {
      fill: "Fill ",
      select: "Choose an option in ",
      enter: "Press Enter in ",
      click: "Click ",
    }[step.action] + name
  );
}
export function verification(step: Step, steps: Step[] = []) {
  const c = step.check;
  if (!c) return "No dependable effect observed";
  switch (c.kind) {
    case "state":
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
