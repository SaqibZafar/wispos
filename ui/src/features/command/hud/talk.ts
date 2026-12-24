import { useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  hasBlockingShortcutDialog,
  hasOpenShortcutPopoverOrMenu,
  isInteractiveEnterTarget,
  isKeyboardShortcutTextInputTarget,
} from "@/lib/keyboardShortcuts";
import { getCommandPreferences } from "../preferences";
import { setInterfaceMode } from "./interface-switch";
import { closeExchange } from "./use-spoken";
import { getVoice } from "./voice-store";

/** Shorter presses are a click, or on ordinary pages the space bar's usual scroll. */
const HOLD_MS = 220;

const insideCodeEditor = (target: EventTarget | null) => target instanceof Element && target.closest(".cm-editor") !== null;

/** Ctrl/Cmd+Shift+K in both interfaces. Code editors keep it: there it deletes a line. */
export function useInterfaceShortcut() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "k" || insideCodeEditor(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) setInterfaceMode(getCommandPreferences().interfaceMode === "command" ? "classic" : "command");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
}

function scrollPageDown() {
  const canScroll = (element: Element) =>
    element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY);
  let element: Element | null = document.activeElement;
  while (element && !canScroll(element)) element = element.parentElement;
  element ??= document.getElementById("main-content");
  element?.scrollBy({ top: element.clientHeight * 0.875, behavior: "smooth" });
}

/**
 * Hold Space (when not typing) or Ctrl+Space to talk. On the command screen
 * Space talks at once and Esc is Stop; elsewhere a tap still scrolls the page,
 * and Esc only silences. Once nothing is said or worked on, Esc closes the
 * answer. An open menu or dialog has Esc first.
 */
export function useTalkKeys(onCommandScreen: boolean) {
  useEffect(() => {
    let held: "space" | "chord" | null = null;
    let waiting = 0;
    let focusedByPointer = false;

    const release = (tap: boolean) => {
      if (!held) return;
      held = null;
      if (waiting) {
        window.clearTimeout(waiting);
        waiting = 0;
        if (tap) scrollPageDown();
      } else {
        getVoice()?.stopListening();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") focusedByPointer = false;
      const voice = getVoice();
      if (!voice) return;
      if (event.key === "Escape") {
        // The full menu and any other dialog, modal or not, close first.
        if (event.defaultPrevented || document.querySelector("[role='dialog']") || hasBlockingShortcutDialog() || hasOpenShortcutPopoverOrMenu()) return;
        const working = voice.phase !== "idle" || (onCommandScreen && voice.working);
        if (working) {
          event.preventDefault();
          if (onCommandScreen) voice.interrupt();
          else voice.silence();
        } else if (closeExchange()) {
          event.preventDefault();
        }
        return;
      }
      if (event.code !== "Space") return;
      if (held) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.metaKey || event.shiftKey) return;
      if (voice.availability !== "ready" || hasBlockingShortcutDialog() || insideCodeEditor(event.target)) return;
      if (!event.ctrlKey) {
        if (isKeyboardShortcutTextInputTarget(event.target) || hasOpenShortcutPopoverOrMenu()) return;
        // A button focused with the keyboard keeps its own Space.
        if (isInteractiveEnterTarget(event.target) && !(onCommandScreen && focusedByPointer)) return;
      }
      event.preventDefault();
      held = event.ctrlKey ? "chord" : "space";
      if (held === "chord" || onCommandScreen) voice.startListening();
      else waiting = window.setTimeout(() => { waiting = 0; getVoice()?.startListening(); }, HOLD_MS);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!held || !(event.code === "Space" || (held === "chord" && event.key === "Control"))) return;
      // Otherwise a button that kept focus after a click would be pressed again.
      event.preventDefault();
      release(true);
    };
    const onPointerDown = () => { focusedByPointer = true; };
    const onLeave = () => release(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onLeave);
    return () => {
      release(false);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onLeave);
    };
  }, [onCommandScreen]);
}

/**
 * Hold to talk, or click to start and click again to send. With `clickThrough`
 * a short press is left to the element itself (the dock's link home).
 */
export function useTalkPress({ clickThrough = false } = {}) {
  const press = useRef<{ timer: number; stopping: boolean; talking: boolean } | null>(null);
  const swallowClick = useRef(false);

  return useMemo(() => {
    const start = () => getVoice()?.startListening();
    const stop = () => getVoice()?.stopListening();
    const isListening = () => getVoice()?.phase === "listening";

    const down = () => {
      if (press.current) return;
      const current = { timer: 0, stopping: false, talking: false };
      press.current = current;
      swallowClick.current = false;
      if (clickThrough) {
        current.timer = window.setTimeout(() => {
          current.timer = 0;
          current.talking = true;
          swallowClick.current = true;
          start();
        }, HOLD_MS);
        return;
      }
      current.stopping = isListening();
      if (!current.stopping) start();
      current.timer = window.setTimeout(() => {
        current.timer = 0;
        current.talking = !current.stopping;
      }, HOLD_MS);
    };
    const up = () => {
      const current = press.current;
      if (!current) return;
      press.current = null;
      window.clearTimeout(current.timer);
      if (current.talking || current.stopping) stop();
    };

    return {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || getVoice()?.availability !== "ready") return;
        event.currentTarget.setPointerCapture(event.pointerId);
        down();
      },
      onPointerUp: up,
      onPointerCancel: up,
      onContextMenu: (event: ReactMouseEvent) => { if (press.current) event.preventDefault(); },
      onKeyDown: (event: ReactKeyboardEvent) => {
        if (clickThrough || event.code !== "Space" || getVoice()?.availability !== "ready") return;
        event.preventDefault();
        if (!event.repeat) down();
      },
      onKeyUp: (event: ReactKeyboardEvent) => {
        if (clickThrough || event.code !== "Space") return;
        event.preventDefault();
        up();
      },
      /** True when this click already did its work as a press. */
      ownsClick: (event: ReactMouseEvent) => {
        if (clickThrough) return swallowClick.current && event.detail > 0;
        if (event.detail > 0) return true;
        // Enter, or a click from assistive technology.
        if (isListening()) stop();
        else start();
        return true;
      },
    };
  }, [clickThrough]);
}
