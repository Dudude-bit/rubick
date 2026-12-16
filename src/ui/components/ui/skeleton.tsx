import * as React from "react";
import { useT } from "@/i18n/useT";
import { cn } from "@/lib/utils";

/**
 * A placeholder is a shape the real content will occupy — nothing more.
 * The old skeletons drew a filled, shadowed card frame around their bars, so
 * every loading screen promised a layout the loaded screen no longer has.
 */
function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("motion-safe:animate-pulse rounded bg-hover", className)}
      {...props}
    />
  );
}

const BAR_FRACTIONS = [0.72, 0.45, 0.6, 0.38, 0.52];

interface TableSkeletonProps {
  widths?: number[];
  columns?: number;
  rows?: number;
  compact?: boolean;
  captions?: readonly number[];
}

/** Use the table's own grid so resizing, hiding and scrolling work before the first answer. */
function TableSkeletonRows({
  columns = 4,
  rows = 5,
  compact = false,
  captions,
}: Omit<TableSkeletonProps, "widths">) {
  return Array.from({ length: rows }).map((_, row) => (
    <React.Fragment key={row}>
      {captions?.includes(row) && (
        <tr
          aria-hidden
          data-quiet
          data-testid="skeleton-caption"
          className="h-[var(--row-height)]"
        >
          <td colSpan={columns} className="px-2.5 pb-0.5 pt-1.5">
            <div className="flex h-[15px] items-center">
              <Skeleton className="h-2.5 w-24" />
            </div>
          </td>
        </tr>
      )}
      <tr
        aria-hidden
        data-quiet
        data-testid="skeleton-row"
        className="h-[var(--row-height)] border-b border-hair"
      >
        {Array.from({ length: columns }).map((_, column) => {
          const fraction =
            column === 0
              ? 0.55 + ((row * 7) % 4) * 0.08
              : BAR_FRACTIONS[(row + column * 2) % BAR_FRACTIONS.length];
          return (
            <td
              key={column}
              className={cn("px-2.5", compact ? "py-[3px]" : "py-2")}
            >
              <div className="flex h-4 items-center">
                <Skeleton
                  className="h-2.5"
                  style={{ width: `${fraction * 100}%` }}
                />
              </div>
            </td>
          );
        })}
      </tr>
    </React.Fragment>
  ));
}

function TableSkeleton({
  widths,
  columns = widths?.length || 4,
  ...props
}: TableSkeletonProps) {
  const total = widths?.reduce((sum, width) => sum + width, 0);
  return (
    <table aria-hidden className="w-full table-fixed border-collapse">
      <thead>
        <tr className="border-b border-hair">
          {Array.from({ length: columns }).map((_, column) => (
            <th
              key={column}
              className="px-2.5 py-1"
              style={
                total && widths
                  ? { width: `${(100 * widths[column]) / total}%` }
                  : undefined
              }
            >
              <Skeleton className="h-2.5 w-14 max-w-full" />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <TableSkeletonRows columns={columns} {...props} />
      </tbody>
    </table>
  );
}

/**
 * Skeleton for a block of key/value rows
 */
interface BlockSkeletonProps {
  showHeader?: boolean;
  lines?: number;
}

function BlockSkeleton({ showHeader = true, lines = 3 }: BlockSkeletonProps) {
  return (
    <div className="space-y-2">
      {showHeader && <Skeleton className="h-3 w-32" />}
      <div className="space-y-1.5 border-t border-hair pt-2">
        {Array.from({ length: lines }).map((_, i) => (
          <Skeleton
            key={i}
            className={cn("h-2.5", i === lines - 1 ? "w-[70%]" : "w-full")}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Skeleton for detail pages: title, tab strip, then the overview's single
 * column of sections, as narrow as the real ones.
 */
interface DetailSkeletonProps {
  tabCount?: number;
  rows?: number;
  showHeader?: boolean;
}

function DetailSkeleton({
  tabCount = 3,
  rows = 4,
  showHeader = true,
}: DetailSkeletonProps) {
  return (
    <div data-testid="detail-skeleton" className="space-y-4" aria-hidden>
      {showHeader && <Skeleton className="h-3.5 w-64" />}

      {tabCount > 0 && (
        <div className="flex gap-1">
          {Array.from({ length: tabCount }).map((_, i) => (
            <Skeleton key={i} className="h-6 w-20" />
          ))}
        </div>
      )}

      <div className="flex max-w-lg flex-col gap-[22px]">
        {Array.from({ length: rows }).map((_, i) => (
          <BlockSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

/**
 * Skeleton for a text block/paragraph
 */
interface TextSkeletonProps {
  lines?: number;
}

function TextSkeleton({ lines = 3 }: TextSkeletonProps) {
  const widths = ["w-full", "w-[92%]", "w-[96%]", "w-[88%]"];

  return (
    <div className="space-y-1.5" aria-hidden>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          className={cn(
            "h-2.5",
            i === lines - 1 ? "w-[70%]" : widths[i % widths.length]
          )}
        />
      ))}
    </div>
  );
}

/**
 * Skeleton for page loading (full page placeholder)
 */
interface PageSkeletonProps {
  className?: string;
}

function PageSkeleton({ className }: PageSkeletonProps) {
  const t = useT();
  return (
    <div
      role="status"
      aria-busy
      aria-label={t("action", "readingEllipsis")}
      className={cn("px-4 py-3.5", className)}
    >
      <div className="flex h-7 items-center">
        <Skeleton className="h-3.5 w-40 max-w-full" />
      </div>
    </div>
  );
}

export {
  Skeleton,
  TableSkeleton,
  TableSkeletonRows,
  DetailSkeleton,
  TextSkeleton,
  PageSkeleton,
};
