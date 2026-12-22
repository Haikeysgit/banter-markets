// Putting Banter on the phone's home screen. Android browsers hand us a real install prompt; on
// iPhones only the person can do it, from the Share menu, so we can only say how.
import { useEffect, useState } from "react";

type PromptEvent = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

const SEEN = "banter.install-seen";
let saved: PromptEvent | undefined;
const listeners = new Set<() => void>();

/** Call once at startup: the browser offers its prompt early, before any screen can listen. */
export function listenForInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we ask in our own card, not in a browser banner
    saved = e as PromptEvent;
    listeners.forEach((f) => f());
  });
  window.addEventListener("appinstalled", () => done());
}

const isPhone = () => /iPhone|iPod|Android.+Mobile/.test(navigator.userAgent);
const isIphone = () => /iPhone|iPod/.test(navigator.userAgent);
const isInstalled = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

function done() {
  localStorage.setItem(SEEN, "1");
  saved = undefined;
  listeners.forEach((f) => f());
}

/**
 * What to offer, or null for nothing: not on a phone, already installed, or already answered once.
 * `prompt` is a real install button; `iphone` and `menu` are the steps for each kind of browser.
 */
export function useInstall(): { kind: "prompt" | "iphone" | "menu"; install: () => Promise<void>; dismiss: () => void } | null {
  const [, again] = useState(0);
  useEffect(() => {
    const f = () => again((n) => n + 1);
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  if (!isPhone() || isInstalled() || localStorage.getItem(SEEN)) return null;
  return {
    kind: saved ? "prompt" : isIphone() ? "iphone" : "menu",
    install: async () => {
      const p = saved;
      if (!p) return;
      await p.prompt();
      await p.userChoice;
      done(); // asked and answered, either way
    },
    dismiss: done,
  };
}
