import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { inter, instrumentSerif, instrumentSerifItalic } from "@/lib/fonts";
import { AppShell } from "@/components/app-shell";
import { RouteProgressHost } from "@/components/route-progress-host";
import { ThemeProvider } from "@/components/theme-provider";
import { I18nProvider } from "@/components/i18n-provider";
import { getLocale, getT } from "@/lib/i18n/server";
import { FontApplier } from "@/components/font-applier";
import { readFollowupsEnabled } from "@/lib/followups-server";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return {
    title: t("career-ops — official web experience"),
    description: t("The official, local-first web experience for career-ops."),
    // Home-screen / standalone (iOS): let our theme-color flow up to the status bar
    // + Dynamic Island; safe-area insets handle the layout.
    appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "career-ops" },
    // Dark Reader (the browser extension) rewrites inline styles and adds
    // data-darkreader-inline-* attributes to the lucide icons and the logo
    // gradients before React hydrates, so every load shows two hydration
    // mismatch errors in the dev overlay (#9543). The app carries its own dark
    // theme, so it asks the extension to stay off with its documented opt-out:
    // a meta[name="darkreader-lock"] in the document head. The value only has to
    // be non-empty — the Metadata API drops an empty `other` entry, and Dark
    // Reader reads the name attribute alone.
    other: { "darkreader-lock": "1" },
  };
}

export const viewport: Viewport = {
  // viewport-fit=cover → env(safe-area-inset-*) become non-zero so the header can
  // sit flush under the notch / Dynamic Island.
  viewportFit: "cover",
  // Default (corrected to the real theme before paint by THEME_SCRIPT, then kept
  // in sync by the theme toggle). Dark flows seamlessly into the black island.
  themeColor: "#0a0a0a",
};

// Before paint: set the theme class AND tint the browser chrome (theme-color) to
// match — so Safari's status bar / URL bar unify with the header instead of a
// jarring light seam. Matches --bg (light #f7f6f3 / dark #0a0a0a).
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('career-ops:theme');var s=t==='light'||t==='dark'?t:null;var d=s==='dark'||(!s&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');var m=document.querySelector('meta[name="theme-color"]');if(!m){m=document.createElement('meta');m.setAttribute('name','theme-color');document.head.appendChild(m);}m.setAttribute('content',d?'#0a0a0a':'#f7f6f3');}catch(e){document.documentElement.classList.add('dark');}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const followupsEnabled = readFollowupsEnabled();
  const locale = await getLocale();
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${instrumentSerif.variable} ${instrumentSerifItalic.variable}`}
    >
      <body className="font-sans antialiased">
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <RouteProgressHost />
        <FontApplier />
        <I18nProvider initialLocale={locale}>
          <ThemeProvider>
            <AppShell followupsEnabled={followupsEnabled}>{children}</AppShell>
          </ThemeProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
