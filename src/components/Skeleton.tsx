export function TableSkeleton({
  cols = 5,
  rows = 4,
}: {
  cols?: number;
  rows?: number;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr key={rowIdx}>
          {Array.from({ length: cols }).map((__, colIdx) => (
            <td key={colIdx} className="py-3.5 pr-4">
              <div
                className={`vf-shimmer h-3.5 rounded ${
                  colIdx === 0 ? "w-28" : "w-16"
                }`}
              />
              {colIdx === 0 && (
                <div className="vf-shimmer mt-1.5 h-2.5 w-16 rounded" />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="flex items-center justify-between gap-4 py-3.5"
        >
          <div className="space-y-2">
            <div className="vf-shimmer h-3.5 w-36 rounded" />
            <div className="vf-shimmer h-2.5 w-48 rounded" />
          </div>
          <div className="vf-shimmer h-6 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
