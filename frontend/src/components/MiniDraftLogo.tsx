interface MiniDraftLogoProps {
  className?: string;
}

/** Minimalist 5-bar chamfered "M" draft-slot emblem (1:1 parity with favicon.svg). */
export function MiniDraftLogo({ className = "h-7 w-7" }: MiniDraftLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 680 680"
      className={className}
      aria-hidden="true"
    >
      <rect width="680" height="680" fill="#070B14" />
      <polygon points="140,160 180,160 204,184 204,520 140,520" fill="#E8EDF7" />
      <polygon points="224,250 264,250 288,274 288,520 224,520" fill="#E8EDF7" />
      <polygon points="308,364 332,340 348,340 372,364 372,520 308,520" fill="#F5C451" />
      <polygon points="392,274 416,250 456,250 456,520 392,520" fill="#E8EDF7" />
      <polygon points="476,184 500,160 540,160 540,520 476,520" fill="#E8EDF7" />
    </svg>
  );
}
