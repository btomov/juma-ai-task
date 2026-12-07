export const bridgePort = 39271;
export const stepDelaysMs = [0, 500, 1000, 2000, 3000];
export function manualStepDelay(value: unknown): number {
  return typeof value === "number" && stepDelaysMs.includes(value) ? value : 1000;
}

export interface Target {
  role: string;
  // Digests keep arbitrary labels and DOM identifiers out of stored metadata.
  name: string;
  label: string;
  id: string;
  testId: string;
  scope: string;
}
export interface Landmark {
  role: string;
  identity: string;
  label: string;
}
export type Region = { id: string; kind: string; items: string[] };
export interface Observation {
  regions?: Region[];
  invalid?: string[];
  route?: Route;
  controls?: string[];
  origin: string;
  pathDigest: string;
  landmarks: Landmark[];
}
export interface State {
  property: string;
  value: string;
}
export interface Click {
  target: Target;
  before: Observation;
  initial: State | null;
}
export type Check =
  | { kind: "state"; state: State }
  | { kind: "appearance"; landmark: Landmark }
  | {
      kind: "destination";
      origin: string;
      pathDigest: string;
      landmarks: Landmark[];
    };
export interface Recording {
  id: string;
  name: string;
  start: string;
  click: Click;
  check: Check;
}
export interface Result {
  runId: string;
  recordingId?: string;
  inputs?: Record<string, string>;
  steps?: {
    action: string;
    outcome: "passed" | "satisfied" | "stopped" | "pending";
    detail: string;
  }[];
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
export function describe(check: Check) {
  switch (check.kind) {
    case "state":
      if (check.state.property === "selected option")
        return "The recorded option is selected";
      return (
        "Control changes to " + check.state.property + " = " + check.state.value
      );
    case "appearance":
      return (check.landmark.label || check.landmark.role) + " becomes visible";
    case "destination":
      return "Recorded origin, path and visible landmarks match";
  }
}

export type Action = "click" | "fill" | "select" | "enter";
export type PathPart = { folded: string; digest: string; format: string };
export type Route = {
  parts: PathPart[];
  query: Record<string, string>;
  location: string;
  document: string;
  headings: string[];
  titles: string[];
};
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
  | {
      kind: "region";
      id: string;
      label: string;
      change: "added" | "removed" | "replaced";
    }
  | { kind: "linked"; source: "headings" | "titles"; input: number }
  | Check
  | Navigation
  | { kind: "value" }
  | { kind: "available"; target: Target };
export interface InputEvidence {
  variants: Record<string, string>;
  example?: string;
}
export interface Step extends Click {
  action: Action;
  check?: Verification;
  expectedErrors?: string[];
  option?: string;
  input?: InputEvidence;
}
export interface Task extends Omit<Recording, "click" | "check"> {
  steps: Step[];
}
export type Saved = Recording | Task;
export function stepsOf(record: Saved): Step[] {
  return "steps" in record
    ? record.steps
    : [{ ...record.click, action: "click", check: record.check }];
}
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
export function verification(step: Step) {
  const c = step.check;
  if (!c) return "No dependable effect observed";
  if (c.kind === "region") return c.label + " items " + c.change;
  if (c.kind === "linked")
    return (
      "The page " +
      (c.source === "headings" ? "heading" : "title") +
      " reflects input " +
      (c.input + 1)
    );
  if (c.kind === "value") return "Field matches the run input";
  if (c.kind === "navigation")
    return (
      "Navigation matches the recorded origin, route and landmarks" +
      (c.text.length ? " and input-linked page text" : "")
    );
  if (c.kind === "available") return "The next control becomes available";
  return describe(c);
}
