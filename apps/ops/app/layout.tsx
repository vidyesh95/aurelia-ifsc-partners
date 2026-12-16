import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/access-denied";
import { AppShell } from "@/components/shell/app-shell";
import { getViewer } from "@/lib/auth";
import { currentFy, getDataSource } from "@/lib/data";
import { fyOptions } from "@/lib/format";
import "./globals.css";

// A live internal dashboard: every request is rendered fresh, never prerendered or cached.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Aurelia Ops", template: "%s | Aurelia Ops" },
  description: "Internal dashboard for the Aurelia IFSC Partners founders.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
};

/** Sets data-theme before first paint: saved choice, else the OS preference. */
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("theme");if(t!=="light"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t}catch(e){}})()`;

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const viewer = await getViewer();

  return (
    <html lang="en-IN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {viewer ? (
          <AppShell
            viewer={{ name: viewer.name, role: viewer.role, isDevBypass: viewer.isDevBypass }}
            fyOptions={fyOptions()}
            defaultFy={currentFy()}
            dataSource={getDataSource()}
          >
            {children}
          </AppShell>
        ) : (
          <AccessDenied />
        )}
      </body>
    </html>
  );
}
