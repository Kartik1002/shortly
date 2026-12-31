"use client";
import { useState } from "react";

export function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"Copy" | "Copied" | "Copy failed">("Copy");
  async function copy() {
    setState(await navigator.clipboard.writeText(text).then(() => "Copied" as const, () => "Copy failed" as const));
    setTimeout(() => setState("Copy"), 2_000);
  }
  return <button type="button" onClick={() => void copy()} aria-live="polite">{state}</button>;
}
