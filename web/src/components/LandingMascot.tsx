import { cn } from "@/lib/utils";

/**
 * A1's mascot: a round checkbox with a face. Decorative only, so it hides from assistive tech.
 * The gradient id is unique per use so two mascots on one page don't share one definition.
 */
export function LandingMascot({ id, className }: { id: string; className?: string }) {
  const fill = `a1-mascot-${id}`;
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true" className={cn("drop-shadow-[0_18px_30px_rgba(40,10,90,0.35)]", className)}>
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#8b7bff" />
          <stop offset="55%" stopColor="#c86bfa" />
          <stop offset="100%" stopColor="#ff8a7a" />
        </linearGradient>
      </defs>
      <rect x="10" y="14" width="100" height="96" rx="34" fill={`url(#${fill})`} />
      <rect x="22" y="22" width="40" height="14" rx="7" fill="#fff" opacity="0.35" />
      <ellipse cx="44" cy="56" rx="7" ry="9" fill="#fff" />
      <ellipse cx="76" cy="56" rx="7" ry="9" fill="#fff" />
      <circle cx="46" cy="58" r="3.5" fill="#2a1060" />
      <circle cx="78" cy="58" r="3.5" fill="#2a1060" />
      <path d="M43 78 l11 10 l24 -22" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="30" cy="74" r="5" fill="#ff5c8a" opacity="0.55" />
      <circle cx="90" cy="74" r="5" fill="#ff5c8a" opacity="0.55" />
      <path d="M104 8 l3 8 l8 3 l-8 3 l-3 8 l-3 -8 l-8 -3 l8 -3 z" fill="#ffe27a" />
    </svg>
  );
}
