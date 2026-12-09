// Application entry point: syncs the mobile viewport CSS variables and mounts the React root.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./view/App";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";

let viewportTimer = 0;
let appliedGeometry = "";

// #root is position: fixed. Current iOS Safari shrinks the layout viewport itself when the
// keyboard opens, so the fixed root already fills exactly the visible area and rides iOS's own
// keyboard animation. Reading or writing viewport geometry while that animation runs makes
// WebKit apply the new layout at its start instead (the page slid away and redrew), so this only
// runs once the viewport has been quiet for a moment, and only writes when something changed.
// It steps in solely where the layout viewport stays taller than what is visible, as on
// browsers that pan the visual viewport over the keyboard instead of resizing.
function applyViewportGeometry() {
  const viewport = window.visualViewport;
  const root = document.getElementById("root");
  const style = document.documentElement.style;
  if (!viewport || window.innerHeight - viewport.height < 2) {
    if (appliedGeometry === "native") return;
    appliedGeometry = "native";
    style.removeProperty("--app-height");
    style.setProperty("--app-top", "0px");
    if (root) root.style.transform = "";
    return;
  }
  const height = Math.round(viewport.height);
  const pageOffset = viewport.pageTop - window.scrollY;
  const bodyPan = Math.max(0, -document.body.getBoundingClientRect().top - window.scrollY);
  const top = Math.round(Math.max(0, viewport.offsetTop, pageOffset, bodyPan));
  const geometry = `${height}:${top}`;
  if (appliedGeometry === geometry) return;
  appliedGeometry = geometry;
  style.setProperty("--app-height", `${height}px`);
  style.setProperty("--app-top", `${top}px`);
  // Only shift the root while the page is panned. Leaving a transform on #root (even
  // translateY(0)) can leave iOS Safari hit-testing a stale layer, so drop it entirely at 0.
  if (root) root.style.transform = top > 0 ? `translateY(${top}px)` : "";
}

// Re-check the geometry once viewport changes (keyboard, rotation, toolbars) have settled.
function scheduleViewportGeometry() {
  window.clearTimeout(viewportTimer);
  viewportTimer = window.setTimeout(applyViewportGeometry, 400);
}

applyViewportGeometry();
window.addEventListener("resize", scheduleViewportGeometry, { passive: true });
window.addEventListener("orientationchange", scheduleViewportGeometry, { passive: true });
window.visualViewport?.addEventListener("resize", scheduleViewportGeometry, { passive: true });
window.visualViewport?.addEventListener("scroll", scheduleViewportGeometry, { passive: true });
document.addEventListener("focusout", () => {
  // After the keyboard closes, iOS Safari can leave the document scrolled even though
  // body overflow is hidden, and taps near the top (the menu button) then miss. Once the
  // keyboard has finished closing and no text field has focus, scroll back to the top.
  window.setTimeout(() => {
    if (!isTextField(document.activeElement) && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  }, 450);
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
