export function VilfreshBrandMark({
  className = "h-8 w-auto",
  onDark = false,
}: {
  className?: string;
  onDark?: boolean;
}) {
  if (onDark) {
    return (
      <span className="inline-flex items-center rounded-xl bg-white px-2.5 py-1.5 shadow-sm">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/vilfresh-logo.png"
          alt="VilFresh"
          className={`object-contain ${className}`}
        />
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/vilfresh-logo.png"
      alt="VilFresh"
      className={`object-contain mix-blend-multiply ${className}`}
    />
  );
}

export function KolamWatermark({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 240 240"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <g
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.35"
        fill="none"
      >
        <path d="M120 20 L220 120 L120 220 L20 120 Z" />
        <path d="M120 52 L188 120 L120 188 L52 120 Z" />
        <path d="M120 84 L156 120 L120 156 L84 120 Z" />
        <circle cx="120" cy="20" r="14" />
        <circle cx="220" cy="120" r="14" />
        <circle cx="120" cy="220" r="14" />
        <circle cx="20" cy="120" r="14" />
        <circle cx="120" cy="120" r="4" fill="currentColor" />
        <circle cx="120" cy="68" r="2.5" fill="currentColor" />
        <circle cx="172" cy="120" r="2.5" fill="currentColor" />
        <circle cx="120" cy="172" r="2.5" fill="currentColor" />
        <circle cx="68" cy="120" r="2.5" fill="currentColor" />
      </g>
    </svg>
  );
}
