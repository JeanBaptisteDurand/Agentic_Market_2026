import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
export const prefersReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const isNarrow = () => window.innerWidth < 761;
