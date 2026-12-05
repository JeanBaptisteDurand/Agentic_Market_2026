// Source : shadcn/ui `button` (registre @shadcn, MIT, https://ui.shadcn.com/r/styles/new-york-v4/button.json),
// redessiné pour la direction 1 : carré, encre pleine sur papier ou papier plein sur encre, sans couleur d'accent.
// Survol : la largeur des lettres passe de wdth 100 à 84 et le bouton monte de 2 px (sebg, n° 6). Pressé : wdth 70.
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva("btn", {
  variants: {
    variant: { ink: "btn-ink", paper: "btn-paper" },
    size: { md: "btn-md", lg: "btn-lg", icon: "btn-icon" },
  },
  defaultVariants: { variant: "ink", size: "md" },
});

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} ref={ref} {...props} />;
});
Button.displayName = "Button";
