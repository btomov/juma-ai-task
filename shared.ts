export const bridgePort = 39271;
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
export interface Observation {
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
  outcome: "passed" | "stopped";
  verifiedSteps: number;
  reason: string;
}
export interface Draft {
  tabId: number;
  start: string;
  click?: Click;
  check?: Check;
  reviewed?: boolean;
  issue?: string;
}
export function describe(check: Check) {
  switch (check.kind) {
    case "state":
      return (
        "Control changes to " + check.state.property + " = " + check.state.value
      );
    case "appearance":
      return (check.landmark.label || check.landmark.role) + " becomes visible";
    case "destination":
      return "Recorded origin, path and visible landmarks match";
  }
}
