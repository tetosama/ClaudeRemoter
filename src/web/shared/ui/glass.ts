// Liquid-glass material (refraction, bevel, tint) for the app's floating surfaces, tuned per surface.
// Ported from simple-webui's glass.ts; the host element keeps its own layout, focus styles and behaviour.
import { useCallback } from "react";
import { attach, probeCapabilities, type LiquidGlassOptions } from "@surdeddd/liquidglass";

export type GlassSurface = "composer" | "picker" | "toolbar" | "sidebar" | "selection" | "auth" | "card" | "button" | "panel";

// Build the material for one surface in the current theme and accessibility settings.
function glassOptions(surface: GlassSurface): LiquidGlassOptions {
  const light = document.documentElement.dataset.theme === "light";
  const transparency = matchMedia("(prefers-reduced-transparency: reduce)").matches;
  const contrast = matchMedia("(forced-colors: active)").matches;
  // The SVG-content backend clones the opaque page background over real content.
  // Keep native live backdrop blur where SVG backdrop refraction is unavailable.
  const backend = probeCapabilities().backdropFilterUrl ? "css-svg" : "css-fallback";
  const picker = surface === "picker";
  const sidebar = surface === "sidebar" || surface === "panel";
  const composer = surface === "composer";
  const selection = surface === "selection";
  const button = surface === "button";
  const clear = composer || selection || button || picker || surface === "card";
  const tintOpacity = {
    picker: light ? 0.14 : 0.24,
    sidebar: light ? 0.42 : 0.46,
    panel: light ? 0.42 : 0.46,
    toolbar: light ? 0.72 : 0.76,
    composer: light ? 0.06 : 0.1,
    selection: light ? 0.26 : 0.22,
    auth: light ? 0.12 : 0.18,
    card: light ? 0.08 : 0.12,
    button: light ? 0.16 : 0.22,
  }[surface];
  return {
    preset: clear ? "clear" : "frosted",
    backend,
    adaptive: false,
    tint: light ? "#fcfdff" : "#191a20",
    tintOpacity,
    blur: picker ? 10 : selection ? 6 : clear ? 4 : surface === "auth" ? 10 : sidebar ? 20 : 16,
    saturation: 1.25,
    brightness: 1,
    refraction: button ? 0.7 : selection ? 0.6 : sidebar ? 0.36 : 0.5,
    bevelWidth: button ? 7 : selection ? 12 : 20,
    dispersion: 0,
    // The library's specular bezel follows the pointer even with motionLight off.
    specular: 0,
    shadow: picker || surface === "auth" ? 0.21 : button ? 0.14 : composer || selection ? 0.112 : 0,
    frost: clear ? 0 : 0.025,
    physics: false,
    motionLight: false,
    // CSS supplies an opaque surface for accessibility preferences.
    effects: !transparency && !contrast,
    quality: { mapSide: 128, caPasses: 1, maxDpr: 1.5 },
  };
}

// Attach the glass material to an element, following theme and accessibility changes until it unmounts.
export function mountGlass(node: HTMLElement, surface: GlassSurface): () => void {
  const root = document.documentElement;
  const transparency = matchMedia("(prefers-reduced-transparency: reduce)");
  const contrast = matchMedia("(forced-colors: active)");
  const material = attach(node, glassOptions(surface));
  const refresh = () => material.set(glassOptions(surface));
  const theme = new MutationObserver(refresh);
  theme.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  transparency.addEventListener("change", refresh);
  contrast.addEventListener("change", refresh);
  return () => {
    theme.disconnect();
    transparency.removeEventListener("change", refresh);
    contrast.removeEventListener("change", refresh);
    material.destroy();
  };
}

// Callback ref that gives its element the glass material for `surface`.
export function useGlass<T extends HTMLElement>(surface: GlassSurface) {
  return useCallback((node: T | null) => node ? mountGlass(node, surface) : undefined, [surface]);
}
