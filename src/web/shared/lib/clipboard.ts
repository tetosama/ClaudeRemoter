// Copies text to the clipboard, also on plain-HTTP LAN addresses where the Clipboard API is missing.

// Copy `text` and report whether it worked. Browsers only expose navigator.clipboard on secure
// origins (HTTPS or localhost); a phone opening the Mac by its LAN address gets none, so fall back
// to selecting a hidden field and running the legacy copy command, which still works there.
// Call it straight from a click handler: the fallback needs the tap's user activation.
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied or document not focused: try the legacy path below.
    }
  }
  return legacyCopy(text);
}

// Select the text in an off-screen read-only field and copy the selection.
function legacyCopy(text: string): boolean {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  // Read-only keeps iOS from raising the keyboard; 16px keeps it from zooming in on focus.
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  Object.assign(field.style, {
    position: "fixed", top: "0", left: "0", width: "1px", height: "1px", padding: "0", border: "0",
    opacity: "0", fontSize: "16px", pointerEvents: "none",
  });
  document.body.appendChild(field);
  let copied = false;
  try {
    field.focus({ preventScroll: true });
    field.select();
    // iOS Safari ignores select() on read-only fields; an explicit range selects it there.
    field.setSelectionRange(0, text.length);
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
  return copied;
}
