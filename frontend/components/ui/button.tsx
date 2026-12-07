import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva("button inline-flex items-center justify-center gap-2 transition-colors disabled:pointer-events-none", {
  variants: {
    variant: {
      default: "primary",
      outline: "secondary",
      ghost: "quiet",
      destructive: "danger",
    },
  },
  defaultVariants: { variant: "default" },
});

export function Button({ className, variant, type = "button", ...props }: ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button type={type} className={cn(buttonVariants({ variant }), className)} {...props} />;
}
