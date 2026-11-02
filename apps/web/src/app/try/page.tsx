import type { Metadata } from "next";
import { PARTS, UNIT_WORD } from "@/lib/try/guides";
import { TryApp } from "./try-app";

export const metadata: Metadata = { title: "Try Alembic — a sample chapter on your topic" };
export const dynamic = "force-dynamic";

export default function TryPage() {
  // The parts, their labels and order come from the course type's definition (via lib/try/guides).
  return <TryApp unit={UNIT_WORD} parts={PARTS.map((p) => ({ id: p.id, title: p.title, purpose: p.purpose }))} />;
}
