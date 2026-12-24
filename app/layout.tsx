import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { PwaRegistration } from "@/components/PwaRegistration";
import { ChunkLoadRecoveryListener } from "@/components/ChunkLoadRecoveryListener";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { BRAND_NAME } from "@/lib/branding";
import "./globals.css";
import "../components/NativeTurnUsage.css";
import "../components/SessionUsageSummary.css";
import "../components/message/UserMessageBubble.css";
import "../components/ComposerQueue.css";
import "./composer.css";
import "./enhancements.css";
import "./sidebar-tag-overrides.css";
import "./ask-user.css";
import "./sidebar-menu.css";
import "./sidebar-files.css";
import "./liquid-glass.css";
import "./inline-quote-chip.css";

const inter = localFont({
  src: [
    { path: "../public/fonts/InterVariable-latin.woff2", weight: "100 900", style: "normal" },
    { path: "../public/fonts/InterVariable-latin-ext.woff2", weight: "100 900", style: "normal" },
  ],
  variable: "--font-inter",
  display: "swap",
  preload: true,
});

const notoSansMono = localFont({
  src: [
    { path: "../public/fonts/NotoSansMono-Regular.ttf", weight: "400", style: "normal" },
    { path: "../public/fonts/NotoSansMono-Bold.ttf", weight: "700", style: "normal" },
  ],
  variable: "--font-noto-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: BRAND_NAME,
  description: `${BRAND_NAME} 编程代理网页界面`,
  applicationName: BRAND_NAME,
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      {
        url: "/icon.svg?v=pi-plus-disc-20261003",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        url: "/favicon.ico?v=pi-plus-disc-20261003",
        sizes: "16x16 32x32 48x48 64x64 128x128 256x256",
        type: "image/x-icon",
      },
    ],
    apple: [
      {
        url: "/icons/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: BRAND_NAME,
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1a1a" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" translate="no" className={`${inter.variable} ${notoSansMono.variable} notranslate`} suppressHydrationWarning>
      <head>
        <meta name="google" content="notranslate" />
        <link rel="stylesheet" href="/fonts/misans/MiSansVF.css" />
        <script
          dangerouslySetInnerHTML={{
            __html: THEME_INIT_SCRIPT,
          }}
        />
      </head>
      <body translate="no" className="notranslate" tabIndex={-1} suppressHydrationWarning>
        {children}
        <PwaRegistration />
        <ChunkLoadRecoveryListener />
      </body>
    </html>
  );
}
