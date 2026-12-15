"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { Pager } from "@/components/pager";

const STATUS_LABELS: Record<string, string> = {
  PENDING: "待审批",
  APPROVED: "已通过（已删除）",
  REJECTED: "已拒绝",
};

export default function ContractDeleteRequestsPage() {
  const { data: session } = useSession();
  const [requests, setRequests] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{ page: number; totalPages: number; total: number } | null>(null);
  const [status, setStatus] = useState("");
  const [remark, setRemark] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  const userRole = (session?.user as any)?.role;

  const fetchRequests = () => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    params.set("page", String(page));
    params.set("pageSize", "20");
    fetch(`/api/contract-delete-requests?${params.toString()}`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) { setRequests(data); setPagination(null); return; }
        if (data.error) { setError(data.error); return; }
        setRequests(Array.isArray(data.items) ? data.items : []);
        setPagination(data.pagination || null);
        if (data.pagination && data.pagination.totalPages >= 1 && page > data.pagination.totalPages) {
          setPage(data.pagination.totalPages);
        }
      });
  };

  useEffect(() => {
    setPage(1);
  }, [status]);

  useEffect(() => {
    if (userRole === "SUPER_ADMIN") fetchRequests();
  }, [status, userRole, page]);

  const handleApprove = async (id: string) => {
    if (!confirm("确认同意删除该合同？同意后合同将被标记删除（数据仍保留，可后续恢复）。")) return;
    setError("");
    const res = await fetch(`/api/contract-delete-requests/${id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalRemark: remark[id] || "" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "审批失败");
      return;
    }
    fetchRequests();
  };

  const handleReject = async (id: string) => {
    setError("");
    const res = await fetch(`/api/contract-delete-requests/${id}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalRemark: remark[id] || "" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "拒绝失败");
      return;
    }
    fetchRequests();
  };

  if (userRole && userRole !== "SUPER_ADMIN") {
    return <p className="text-center py-8 text-red-600">无权查看合同删除审批</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">合同删除审批</h1>
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm"
        >
          <option value="">全部状态</option>
          <option value="PENDING">待审批</option>
          <option value="APPROVED">已通过</option>
          <option value="REJECTED">已拒绝</option>
        </select>
      </div>

      {error && <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{error}</p>}

      <div className="bg-[var(--surface-solid)] rounded-xl border border-[var(--border)] divide-y divide-[var(--border)]">
        {requests.length === 0 ? (
          <p className="p-6 text-sm text-[var(--text-tertiary)]">暂无审批记录</p>
        ) : (
          requests.map((item) => (
            <div key={item.id} className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <Link href={`/contracts/${item.contractId}`} className="text-sm font-semibold text-[var(--text-primary)] hover:underline">
                    {item.contract?.contractNo}
                  </Link>
                  <p className="text-xs text-[var(--text-tertiary)]">
                    {item.contract?.customer?.companyName} · {item.contract?.customer?.province || item.contract?.customer?.businessLine}
                  </p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--surface-muted)] text-[var(--text-secondary)]">
                  {STATUS_LABELS[item.status] || item.status}
                </span>
              </div>
              <p className="text-sm text-[var(--text-secondary)]">申请原因：{item.reason}</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-[var(--text-tertiary)]">
                <span>申请人：{item.requester?.name}</span>
                <span>审批人：{item.approver?.name || "-"}</span>
                <span>创建：{new Date(item.createdAt).toLocaleString("zh-CN")}</span>
              </div>
              {item.status === "PENDING" && (
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={remark[item.id] || ""}
                    onChange={(event) => setRemark({ ...remark, [item.id]: event.target.value })}
                    placeholder="审批备注，拒绝时必填"
                    className="flex-1 px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm"
                  />
                  <button onClick={() => handleApprove(item.id)} className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700">
                    同意删除
                  </button>
                  <button
                    onClick={() => handleReject(item.id)}
                    className="px-4 py-2 border border-[var(--border-strong)] text-[var(--text-secondary)] text-sm rounded-lg hover:bg-[var(--surface-hover)]"
                  >
                    拒绝
                  </button>
                </div>
              )}
              {item.approvalRemark && <p className="text-xs text-[var(--text-tertiary)]">审批备注：{item.approvalRemark}</p>}
            </div>
          ))
        )}
      </div>
      {pagination && (
        <Pager page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onChange={setPage} />
      )}
    </div>
  );
}
