import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn("rounded-lg border border-slate-300 bg-white px-3 py-2", className)} {...props} />;
}
