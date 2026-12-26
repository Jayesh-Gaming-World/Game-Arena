import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import type { View } from "react-native";

const HEADERS = "#arena-topbar, #cricket-topbar, #hyperpuck-topbar";
const REST = 40; // just under the queue badge
const GAP = 12;
const CLEAR = 8; // closest the popup may sit to a header control at rest

// useLayoutEffect warns during server rendering and tests without a DOM.
const useBeforePaint = typeof document === "undefined" ? useEffect : useLayoutEffect;

// Text is measured by its glyphs: a title's box can span the whole header.
function extent(node: Element) {
  if (node.getAttribute("role") === "button") return node.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

/**
 * Where a popup hanging from the queue badge must start. It rests under the
 * badge unless that would cover the game header's title or buttons, and then
 * drops below the header. The header scrolls, resizes and is swapped between
 * screens, so follow it while the popup is open. Native builds have no DOM and
 * keep the rest offset.
 */
export function useBelowHeader(open: boolean) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(REST);
  useBeforePaint(() => {
    if (!open || typeof document === "undefined") return;
    let frame = 0;
    const follow = () => {
      const popup = ref.current as unknown as HTMLElement | null;
      const anchor = popup?.parentElement;
      if (popup && anchor) {
        const { left, right, height } = popup.getBoundingClientRect();
        const origin = anchor.getBoundingClientRect().top;
        const covers = (node: Element) => {
          const box = extent(node);
          return box.width > 0 &&
            box.right > left - CLEAR && box.left < right + CLEAR &&
            box.bottom > origin + REST - CLEAR && box.top < origin + REST + height + CLEAR;
        };
        let next = REST;
        for (const header of document.querySelectorAll(HEADERS)) {
          // Screens kept mounted but hidden have empty boxes, which cover nothing.
          if (Array.from(header.querySelectorAll('[role="button"], [dir="auto"]')).some(covers))
            next = Math.max(next, Math.ceil(header.getBoundingClientRect().bottom + GAP - origin));
        }
        setTop(next);
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return [ref, top] as const;
}
