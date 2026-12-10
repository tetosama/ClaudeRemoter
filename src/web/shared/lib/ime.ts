// Tell an Enter that confirms an input-method composition (Chinese pinyin, Japanese kana…) apart
// from an Enter meant to submit.
import { useRef, type CompositionEvent, type KeyboardEvent } from "react";

// Track composition on a field and report whether a key press belongs to it. Safari fires
// compositionend before the confirming Enter's keydown, so isComposing is already false by then;
// keyCode 229 and a flag cleared only after the current event catch that case.
export function useImeGuard<T extends HTMLElement>() {
  const composing = useRef(false);
  return {
    handlers: {
      onCompositionStart: (_event: CompositionEvent<T>) => { composing.current = true; },
      onCompositionEnd: (_event: CompositionEvent<T>) => { window.setTimeout(() => { composing.current = false; }, 0); },
    },
    isComposing: (event: KeyboardEvent<T>) => composing.current || event.nativeEvent.isComposing || event.keyCode === 229,
  };
}
