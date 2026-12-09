// Application entry point: syncs the mobile viewport CSS variables and mounts the React root.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./view/App";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";

let viewportFrame = 0;
let viewportSettleTimers: number[] = [];

// Apply the current visual viewport height and offset as CSS variables for mobile layouts.
function syncViewportGeometry() {
  cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(() => {
    const viewport = window.visualViewport;
    const height = viewport?.height || window.innerHeight;
    const pageOffset = viewport ? viewport.pageTop - window.scrollY : 0;
    const bodyPan = Math.max(0, -document.body.getBoundingClientRect().top - window.scrollY);
    const top = Math.max(0, viewport?.offsetTop || 0, pageOffset, bodyPan);
    document.documentElement.style.setProperty("--app-height", `${Math.round(height)}px`);
    document.documentElement.style.setProperty("--app-top", `${Math.round(top)}px`);
    // Only shift the root while iOS pans the page for the keyboard. Leaving a transform on
    // #root (even translateY(0)) after the keyboard closes can leave iOS Safari hit-testing
    // a stale layer: taps on the top bar do nothing until a long press forces a redraw.
    // Dropping the transform entirely makes WebKit rebuild the layer and its touch regions.
    const root = document.getElementById("root");
    if (root) root.style.transform = top > 0 ? `translateY(${Math.round(top)}px)` : "";
  });
}

// Re-sync the viewport variables several times while the keyboard and orientation settle.
function settleViewportGeometry() {
  for (const timer of viewportSettleTimers) window.clearTimeout(timer);
  viewportSettleTimers = [];
  syncViewportGeometry();
  for (const delay of [50, 150, 350, 600]) {
    viewportSettleTimers.push(window.setTimeout(syncViewportGeometry, delay));
  }
}

syncViewportGeometry();
window.addEventListener("resize", syncViewportGeometry, { passive: true });
window.addEventListener("orientationchange", settleViewportGeometry, { passive: true });
window.visualViewport?.addEventListener("resize", syncViewportGeometry, { passive: true });
window.visualViewport?.addEventListener("scroll", syncViewportGeometry, { passive: true });
document.addEventListener("focusin", settleViewportGeometry, { passive: true });
document.addEventListener("focusout", () => {
  // After the keyboard closes, iOS Safari can leave the document scrolled even though
  // body overflow is hidden. Taps then hit-test against a shifted page and controls
  // near the top (the menu button) miss. Scroll back once no text field has focus.
  window.setTimeout(() => {
    if (!isTextField(document.activeElement) && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
    settleViewportGeometry();
  }, 0);
}, { passive: true });

// Whether an element brings up the on-screen keyboard.
function isTextField(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLInputElement) return !["button", "checkbox", "radio", "submit", "file", "range"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
