import Link from "next/link";
import { PageFrame } from "@/components/page-frame";

// Next's built-in 404 sets height: 100vh inline, which the 4K/8K page zoom
// (globals.css) multiplies into a page that scrolls past the screen. This one
// sits inside the app shell like any other page.
export default function NotFound() {
  return (
    <PageFrame width="reading">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-faint">404</p>
      <h1 className="mt-2 font-display text-2xl tracking-tight text-landing">Page not found</h1>
      <p className="mt-2 text-sm text-muted">This address does not match a page in career-ops.</p>
      <Link
        href="/"
        className="mt-6 inline-flex items-center rounded-full bg-brand px-5 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200"
      >
        Back to Today
      </Link>
    </PageFrame>
  );
}
