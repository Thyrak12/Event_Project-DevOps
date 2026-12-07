import "./globals.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Workspace } from "@/components/shell";

export const metadata: Metadata = { title: { default: "EventOps", template: "%s · EventOps" } };
export const viewport: Viewport = { themeColor: "#f6f8fc" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Workspace>{children}</Workspace></body></html>;
}
