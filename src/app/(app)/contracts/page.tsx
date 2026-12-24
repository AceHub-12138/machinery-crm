"use client";

import { formatMoney } from "@/lib/currency";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { FileSpreadsheet, FileText, Plus, Search } from "lucide-react";
import { PROVINCE_OPTIONS, BUSINESS_LINES } from "@/lib/region-data";
import { PageContainer } from "@/components/layout/page-container";
import { Pager } from "@/components/pager";
import { appendDateFilters, appendSalesUserFilter, readInitialDateFilters, readInitialSalesUserFilter } from "@/modules/crm/dashboard/kpi-linkage";
import { CrmExportPrintSheet, type CrmExportPrintContent } from "@/components/crm-export-print-sheet";
import { collectCrmExportRows, crmExportFilename, downloadCrmExcel, exportDate, type CrmExportFormat } from "@/lib/crm-export";

const PAYMENT_STATUS_LABELS: Record<string, { label: string; color: string }> = {
  UNPAID: { label: "未回款", color: "bg-red-50 text-red-700" },
  PARTIAL_PAID: { label: "部分回款", color: "bg-yellow-50 text-yellow-700" },
  PAID: { label: "已回款", color: "bg-green-50 text-green-700" },
};

const CONTRACT_STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "DRAFT", label: "草稿" },
  { value: "SIGNED", label: "已确认" },
  { value: "PRODUCTION", label: "生产中" },
  { value: "SHIPPED", label: "已发货" },
  { value: "COMPLETED", label: "已完成" },
  { value: "ARCHIVED", label: "已归档" },
  { value: "CANCELLED", label: "已取消" },
];

function contractStatusBadge(contract: any) {
  if (contract.contractStatus === "DRAFT") return { label: "草稿", color: "bg-[var(--surface-muted)] text-[var(--text-secondary)]" };
  if (contract.contractStatus === "COMPLETED") return { label: "已完成", color: "bg-green-50 text-green-700" };
  if (contract.contractStatus === "ARCHIVED") return { label: "已归档", color: "bg-slate-100 text-slate-700" };
  if (contract.contractStatus === "CANCELLED") return { label: "已取消", color: "bg-red-50 text-red-600" };
  if (contract.shipments?.some((item: any) => item.shipmentStatus === "SHIPPED" || item.shipmentStatus === "PARTIAL_SHIPPED")) {
    return { label: "已发货", color: "bg-cyan-50 text-cyan-700" };
  }
  return { label: "已确认", color: "bg-blue-50 text-blue-700" };
}

function contractEquipmentLabel(contract: any) {
  const mainItems = contract.items?.filter((item: any) => item.itemType === "MAIN") || [];
  if (mainItems.length) {
    return mainItems.map((item: any) => `${item.productNameSnapshot || ""} ${item.productModelSnapshot || ""}`.trim()).join("、");
  }
  return contract.equipmentName || contract.equipmentModel || "-";
}

async function readJson(res: Response) {
  return res.json().catch(() => ({}));
}

type ContractExportRecord = {
  contractNo?: string | null;
  amount?: string | number | null;
  paidAmount?: string | number | null;
  unpaidAmount?: string | number | null;
  paymentStatus?: string | null;
  signedDate?: string | null;
  contractStatus?: string | null;
  remark?: string | null;
  customer?: { companyName?: string | null } | null;
  salesUser?: { name?: string | null } | null;
  shipments?: Array<{ shipmentStatus?: string | null }>;
  items?: Array<{ itemType?: string | null; productNameSnapshot?: string | null; productModelSnapshot?: string | null; quantity?: number | string | null }>;
  equipmentName?: string | null;
  equipmentModel?: string | null;
};

function ContractsContent() {
  const searchParams = useSearchParams();
  const initialCreatedDates = readInitialDateFilters(searchParams, "createdStart", "createdEnd");
  const initialSalesFilter = readInitialSalesUserFilter(searchParams);
  const { data: session } = useSession();
  const [contracts, setContracts] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{ page: number; totalPages: number; total: number } | null>(null);
  const [activeUsers, setActiveUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [contractStatus, setContractStatus] = useState(searchParams.get("contractStatus") || "");
  const [province, setProvince] = useState(searchParams.get("province") || "");
  const [businessLine, setBusinessLine] = useState("");
  const [salesUserId, setSalesUserId] = useState(initialSalesFilter.salesUserId);
  const [kpiSalesUserId, setKpiSalesUserId] = useState(initialSalesFilter.kpiSalesUserId);
  const [paymentStatus, setPaymentStatus] = useState("");
  const [createdStart, setCreatedStart] = useState(initialCreatedDates.start);
  const [createdEnd, setCreatedEnd] = useState(initialCreatedDates.end);
  const [signedStart, setSignedStart] = useState("");
  const [signedEnd, setSignedEnd] = useState("");
  const [overdueShipment, setOverdueShipment] = useState(searchParams.get("overdueShipment") === "1");

  const userRole = (session?.user as any)?.role;
  const [refreshTick, setRefreshTick] = useState(0);
  const [actionMsg, setActionMsg] = useState("");
  const [exporting, setExporting] = useState<CrmExportFormat | null>(null);
  const [printContent, setPrintContent] = useState<CrmExportPrintContent | null>(null);

  // 超级管理员：直接软删除（走系统已有的删除接口，不真删数据）
  const handleDelete = async (contract: any) => {
    if (!confirm(`确认删除合同「${contract.contractNo}」？\n该合同将被标记删除（数据仍保留，可后续恢复）。`)) return;
    setActionMsg("");
    setError("");
    const res = await fetch(`/api/contracts/${contract.id}`, { method: "DELETE" });
    const data = await readJson(res);
    if (!res.ok) {
      setError(data.error || "删除失败");
      return;
    }
    setActionMsg(`合同「${contract.contractNo}」已删除。`);
    setRefreshTick((tick) => tick + 1);
  };

  // 普通业务员/外贸：提交删除申请，等待超级管理员审批
  const handleRequestDelete = async (contract: any) => {
    const reason = window.prompt(`申请删除合同「${contract.contractNo}」。\n请填写删除原因（必填，提交后需超级管理员审批）：`);
    if (reason === null) return;
    if (!reason.trim()) {
      setError("删除原因为必填项");
      return;
    }
    setActionMsg("");
    setError("");
    const res = await fetch(`/api/contract-delete-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: contract.id, reason: reason.trim() }),
    });
    const data = await readJson(res);
    if (!res.ok) {
      setError(data.error || "提交申请失败");
      return;
    }
    setActionMsg(`已提交「${contract.contractNo}」的删除申请，等待超级管理员审批。`);
  };

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (contractStatus) params.set("contractStatus", contractStatus);
    if (province) params.set("province", province);
    if (businessLine) params.set("businessLine", businessLine);
    appendSalesUserFilter(params, salesUserId, kpiSalesUserId);
    if (paymentStatus) params.set("paymentStatus", paymentStatus);
    appendDateFilters(params, { start: createdStart, end: createdEnd }, "createdStart", "createdEnd");
    if (signedStart) params.set("signedStart", signedStart);
    if (signedEnd) params.set("signedEnd", signedEnd);
    if (overdueShipment) params.set("overdueShipment", "1");
    params.set("page", String(page));
    params.set("pageSize", "20");
    return params.toString();
  }, [search, contractStatus, province, businessLine, salesUserId, kpiSalesUserId, paymentStatus, createdStart, createdEnd, signedStart, signedEnd, overdueShipment, page]);

  // 任一筛选变化回到第 1 页，避免停留在超出范围的空页
  const filterKey = [search, contractStatus, province, businessLine, salesUserId, kpiSalesUserId, paymentStatus, createdStart, createdEnd, signedStart, signedEnd, overdueShipment].join("|");
  useEffect(() => {
    setPage(1);
  }, [filterKey]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetch(`/api/contracts?${query}`)
      .then(async (res) => {
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error || "合同列表加载失败");
        if (Array.isArray(data)) return { items: data, pagination: null };
        return { items: Array.isArray(data.items) ? data.items : [], pagination: data.pagination || null };
      })
      .then((data) => {
        if (!active) return;
        setContracts(data.items);
        setPagination(data.pagination);
        // 删掉末页最后一条后总数变少：自动回退到最后一页，不停在空页
        if (data.pagination && data.pagination.totalPages >= 1 && page > data.pagination.totalPages) {
          setPage(data.pagination.totalPages);
        }
      })
      .catch((err) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
    };
  }, [query, refreshTick]);

  useEffect(() => {
    fetch("/api/users/active")
      .then((res) => res.json())
      .then((data) => setActiveUsers(Array.isArray(data) ? data : []))
      .catch(() => setActiveUsers([]));
  }, []);

  const clearFilters = () => {
    setSearch("");
    setContractStatus("");
    setProvince("");
    setBusinessLine("");
    setSalesUserId("");
    setKpiSalesUserId("");
    setPaymentStatus("");
    setCreatedStart("");
    setCreatedEnd("");
    setSignedStart("");
    setSignedEnd("");
    setOverdueShipment(false);
  };

  const exportContracts = async (format: CrmExportFormat) => {
    setExporting(format);
    setError("");
    try {
      const params = new URLSearchParams(query);
      params.set("exportFormat", format);
      const response = await fetch(`/api/contracts?${params.toString()}`, { cache: "no-store" });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(payload.error || "合同导出失败");
      const firstRows: ContractExportRecord[] = Array.isArray(payload) ? payload : Array.isArray(payload.items) ? payload.items : [];
      const result = await collectCrmExportRows({
        initialRows: firstRows,
        total: Number(payload.pagination?.total ?? pagination?.total ?? firstRows.length),
        fetchPage: async (page, pageSize) => {
          const pageParams = new URLSearchParams(query);
          pageParams.delete("exportFormat");
          pageParams.set("page", String(page));
          pageParams.set("pageSize", String(pageSize));
          const pageResponse = await fetch(`/api/contracts?${pageParams.toString()}`, { cache: "no-store" });
          const pagePayload = await readJson(pageResponse);
          if (!pageResponse.ok) throw new Error(pagePayload.error || "合同导出失败");
          return {
            rows: Array.isArray(pagePayload) ? pagePayload : Array.isArray(pagePayload.items) ? pagePayload.items : [],
            total: Number(pagePayload.pagination?.total || 0),
          };
        },
      });
      const rows = result.rows;
      if (result.truncated) setError("合同超过 10000 份，仅导出前 10000 份，请增加筛选条件");
      const headers = ["合同编号", "客户名称", "设备名称及采购数量", "产品数量", "业务员", "合同金额", "已收金额", "未收金额", "回款状态", "合同状态", "签订日期", "备注"];
      const exportRows = rows.map((contract) => {
        const items = contract.items || [];
        const productQuantity = items.length
          ? items.reduce((sum, item) => sum + Math.max(0, Number(item.quantity ?? 1) || 0), 0)
          : contract.equipmentName || contract.equipmentModel ? 1 : 0;
        const equipmentDetails = items.length
          ? items.map((item) => {
              const name = `${item.productNameSnapshot || ""} ${item.productModelSnapshot || ""}`.trim();
              const itemTypeLabel = item.itemType === "OPTIONAL" ? "选配件" : "主产品";
              return `${itemTypeLabel}：${name || "未命名设备"} × ${Number(item.quantity ?? 1) || 0}`;
            }).join("；")
          : `${contract.equipmentName || ""} ${contract.equipmentModel || ""}`.trim() || "-";
        return [
          contract.contractNo || "",
          contract.customer?.companyName || "",
          equipmentDetails,
          productQuantity,
          contract.salesUser?.name || "未分配",
          Number(contract.amount || 0),
          Number(contract.paidAmount || 0),
          Number(contract.unpaidAmount || 0),
          contract.paymentStatus ? PAYMENT_STATUS_LABELS[contract.paymentStatus]?.label || contract.paymentStatus : "",
          contractStatusBadge(contract).label,
          exportDate(contract.signedDate),
          contract.remark || "",
        ];
      });
      const subtitle = `筛选结果 ${rows.length} 条 · 导出时间 ${new Date().toLocaleString("zh-CN")}`;
      if (format === "excel") {
        await downloadCrmExcel({ filename: crmExportFilename("合同管理", "xlsx"), sheetName: "合同列表", headers, rows: exportRows });
      } else {
        setPrintContent({ title: "合同管理", subtitle, headers, rows: exportRows });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "合同导出失败");
    } finally {
      setExporting(null);
    }
  };

  const clearPrintContent = useCallback(() => setPrintContent(null), []);

  return (
    <PageContainer variant="data" className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">合同管理</h1>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {userRole === "SUPER_ADMIN" && (
            <>
              <button type="button" disabled={exporting !== null} onClick={() => void exportContracts("excel")} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50">
                <FileSpreadsheet className="h-4 w-4" />{exporting === "excel" ? "导出中..." : "导出 Excel"}
              </button>
              <button type="button" disabled={exporting !== null} onClick={() => void exportContracts("pdf")} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50">
                <FileText className="h-4 w-4" />{exporting === "pdf" ? "准备打印..." : "导出 PDF"}
              </button>
            </>
          )}
          <Link href="/contracts/new" className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--text-primary)] px-4 py-2 text-sm font-medium text-[var(--surface-solid)] hover:opacity-90">
            <Plus className="h-4 w-4" />
            新增合同
          </Link>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {actionMsg && <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">{actionMsg}</div>}

      <div className="bg-[var(--surface-solid)] rounded-xl border border-[var(--border)] p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className="relative md:col-span-2 xl:col-span-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索合同编号、客户、联系人、产品"
              className="w-full pl-9 pr-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>

          <select value={contractStatus} onChange={(event) => setContractStatus(event.target.value)} className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900">
            {CONTRACT_STATUS_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>

          <select value={province} onChange={(event) => setProvince(event.target.value)} className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900">
            <option value="">全部省份</option>
            {PROVINCE_OPTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          {userRole === "SUPER_ADMIN" && (
            <select value={businessLine} onChange={(event) => setBusinessLine(event.target.value)} className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900">
              <option value="">全部业务线</option>
              {BUSINESS_LINES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          )}

          <select value={salesUserId} onChange={(event) => { setSalesUserId(event.target.value); setKpiSalesUserId(""); }} className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900">
            <option value="">全部业务员</option>
            {activeUsers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>

          <select value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value)} className="px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900">
            <option value="">全部回款</option>
            <option value="UNPAID">未回款</option>
            <option value="PARTIAL_PAID">部分回款</option>
            <option value="PAID">已回款</option>
          </select>

          <DateInput label="创建开始" value={createdStart} onChange={setCreatedStart} />
          <DateInput label="创建结束" value={createdEnd} onChange={setCreatedEnd} />
          <DateInput label="签订开始" value={signedStart} onChange={setSignedStart} />
          <DateInput label="签订结束" value={signedEnd} onChange={setSignedEnd} />
          <label className="flex items-center gap-2 px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm text-[var(--text-secondary)]">
            <input type="checkbox" checked={overdueShipment} onChange={(event) => setOverdueShipment(event.target.checked)} />
            逾期未发货
          </label>
        </div>
        <button onClick={clearFilters} className="text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">清空筛选</button>
      </div>

      <div className="hidden overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-solid)] shadow-[var(--shadow-card)] lg:block">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1320px]">
            <thead className="bg-[var(--surface-muted)] border-b border-[var(--border)]">
              <tr>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">合同编号</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">客户</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">设备</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)] whitespace-nowrap w-24">业务员</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">合同金额</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">已回款</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-[var(--text-tertiary)]">未回款</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)] whitespace-nowrap w-24">回款状态</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)] whitespace-nowrap w-24">合同状态</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[var(--text-tertiary)] whitespace-nowrap w-28">签订日期</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-[var(--text-tertiary)] whitespace-nowrap w-24">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading ? (
                <tr><td colSpan={11} className="text-center py-8 text-sm text-[var(--text-tertiary)]">加载中...</td></tr>
              ) : contracts.length === 0 ? (
                <tr><td colSpan={11} className="text-center py-8 text-sm text-[var(--text-tertiary)]">暂无合同</td></tr>
              ) : (
                contracts.map((contract) => {
                  const status = contractStatusBadge(contract);
                  return (
                    <tr key={contract.id} className="h-12 hover:bg-[var(--surface-hover)]">
                      <td className="px-4 py-3">
                        <Link href={`/contracts/${contract.id}`} className="text-sm font-medium text-[var(--text-primary)] hover:underline">{contract.contractNo}</Link>
                      </td>
                      <td className="px-4 py-3 text-sm text-[var(--text-secondary)]">
                        {contract.customer?.companyName}{contract.customer?.deletedAt && <span className="ml-1 text-xs text-[var(--text-tertiary)]">已隐藏</span>}
                      </td>
                      <td className="px-4 py-3 text-sm text-[var(--text-secondary)]">{contractEquipmentLabel(contract)}</td>
                      <td className="px-4 py-3 text-sm text-[var(--text-secondary)] whitespace-nowrap">{contract.salesUser?.name || "-"}</td>
                      <td className="px-4 py-3 text-sm text-[var(--text-primary)] text-right font-medium">{formatMoney(contract.amount, contract.currency)}</td>
                      <td className="px-4 py-3 text-sm text-green-700 text-right">{formatMoney(contract.paidAmount, contract.currency)}</td>
                      <td className="px-4 py-3 text-sm text-red-600 text-right">{formatMoney(contract.unpaidAmount, contract.currency)}</td>
                      <td className="px-4 py-3 whitespace-nowrap"><span className={`inline-flex whitespace-nowrap text-xs px-2 py-0.5 rounded-full ${PAYMENT_STATUS_LABELS[contract.paymentStatus]?.color}`}>{PAYMENT_STATUS_LABELS[contract.paymentStatus]?.label}</span></td>
                      <td className="px-4 py-3 whitespace-nowrap"><span className={`inline-flex whitespace-nowrap text-xs px-2 py-0.5 rounded-full ${status.color}`}>{status.label}</span></td>
                      <td className="px-4 py-3 text-xs text-[var(--text-tertiary)] whitespace-nowrap">{new Date(contract.signedDate).toLocaleDateString("zh-CN")}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {userRole === "SUPER_ADMIN" ? (
                          <button
                            onClick={() => handleDelete(contract)}
                            className="whitespace-nowrap text-xs px-2.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                          >
                            删除
                          </button>
                        ) : (
                          <button
                            onClick={() => handleRequestDelete(contract)}
                            className="whitespace-nowrap text-xs px-2.5 py-1 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                          >
                            申请删除
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="lg:hidden space-y-3">
        {loading ? (
          <p className="text-center py-8 text-sm text-[var(--text-tertiary)]">加载中...</p>
        ) : contracts.length === 0 ? (
          <p className="text-center py-8 text-sm text-[var(--text-tertiary)]">暂无合同</p>
        ) : (
          contracts.map((contract) => {
            const status = contractStatusBadge(contract);
            return (
              <div key={contract.id} className="bg-[var(--surface-solid)] rounded-xl border border-[var(--border)] p-4">
                <Link href={`/contracts/${contract.id}`} className="block">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="text-sm font-medium text-[var(--text-primary)]">{contract.contractNo}</p>
                      <p className="text-xs text-[var(--text-tertiary)] mt-0.5">{contract.customer?.companyName} · {contractEquipmentLabel(contract)}</p>
                    </div>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${PAYMENT_STATUS_LABELS[contract.paymentStatus]?.color}`}>{PAYMENT_STATUS_LABELS[contract.paymentStatus]?.label}</span>
                  </div>
                  <div className="flex items-center justify-between mt-3 text-xs">
                    <span className="text-[var(--text-tertiary)]">合同金额：{formatMoney(contract.amount, contract.currency)}</span>
                    <span className={`px-2 py-0.5 rounded-full ${status.color}`}>{status.label}</span>
                  </div>
                </Link>
                <div className="mt-3 pt-3 border-t border-[var(--border)] flex justify-end">
                  {userRole === "SUPER_ADMIN" ? (
                    <button onClick={() => handleDelete(contract)} className="text-xs px-2.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50">
                      删除
                    </button>
                  ) : (
                    <button onClick={() => handleRequestDelete(contract)} className="text-xs px-2.5 py-1 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]">
                      申请删除
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
      {pagination && (
        <Pager page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onChange={setPage} />
      )}
      <CrmExportPrintSheet content={printContent} onDone={clearPrintContent} />
    </PageContainer>
  );
}

function DateInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 px-3 py-2 border border-[var(--border-strong)] rounded-lg text-sm">
      <span className="shrink-0 text-xs text-[var(--text-tertiary)]">{label}</span>
      <input type="date" value={value} onChange={(event) => onChange(event.target.value)} className="min-w-0 flex-1 text-sm focus:outline-none" />
    </label>
  );
}

export default function ContractsPage() {
  return (
    <Suspense fallback={<div className="text-center py-8 text-[var(--text-tertiary)]">加载中...</div>}>
      <ContractsContent />
    </Suspense>
  );
}
