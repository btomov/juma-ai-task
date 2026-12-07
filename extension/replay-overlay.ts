import css from "./replay-overlay.css";

type Point = { x: number; y: number };
type Bounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function createReplayOverlay(stopRun: () => void) {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  function layer(className: string) {
    const node = document.createElement("div");
    node.className = className;
    node.setAttribute("aria-hidden", "true");
    node.hidden = true;
    root.append(node);
    return node;
  }

  const outline = layer("outline");
  const pulse = layer("pulse");
  const cursor = layer("cursor");
  const caption = layer("caption");
  const bar = document.createElement("div");
  bar.className = "bar";
  const progress = document.createElement("span");
  const stop = document.createElement("button");
  stop.textContent = "Stop";
  stop.onclick = (event) => {
    if (event.isTrusted) stopRun();
  };
  bar.append(progress, stop);
  root.append(bar);
  document.documentElement.append(host);

  const place = (node: HTMLElement, x: number, y: number) => {
    node.style.transform = "translate(" + x + "px," + y + "px)";
  };

  function frame(bounds: Bounds) {
    place(outline, bounds.left, bounds.top);
    outline.style.width = bounds.width + "px";
    outline.style.height = bounds.height + "px";
    outline.hidden = false;
  }

  return {
    host,
    captureMode(hidden: boolean) { host.toggleAttribute("data-capture", hidden); },
    progress(name: string) {
      progress.textContent = "Running · " + name;
      caption.hidden = outline.hidden = true;
    },
    clearHitPoint({ x, y }: Point) {
      const b = bar.getBoundingClientRect();
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)
        bar.classList.toggle("top");
    },
    aim({ x, y }: Point, bounds: Bounds) {
      frame(bounds);
      cursor.hidden = false;
      place(cursor, x, y);
    },
    click(x: number, y: number) {
      pulse.hidden = false;
      pulse.style.left = x - 13 + "px";
      pulse.style.top = y - 13 + "px";
      for (const animation of pulse.getAnimations()) animation.cancel();
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      pulse.animate(
        [
          { opacity: 1, scale: reduced ? "1" : "0.35" },
          { opacity: 0, scale: reduced ? "1" : "1.5" },
        ],
        { duration: 380, easing: "ease-out" },
      );
    },
    select(element: HTMLSelectElement, label: string) {
      const b = element.getBoundingClientRect();
      frame(b);
      caption.textContent = label
        ? "Selecting “" + label + "”"
        : "Selecting option";
      caption.hidden = false;
      const left = Math.max(
        4,
        Math.min(b.left, innerWidth - caption.offsetWidth - 4),
      );
      const top =
        b.bottom + 6 + caption.offsetHeight <= innerHeight
          ? b.bottom + 6
          : Math.max(4, b.top - caption.offsetHeight - 6);
      place(caption, left, top);
    },
    remove() {
      host.remove();
    },
  };
}
