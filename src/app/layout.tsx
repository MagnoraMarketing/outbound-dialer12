import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { siteUrl } from "@/lib/site-url";

export const metadata: Metadata = {
  title: "Magnora Outbound — B2B salg, der føles enkelt",
  description: "Dansk CRM og outbound dialer til professionelle B2B-salgsteams.",
  metadataBase: new URL(siteUrl()),
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Magnora Outbound", statusBarStyle: "default" },
  icons: { icon: "/app-icon/192.png", apple: "/app-icon/180.png" },
};

export const viewport: Viewport = { themeColor: "#3249ce" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="da">
      <body>
        {children}
        {/* Google tag (gtag.js) */}
        <Script src="https://www.googletagmanager.com/gtag/js?id=G-7MJM7Y9FVY" strategy="afterInteractive" />
        <Script id="google-gtag" strategy="afterInteractive">{`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', 'G-7MJM7Y9FVY');
        `}</Script>
      </body>
    </html>
  );
}
