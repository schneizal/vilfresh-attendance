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
        <tr key={rowIdx} className="animate-pulse">
          {Array.from({ length: cols }).map((__, colIdx) => (
            <td key={colIdx} className="py-3.5 pr-4">
              <div
                className={`h-3.5 rounded bg-gray-100 ${
                  colIdx === 0 ? "w-28" : "w-16"
                }`}
              />
              {colIdx === 0 && (
                <div className="mt-1.5 h-2.5 w-16 rounded bg-gray-100" />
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
    <div className="divide-y divide-gray-100">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="flex animate-pulse items-center justify-between gap-4 py-3.5"
        >
          <div className="space-y-2">
            <div className="h-3.5 w-36 rounded bg-gray-100" />
            <div className="h-2.5 w-48 rounded bg-gray-100" />
          </div>
          <div className="h-6 w-16 rounded bg-gray-100" />
        </div>
      ))}
    </div>
  );
}
