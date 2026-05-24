import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "MiMo Live Translator",
  description:
    "Speak in any language, hear it back in another. Powered by 3 Xiaomi MiMo models — omni for listening, v2.5-pro for translating, v2.5-tts for speaking.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#07060d] text-[#e8e9ee] antialiased">
        <div className="aurora pointer-events-none fixed inset-0 -z-10 opacity-50" />
        {children}
      </body>
    </html>
  );
}
