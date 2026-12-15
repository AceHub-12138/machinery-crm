"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CUSTOMER_STATUS_LABELS } from "@/lib/constants";

type FollowUpCustomer = {
  id: string;
  companyName: string;
  contactName?: string | null;
  phone?: string | null;
  status?: string | null;
  nextFollowDate?: string | null;
};

type DashboardResponse = {
  stats?: { todayFollowUp?: number; overdueFollowUp?: number };
  followUpCustomers?: FollowUpCustomer[];
};

function startOfDay(value: Date) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

export default function RemindersPage() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/dashboard");
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload?.error || `加载失败（HTTP ${res.status}）`);
      }
      setData(await res.json());
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-[var(--text-tertiary)]">加载中...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">跟进提醒</h1>
        <div className="bg-[var(--surface-solid)] rounded-xl border border-red-200 p-5">
          <p className="text-sm text-red-600">跟进提醒加载失败：{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
          >
            重新加载
          </button>
        </div>
      </div>
    );
  }

  const customers = Array.isArray(data?.followUpCustomers) ? data.followUpCustomers : [];
  const todayStart = startOfDay(new Date());
  const tomorrowStart = new Date(todayStart.getTime() + 86400000);
  const todayList = customers.filter((c) => {
    if (!c.nextFollowDate) return false;
    const date = new Date(c.nextFollowDate);
    return date >= todayStart && date < tomorrowStart;
  });
  const overdueList = customers.filter((c) => {
    if (!c.nextFollowDate) return false;
    return new Date(c.nextFollowDate) < todayStart;
  });
  // 计数取服务端真实统计值；列表接口最多返回 8 条，不足时明确提示，避免把截断当成全部。
  const todayTotal = data?.stats?.todayFollowUp ?? todayList.length;
  const overdueTotal = data?.stats?.overdueFollowUp ?? overdueList.length;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-[var(--text-primary)]">跟进提醒</h1>

      <div className="bg-[var(--surface-solid)] rounded-xl border border-[var(--border)] p-5">
        <h2 className="text-sm font-semibold text-orange-600 mb-4">今日待跟进 ({todayTotal})</h2>
        {todayTotal > todayList.length && (
          <p className="mb-3 text-xs text-[var(--text-tertiary)]">列表仅显示前 {todayList.length} 条，完整清单请到客户列表按跟进日期筛选。</p>
        )}
        {todayList.length === 0 ? (
          <p className="text-sm text-[var(--text-tertiary)]">今日暂无待跟进客户</p>
        ) : (
          <div className="space-y-3">
            {todayList.map((c) => (
              <Link
                key={c.id}
                href={`/customers/${c.id}`}
                className="flex items-center justify-between p-3 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover)] transition-colors"
              >
                <div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">{c.companyName}</p>
                  <p className="text-xs text-[var(--text-tertiary)]">
                    {[c.contactName, c.phone].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-orange-50 text-orange-600">
                  {(c.status && CUSTOMER_STATUS_LABELS[c.status]) || "待跟进"}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="bg-[var(--surface-solid)] rounded-xl border border-[var(--border)] p-5">
        <h2 className="text-sm font-semibold text-red-600 mb-4">逾期未跟进 ({overdueTotal})</h2>
        {overdueTotal > overdueList.length && (
          <p className="mb-3 text-xs text-[var(--text-tertiary)]">列表仅显示前 {overdueList.length} 条，完整清单请到客户列表按跟进日期筛选。</p>
        )}
        {overdueList.length === 0 ? (
          <p className="text-sm text-[var(--text-tertiary)]">暂无逾期客户</p>
        ) : (
          <div className="space-y-3">
            {overdueList.map((c) => (
              <Link
                key={c.id}
                href={`/customers/${c.id}`}
                className="flex items-center justify-between p-3 rounded-lg border border-red-100 hover:bg-red-50 transition-colors"
              >
                <div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">{c.companyName}</p>
                  <p className="text-xs text-[var(--text-tertiary)]">{c.contactName}</p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-red-50 text-red-600">
                  逾期 {Math.max(1, Math.ceil((Date.now() - new Date(c.nextFollowDate as string).getTime()) / 86400000))} 天
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
