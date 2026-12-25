import type { Metadata } from "next";
import { Live } from "@/components/Live";
export const metadata: Metadata = { title: "Live map" };
export default function Page() { return <Live />; }
