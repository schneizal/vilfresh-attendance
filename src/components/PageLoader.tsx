export function PageLoader() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-[55vh] flex-col items-center justify-center gap-4"
    >
      <img
        src="/vilfresh-logo.png"
        alt="VilFresh"
        className="h-10 w-auto object-contain opacity-90"
      />
      <div className="h-0.5 w-28 overflow-hidden rounded-full bg-gray-100">
        <div className="animate-vf-bar h-full w-1/3 rounded-full bg-green-600" />
      </div>
    </div>
  );
}
