import { VilfreshBrandMark } from "@/components/VilfreshBrandMark";

export function PageLoader() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-[58vh] flex-col items-center justify-center gap-4"
    >
      <VilfreshBrandMark className="h-16 w-auto" />
      <div className="h-1 w-28 overflow-hidden rounded-full bg-cream-d">
        <div className="animate-vf-bar h-full w-1/3 rounded-full bg-forest" />
      </div>
    </div>
  );
}
