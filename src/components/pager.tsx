"use client";

export interface PagerProps {
  page: number;
  totalPages: number;
  total?: number;
  onChange: (page: number) => void;
  className?: string;
}

/** 统一分页条：上一页/下一页 + 总数，总页数 <= 1 时不渲染 */
export function Pager({ page, totalPages, total, onChange, className = "" }: PagerProps) {
  if (totalPages <= 1) return null;
  return (
    <div className={`flex flex-wrap items-center justify-center gap-3 py-4 text-sm text-[var(--text-secondary)] ${className}`}>
      <span>
        共 {total ?? "—"} 条 · 第 {page}/{totalPages} 页
      </span>
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onChange(Math.max(1, page - 1))}
        className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 disabled:opacity-40"
      >
        上一页
      </button>
      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onChange(Math.min(totalPages, page + 1))}
        className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 disabled:opacity-40"
      >
        下一页
      </button>
    </div>
  );
}
