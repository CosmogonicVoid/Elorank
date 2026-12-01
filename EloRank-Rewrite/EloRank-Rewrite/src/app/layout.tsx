import type { ReactNode } from "react";
import "./globals.css";
export const metadata = {
  title: "EloRank · Football Aura Index",
  description:
    "Choose between two footballers and shape the men’s football Aura Index.",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="stylesheet" href="/arena.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
