import "./globals.css";
import StoreProvider from "@/redux/StoreProvider";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import { rootMetadata } from "@/lib/seo";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
  fallback: ["system-ui", "sans-serif"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
  display: "swap",
  fallback: ["monospace"],
});

export const metadata = rootMetadata;

export default function RootLayout({ children }) {
  return (
    <html
      lang="en-IN"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col font-sans">
        <StoreProvider>{children}</StoreProvider>
        <Toaster richColors position="bottom-right" />
      </body>
    </html>
  );
}
