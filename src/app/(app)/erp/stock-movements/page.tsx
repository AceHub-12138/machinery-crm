"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Printer, Search } from "lucide-react";
import { PageContainer } from "@/components/layout/page-container";
import { Pager } from "@/components/pager";
import { collectPrintResults } from "@/lib/print-results";
import { crmExportFilename, downloadCrmExcel } from "@/lib/crm-export";
import { formatShanghaiDateTime, formatSignedQuantity, stockMovementTypeLabel } from "@/lib/stock-movement";
import { stockMovementDocumentHref } from "@/lib/stock-movement";

type MovementRow = {
  id: string;
  type: string;
  refType: string;
  quantity: number | string;
  beforeQty: number | string;
  afterQty: number | string;
  createdAt: string;
  remark?: string | null;
  operatorName?: string | null;
  documentNo?: string | null;
  documentId?: string | null;
  warehouseName?: string | null;
  material?: { id?: string; code?: string; name?: string; spec?: string | null; unit?: string } | null;
};

type Payload = {
  items: MovementRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  periodSummary: { materialCount: number; movementCount: number; inboundTotal: number; outboundTotal: number; netChange: number };
};

const PAGE_SIZE = 50;
const monthStart = (value: string) => `${value.slice(0, 7)}-01`;
const quantity = (value: number | string) => Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 });

function queryFor(filters: { dateFrom: string; dateTo: string; type: string; warehouseId: string; search: string }, page: number, pageSize: number) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filters.dateFrom) params.set("dateFrom", filters.dateFrom);
  if (filters.dateTo) params.set("dateTo", filters.dateTo);
  if (filters.type === "VOID") {
    params.set("type", "STOCK_OUT");
    params.set("refType", "StockInVoid");
  } else if (filters.type) params.set("type", filters.type);
  if (filters.warehouseId) params.set("warehouseId", filters.warehouseId);
  if (filters.search.trim()) params.set("search", filters.search.trim());
  return params;
}

export default function StockMovementsPage() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const [dateFrom, setDateFrom] = useState(monthStart(today));
  const [dateTo, setDateTo] = useState(today);
  const [type, setType] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [search, setSearch] = useState("");
  const [warehouses, setWarehouses] = useState<Array<{ id: string; name: string }>>([]);
  const [items, setItems] = useState<MovementRow[]>([]);
  const [summary, setSummary] = useState<Payload["periodSummary"] | null>(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: PAGE_SIZE, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const filters = useMemo(() => ({ dateFrom, dateTo, type, warehouseId, search }), [dateFrom, dateTo, type, warehouseId, search]);
  const load = useCallback(async (targetPage: number, targetFilters = filters) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/erp/stock-movements?${queryFor(targetFilters, targetPage, PAGE_SIZE)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "库存月报加载失败");
      setItems(data.items || []);
      setSummary(data.periodSummary || null);
      setPagination(data.pagination || { page: targetPage, pageSize: PAGE_SIZE, total: 0, totalPages: 0 });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "库存月报加载失败");
      setItems([]);
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void fetch("/api/erp/warehouses?onlyActive=1").then((response) => response.json()).then((data) => setWarehouses(Array.isArray(data) ? data : [])).catch(() => setWarehouses([]));
  }, []);
  useEffect(() => { void load(page); }, [load, page]);

  const collectAll = async () => collectPrintResults<MovementRow>(async (targetPage, pageSize) => {
    const response = await fetch(`/api/erp/stock-movements?${queryFor(filters, targetPage, pageSize)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || "加载筛选结果失败");
    return { items: data.items || [], total: Number(data.pagination?.total || 0) };
  });

  const rowValues = (row: MovementRow): Array<string | number> => [
    formatShanghaiDateTime(row.createdAt), row.material?.code || "", row.material?.name || "", row.material?.spec || "", row.warehouseName || "",
    stockMovementTypeLabel(row.type, row.refType), row.documentNo || "", formatSignedQuantity(Number(row.quantity)),
    `${quantity(row.beforeQty)} → ${quantity(row.afterQty)}`, row.operatorName || "", row.remark || "",
  ];
  const headers = ["时间", "物料编码", "物料名称", "规格", "仓库", "类型", "单据编号", "数量变化", "变动前 → 变动后", "操作人", "备注"];

  const exportExcel = async () => {
    setBusy(true);
    try {
      const result = await collectAll();
      if (result.truncated) alert("筛选结果超过 1000 条，仅导出前 1000 条，请缩小筛选范围");
      await downloadCrmExcel({ filename: crmExportFilename("库存出入库月报", "xlsx"), sheetName: "库存流水", headers, rows: result.items.map(rowValues) });
    } catch (exportError) {
      alert(exportError instanceof Error ? exportError.message : "导出失败");
    } finally { setBusy(false); }
  };
  const print = async () => {
    setBusy(true);
    try {
      const result = await collectAll();
      const printWindow = window.open("", "_blank", "width=1200,height=800");
      if (!printWindow) throw new Error("打印窗口被浏览器拦截，请允许此页面打开打印窗口");
      const body = result.items.map((row) => `<tr>${rowValues(row).map((value) => `<td>${String(value).replace(/[&<>\"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[character] || character)}</td>`).join("")}</tr>`).join("");
      printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>库存出入库月报</title><style>body{font-family:Arial,"Microsoft YaHei",sans-serif;color:#222}h1{font-size:20px}p{color:#555;font-size:12px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #bbb;padding:6px;text-align:left}th{background:#f0f2f4}@page{size:landscape;margin:12mm}</style></head><body><h1>库存出入库月报</h1><p>期间 ${dateFrom || "全部"} 至 ${dateTo || "全部"} · 共 ${pagination.total} 条${result.truncated ? " · 仅打印前 1000 条，请缩小筛选范围" : ""}</p><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></body></html>`);
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();
    } catch (printError) {
      alert(printError instanceof Error ? printError.message : "打印准备失败");
    } finally { setBusy(false); }
  };

  const updateFilter = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };

  return (
    <PageContainer variant="data" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-semibold text-[var(--text-primary)]">库存出入库月报</h1><p className="mt-1 text-sm text-[var(--text-tertiary)]">按库存流水统计有实际数量变动的物料</p></div>
        <div className="flex gap-2"><button type="button" disabled={busy || loading} onClick={() => void exportExcel()} className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm disabled:opacity-50"><Download className="h-4 w-4" />导出 Excel</button><button type="button" disabled={busy || loading} onClick={() => void print()} className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm disabled:opacity-50"><Printer className="h-4 w-4" />打印</button></div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[["变动物料", summary?.materialCount ?? "—", "种"], ["入库总量", summary ? quantity(summary.inboundTotal) : "—", ""], ["出库总量", summary ? quantity(summary.outboundTotal) : "—", ""], ["净变化", summary ? formatSignedQuantity(summary.netChange) : "—", ""]].map(([label, value, suffix]) => <div key={label} className="rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-4"><div className="text-sm text-[var(--text-secondary)]">{label}</div><div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">{value}<span className="ml-1 text-sm font-normal text-[var(--text-tertiary)]">{suffix}</span></div></div>)}
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-4">
        <label className="text-sm text-[var(--text-secondary)]">开始 <input type="date" value={dateFrom} onChange={(event) => updateFilter(setDateFrom, event.target.value)} className="ml-2 rounded-lg border border-[var(--border-strong)] px-2 py-2" /></label>
        <label className="text-sm text-[var(--text-secondary)]">结束 <input type="date" value={dateTo} onChange={(event) => updateFilter(setDateTo, event.target.value)} className="ml-2 rounded-lg border border-[var(--border-strong)] px-2 py-2" /></label>
        <select aria-label="变动类型" value={type} onChange={(event) => updateFilter(setType, event.target.value)} className="rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"><option value="">全部类型</option><option value="STOCK_IN">入库</option><option value="STOCK_OUT">出库</option><option value="TRANSFER_IN">调拨入</option><option value="TRANSFER_OUT">调拨出</option><option value="CHECK_ADJUST">盘点调整</option><option value="VOID">入库作废</option></select>
        <select aria-label="仓库" value={warehouseId} onChange={(event) => updateFilter(setWarehouseId, event.target.value)} className="rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"><option value="">全部仓库</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select>
        <div className="relative min-w-52 flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-tertiary)]" /><input value={search} onChange={(event) => updateFilter(setSearch, event.target.value)} placeholder="物料编码、名称或规格" className="w-full rounded-lg border border-[var(--border-strong)] py-2 pl-9 pr-3 text-sm" /></div>
      </div>
      {dateFrom && dateTo && dateFrom > dateTo && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">开始日期不能晚于结束日期</div>}
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface-solid)]">
        <table className="w-full min-w-[1180px] text-sm"><thead className="bg-[var(--surface-muted)] text-[var(--text-secondary)]"><tr>{headers.map((header) => <th key={header} className="px-3 py-3 text-left font-medium">{header}</th>)}</tr></thead><tbody>
          {loading ? <tr><td colSpan={headers.length} className="p-10 text-center text-[var(--text-tertiary)]">加载中...</td></tr> : items.length === 0 ? <tr><td colSpan={headers.length} className="p-10 text-center text-[var(--text-tertiary)]">当前筛选范围没有库存变动记录</td></tr> : items.map((row) => { const href = stockMovementDocumentHref(row.refType, row.documentId); const delta = Number(row.quantity); return <tr key={row.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-hover)]"><td className="whitespace-nowrap px-3 py-3">{formatShanghaiDateTime(row.createdAt)}</td><td className="px-3 py-3 font-mono text-xs">{row.material?.code || "—"}</td><td className="px-3 py-3">{row.material?.name || "—"}</td><td className="px-3 py-3">{row.material?.spec || "—"}</td><td className="px-3 py-3">{row.warehouseName || "—"}</td><td className="px-3 py-3">{stockMovementTypeLabel(row.type, row.refType)}</td><td className="px-3 py-3">{href ? <a href={href} className="font-mono text-xs text-blue-700 hover:underline">{row.documentNo || "—"}</a> : row.documentNo || "—"}</td><td className={`px-3 py-3 font-semibold tabular-nums ${delta > 0 ? "text-green-700" : "text-red-700"}`}>{formatSignedQuantity(delta)} {row.material?.unit || ""}</td><td className="whitespace-nowrap px-3 py-3 tabular-nums">{quantity(row.beforeQty)} → {quantity(row.afterQty)}</td><td className="px-3 py-3">{row.operatorName || "—"}</td><td className="max-w-64 px-3 py-3">{row.remark || "—"}</td></tr>; })}
        </tbody></table>
      </div>
      <Pager page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onChange={setPage} />
    </PageContainer>
  );
}
