import { cn } from "@/lib/cn";

// Config → Appearance → Page width (globals.css, `html[data-width]`) widens the
// standard `max-w-*` classes, so `reading` and `default` stay on them: small is
// the page's own cap, medium is 72rem, full removes the cap. `wide` stops at
// 1800px: 4K and 8K screens zoom the whole page (globals.css), so a wider cap
// only spread tables thin on QHD and ultrawide monitors.
export const pageFrameWidthClass = {
  reading: "max-w-5xl",
  default: "max-w-6xl",
  wide: "max-w-[1800px]",
} as const;

export type PageFrameWidth = keyof typeof pageFrameWidthClass;

// pb-24 at every size so the last content can scroll clear of the floating Ask button.
const framePad = "mx-auto px-4 pt-6 pb-24 sm:px-6 sm:pt-8";

/** `wide` is for tables and lists, `reading` for long prose. Everything else stays on the default cap. */
export function PageFrame({
  children,
  className,
  width = "default",
}: {
  children: React.ReactNode;
  className?: string;
  width?: PageFrameWidth;
}) {
  return (
    <div data-page-frame={width} className={cn(framePad, pageFrameWidthClass[width], className)}>
      {children}
    </div>
  );
}
