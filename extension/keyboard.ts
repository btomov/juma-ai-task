// Types text through the Chrome debugger as a person on a US keyboard would.
// A character's code must never double as a key code: "(" is 40, which pages
// read as ArrowDown, and "." is 46, which they read as Delete.
type Send = (method: string, params: object) => Promise<unknown>;
type Key = { key: string; code: string; keyCode: number; shift?: boolean };

const SHIFT = 8;
// Shifted characters and the key that produces them.
const shifted: Record<string, string> = {
  "~": "`", "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6",
  "&": "7", "*": "8", "(": "9", ")": "0", _: "-", "+": "=", "{": "[",
  "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/",
};
const punctuation: Record<string, [code: string, keyCode: number]> = {
  "`": ["Backquote", 192],
  "-": ["Minus", 189],
  "=": ["Equal", 187],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  "\\": ["Backslash", 220],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  ",": ["Comma", 188],
  ".": ["Period", 190],
  "/": ["Slash", 191],
};
const ENTER: Key = { key: "Enter", code: "Enter", keyCode: 13 };
const BACKSPACE: Key = { key: "Backspace", code: "Backspace", keyCode: 8 };

function keyFor(char: string): Key {
  if (/^[a-z]$/i.test(char)) {
    const upper = char.toUpperCase();
    return {
      key: char,
      code: "Key" + upper,
      keyCode: upper.charCodeAt(0),
      shift: char === upper,
    };
  }
  if (char === " ") return { key: " ", code: "Space", keyCode: 32 };
  const base = shifted[char] ?? char;
  const physical: [string, number] | undefined = /^[0-9]$/.test(base)
    ? ["Digit" + base, base.charCodeAt(0)]
    : punctuation[base];
  // Characters off the US layout (é, 東) get the neutral key code 0, so
  // keyboard listeners see them without misreading them as another key.
  if (!physical) return { key: char, code: "", keyCode: 0 };
  const [code, keyCode] = physical;
  return { key: char, code, keyCode, shift: base !== char };
}

async function stroke(send: Send, key: Key, text?: string) {
  const common = {
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    modifiers: key.shift ? SHIFT : 0,
  };
  await send("Input.dispatchKeyEvent", {
    ...common,
    ...(text
      ? { type: "keyDown", text, unmodifiedText: text }
      : { type: "rawKeyDown" }),
  });
  await send("Input.dispatchKeyEvent", { ...common, type: "keyUp" });
}

export async function typeText(
  send: Send,
  text: string,
  beforeEach?: () => Promise<void>,
) {
  for (const char of text) {
    await beforeEach?.();
    // Insert a literal line break without firing a site's Enter-to-submit shortcut.
    if (char === "\n") await send("Input.insertText", { text: char });
    else await stroke(send, keyFor(char), char);
  }
}
export const pressEnter = (send: Send) => stroke(send, ENTER, "\r");
export const pressBackspace = (send: Send) => stroke(send, BACKSPACE);
// Chrome's editing command selects all on any OS keyboard layout.
export async function selectAll(send: Send) {
  const a = { key: "a", code: "KeyA" };
  await send("Input.dispatchKeyEvent", {
    ...a,
    type: "rawKeyDown",
    commands: ["selectAll"],
  });
  await send("Input.dispatchKeyEvent", { ...a, type: "keyUp" });
}
