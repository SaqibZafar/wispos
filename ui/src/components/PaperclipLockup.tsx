import type { SVGProps } from "react";
import { createLucideIcon } from "lucide-react";
import { WISPOS_LOCKUP, WISPOS_MARK_PATHS, WISPOS_MARK_VIEW_BOX, WISPOS_WORDMARK } from "@paperclipai/shared/wispos-mark";

interface PaperclipLockupProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  decorative?: boolean;
  title?: string;
}

/**
 * The full WispOS lockup: the sign with the name beside it. Every part fills
 * `currentColor`, so the one drawing follows the theme. The name keeps the
 * parent project's in this file, so that its changes merge without conflicts.
 *
 * Size it with a height class (`h-5 w-auto`); width follows the aspect.
 */
export function PaperclipLockup({
  decorative = false,
  title = "WispOS",
  className,
  ...rest
}: PaperclipLockupProps) {
  return (
    <svg
      {...rest}
      className={className}
      viewBox={WISPOS_LOCKUP.viewBox}
      fill="currentColor"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      {WISPOS_MARK_PATHS.map((d) => <path key={d} d={d} />)}
      <path transform={WISPOS_LOCKUP.wordmarkTransform} d={WISPOS_WORDMARK.d} />
    </svg>
  );
}

/** The sign alone. */
export function PaperclipMark({
  decorative = false,
  title = "WispOS",
  className,
  ...rest
}: PaperclipLockupProps) {
  return (
    <svg
      {...rest}
      className={className}
      viewBox={WISPOS_MARK_VIEW_BOX}
      fill="currentColor"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      {WISPOS_MARK_PATHS.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** The sign for places that take an icon from the icon set; the text beside it says the name. */
export const PaperclipMarkIcon = createLucideIcon(
  "WispOSSign",
  WISPOS_MARK_PATHS.map((d) => ["path", { d, key: d, fill: "currentColor", stroke: "none" }]),
);
