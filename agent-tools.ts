import { stepDelaysMs, type Task, type Values } from "./shared";
import { sensitiveValue } from "./extension/evidence";

// The catalog contains parameter names and descriptions, never recorded values.
export interface AgentTool {
  id: string;
  description: string;
  parameters: { key: string; label: string; step: number }[];
}

export function agentTool(task: Task): AgentTool {
  const keys = new Set<string>();
  const parameters = task.steps.flatMap((step, index) => {
    if (step.action !== "fill") return [];
    const label = step.target.label || "Text for step " + (index + 1);
    const slug = label
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40);
    const base = /^[a-z]/.test(slug) && !Object.hasOwn(Object.prototype, slug)
      ? slug
      : "input_" + (index + 1);
    let key = base;
    for (let suffix = 2; keys.has(key); suffix++) key = base + "_" + suffix;
    keys.add(key);
    return [{ key, label, step: index }];
  });
  return {
    id: task.id,
    parameters,
    description:
      task.description ||
      "Run the saved browser task “" +
        task.name +
        "” and verify its " +
        task.steps.length +
        (task.steps.length === 1 ? " step." : " steps."),
  };
}

// Recorded field names are lowercase, so this option cannot collide with one.
export const delayKey = "stepDelaySeconds";
export const delaySeconds = stepDelaysMs.map((ms) => ms / 1000);

export function runArguments(tool: AgentTool, args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw Error("Tool arguments must be an object.");
  const supplied = args as Record<string, unknown>;
  if (
    Object.keys(supplied).some(
      (key) => key !== delayKey && !tool.parameters.some((p) => p.key === key),
    )
  )
    throw Error(
      "Unexpected tool parameter. Use the names in the input schema.",
    );
  const values: Values = {};
  for (const { key, step } of tool.parameters) {
    if (!Object.hasOwn(supplied, key) || typeof supplied[key] !== "string")
      throw Error("Parameter “" + key + "” requires a string.");
    const value = supplied[key];
    if (sensitiveValue(value))
      throw Error("Sensitive input values cannot be replayed.");
    values[step] = value;
  }
  const seconds = supplied[delayKey];
  if (seconds === undefined) return { values };
  if (typeof seconds !== "number" || !delaySeconds.includes(seconds))
    throw Error(delayKey + " must be one of " + delaySeconds.join(", ") + ".");
  return { values, stepDelayMs: seconds * 1000 };
}
