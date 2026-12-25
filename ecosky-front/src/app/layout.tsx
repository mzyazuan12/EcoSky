import "@fontsource-variable/archivo/standard.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Bar } from "@/components/Bar";
import { Globe } from "@/components/Globe";

export const metadata: Metadata = {
  title: { default: "EcoSky", template: "%s | EcoSky" },
  description: "Live air traffic on a 3D globe, with a learned agent that looks for routes that burn less fuel.",
};
export const viewport: Viewport = { themeColor: "#000000", viewportFit: "cover" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        <a className="skip" href="#main">Skip to the page</a>
        <Globe><Bar />{children}</Globe>
      </body>
    </html>
  );
}
