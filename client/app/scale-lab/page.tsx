import type { Metadata } from "next";
import { ScaleLab } from "@/components/scale-lab";

export const metadata: Metadata = {
  title: "Scale Lab",
  description: "An educational simulator for shards, hot links, caching and failing servers.",
};
export default function Page() {
  return <ScaleLab />;
}
