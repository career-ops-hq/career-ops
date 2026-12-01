import { cn } from "@/lib/cn";

// Config → Appearance → Page width (globals.css, `html[data-width]`) widens the
// standard `max-w-*` classes, so `reading` and `default` stay on them: small is
// the page's own cap, medium is 72rem, full removes the cap. `wide` grows again
// at 2560px so 4K / ultrawide content isn't stranded in a sliver.
export const pageFrameWidthClass = {
  reading: "max-w-5xl",
  default: "max-w-6xl",
  wide: "max-w-[1800px] min-[2560px]:max-w-[2400px]",
} as const;

export type PageFrameWidth = keyof typeof pageFrameWidthClass;

const framePad = "mx-auto px-4 py-6 sm:px-6 sm:py-8 max-sm:pb-24";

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
