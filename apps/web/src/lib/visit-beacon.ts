export interface VisibilityDocument {
  readonly visibilityState: string;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener?: (type: "visibilitychange", listener: () => void) => void;
}

export function runWhenVisible(doc: VisibilityDocument, fn: () => void): void {
  if (doc.visibilityState === "visible") {
    fn();
    return;
  }
  let fired = false;
  const onChange = () => {
    if (fired || doc.visibilityState !== "visible") return;
    fired = true;
    doc.removeEventListener?.("visibilitychange", onChange);
    fn();
  };
  doc.addEventListener("visibilitychange", onChange);
}
