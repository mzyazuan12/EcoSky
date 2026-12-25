"use client";
import Link from "next/link";
import type { ComponentProps, PointerEvent, ReactNode } from "react";

/** Each word rises out of its own line. */
export function Words({ children }: { children: string }) {
  return <>{children.split(" ").map((w, i) => <span key={i}><span className="w"><span style={{ "--i": i } as React.CSSProperties}>{w}</span></span>{" "}</span>)}</>;
}
/** The fill starts where the pointer came in. */
const from = (e: PointerEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`); e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
};
export const Button = (p: ComponentProps<"button">) => <button type="button" onPointerEnter={from} {...p} className={`btn ${p.className ?? ""}`} />;
export const Go = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} onPointerEnter={from} className="btn">{children}</Link>;
