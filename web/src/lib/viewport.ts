// The part of the screen people can actually see. On iPhones the keyboard covers the page instead of
// shrinking it, so a chat sized to the page ends up half hidden. This keeps two CSS variables on the
// visible part, and marks the page while a keyboard is open.
import { useEffect } from "react";

export function useVisibleArea() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return; // the stylesheet falls back to the full height
    const root = document.documentElement;
    const fit = () => {
      if (vv.scale > 1.01) return; // someone is zooming in on purpose: leave the layout alone
      root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
      root.style.setProperty("--vv-top", `${Math.max(0, Math.round(vv.offsetTop))}px`);
      root.toggleAttribute("data-keyboard", window.innerHeight - vv.height > 120);
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
      root.style.removeProperty("--vv-height");
      root.style.removeProperty("--vv-top");
      root.removeAttribute("data-keyboard");
    };
  }, []);
}
