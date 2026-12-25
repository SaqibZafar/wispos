import { useId, type SVGProps } from "react";
import { WISPOS_MARK_LIGHT, WISPOS_MARK_VIEW_BOX, WISPOS_MARK_WAVE } from "@paperclipai/shared/wispos-mark";
import { cn } from "../lib/utils";
import { useBlockingPageGate } from "../hooks/usePageContentReady";

/**
 * The sign in motion: the wave runs through the light again and again, and
 * where it stands still it is the plain sign. The wave is a line cut out of the
 * light; `pathLength` gives it the length the keyframes in index.css count with.
 */
export function AnimatedPaperclipIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  const cutout = `wispos-wave-${useId().replace(/\W/g, "")}`;
  return (
    <svg
      viewBox={WISPOS_MARK_VIEW_BOX}
      className={cn("paperclip-thinking-icon", className)}
      aria-hidden="true"
      {...props}
    >
      <mask id={cutout} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" />
        <path
          className="paperclip-thinking-icon-path"
          d={WISPOS_MARK_WAVE.d}
          pathLength={85.717}
          fill="none"
          stroke="black"
          strokeWidth={WISPOS_MARK_WAVE.width}
          strokeLinecap="round"
        />
      </mask>
      <circle {...WISPOS_MARK_LIGHT} fill="currentColor" mask={`url(#${cutout})`} />
    </svg>
  );
}

/** Full-page loading state: a large, centered, gray sign in motion. */
export function PaperclipLoading({ className }: { className?: string }) {
  // While a full-page loading state is on screen the page has not loaded.
  useBlockingPageGate();
  return (
    <div
      role="status"
      className={cn("flex min-h-dvh w-full items-center justify-center", className)}
    >
      <AnimatedPaperclipIcon className="h-24 w-24 text-muted-foreground" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
