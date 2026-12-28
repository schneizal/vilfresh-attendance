"use client";

import { useEffect, useState } from "react";

type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-7 w-7 text-[10px]",
  sm: "h-9 w-9 text-xs",
  md: "h-11 w-11 text-xs",
  lg: "h-14 w-14 text-sm",
  xl: "h-20 w-20 text-xl",
};

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "VF";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function EmployeeAvatar({
  name,
  src,
  size = "sm",
  onClick,
  className = "",
  ring = false,
}: {
  name: string;
  src?: string | null;
  size?: AvatarSize;
  onClick?: (e: React.MouseEvent) => void;
  className?: string;
  ring?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const showImage = Boolean(src && !imgFailed);
  const ringClass = ring ? "ring-2 ring-moss/25 ring-offset-2 ring-offset-white" : "";
  const baseClass = `relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-forest/10 font-semibold text-forest select-none ${SIZE_CLASSES[size]} ${ringClass} ${className}`;

  const content = showImage ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src ?? ""}
      alt={name}
      onError={() => setImgFailed(true)}
      className="h-full w-full object-cover"
    />
  ) : (
    <span aria-hidden="true">{getInitials(name)}</span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={`View ${name}'s photo`}
        className={`${baseClass} cursor-pointer transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/40`}
      >
        {content}
      </button>
    );
  }

  return <span className={baseClass}>{content}</span>;
}
