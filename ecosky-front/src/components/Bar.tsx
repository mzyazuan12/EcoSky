"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export const GITHUB = "https://github.com/mzyazuan12/EcoSky";
export function Bar() {
  const here = usePathname();
  return (
    <header className="hud">
      <Link className="name" href="/">EcoSky</Link>
      <nav aria-label="Main">
        <Link href="/live" aria-current={here === "/live" ? "page" : undefined}>Live map</Link>
        <Link href="/#results">Results</Link>
        <Link href="/#sources">Sources</Link>
        <a href={GITHUB}>Code</a>
      </nav>
    </header>
  );
}
