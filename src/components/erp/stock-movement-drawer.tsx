"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Printer, RefreshCw, X } from "lucide-react";
import { formatMoney } from "@/lib/currency";
import { resolveInventoryWarningThreshold } from "@/lib/inventory-alert";
import { collectPrintResults } from "@/lib/print-results";
import {
  canOpenStockDocument,
  formatShanghaiDateTime,
  formatSignedQuantity,
  resolveMovementDateRange,
  stockMovementDocumentHref,
  stockMovementTypeLabel,
  type MovementDatePreset,
} from "@/lib/stock-movement";

const PAGE_SIZE = 50;

type MovementRow = {
  id: string;
  warehouseId: string;
  warehouseName?: string | null;
  materialId: string;
  type: string;
  typeLabel?: string;
  refType: string;
  refId: string;
  documentNo?: string | null;
  documentId?: string | null;
  quantity: number | string;
  beforeQty: number | string;
  afterQty: number | string;
  remark?: string | null;
  operatorName?: string | null;
  createdAt: string;
  warehouse?: { id?: string; name?: string } | null;
};

type MovementSummary = {
  materialId: string;
  warehouseId: string | null;
  allWarehouses: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  openingQty: number;
  openingSource: "MOVEMENT" | "HISTORICAL_INVENTORY" | "MIXED" | "NONE";
  inboundTotal: number;
  outboundTotal: number;
  netChange: number;
  currentQty: number;
  currentAmount: number;
  afterPeriodNet: number;
  expectedQty: number;
  difference: number;
  balanced: boolean;
  movementCount: number;
  caliber: string;
  material?: { id: string; code: string; name: string; spec?: string | null; unit?: string } | null;
  warehouse?: { id: string; name: string; code?: string } | null;
};

type MovementResponse = {
  items: MovementRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  summary: MovementSummary | null;
};

type PrintPayload = {
  rows: MovementRow[];
  total: number;
  truncated: boolean;
  summary: MovementSummary;
  rangeText: string;
  typeText: string;
  scopeText: string;
};

type TypeFilterValue = "" | "STOCK_IN" | "STOCK_OUT" | "CHECK_ADJUST" | "TRANSFER_IN" | "TRANSFER_OUT" | "VOID";

const TYPE_FILTER_OPTIONS: Array<{ value: TypeFilterValue; label: string }> = [
  { value: "", label: "全部类型" },
  { value: "STOCK_IN", label: "入库" },
  { value: "STOCK_OUT", label: "出库" },
  { value: "CHECK_ADJUST", label: "盘点调整" },
  { value: "TRANSFER_IN", label: "调拨入" },
  { value: "TRANSFER_OUT", label: "调拨出" },
  { value: "VOID", label: "入库作废" },
];

const DATE_PRESET_OPTIONS: Array<{ value: MovementDatePreset; label: string }> = [
  { value: "30d", label: "近30天" },
  { value: "month", label: "本月" },
  { value: "all", label: "全部" },
  { value: "custom", label: "自定义" },
];

const qtyText = (value: number | string | null | undefined): string => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : "0";
};

/** 物料进出库明细右侧宽抽屉：期间汇总、对账行、服务端分页明细、单据跳转与打印 */
export function StockMovementDrawer({
  inventory,
  role,
  onClose,
}: {
  inventory: any;
  role?: string | null;
  onClose: () => void;
}) {
  const materialId: string = inventory?.materialId || inventory?.material?.id || "";
  const warehouseId: string = inventory?.warehouseId || inventory?.warehouse?.id || "";

  const [scope, setScope] = useState<"warehouse" | "all">("warehouse");
  const [typeFilter, setTypeFilter] = useState<TypeFilterValue>("");
  const [datePreset, setDatePreset] = useState<MovementDatePreset>("30d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MovementResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [printing, setPrinting] = useState(false);
  const [printData, setPrintData] = useState<PrintPayload | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const requestSeqRef = useRef(0);

  const range = useMemo(
    () => resolveMovementDateRange(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo],
  );
  const customRangeInvalid = datePreset === "custom" && Boolean(customFrom && customTo && customFrom > customTo);
  // 当前筛选指纹：用于判断已加载的汇总是否仍属于当前筛选，切换筛选加载中不残留旧 summary
  const filterKey = [materialId, warehouseId, scope, typeFilter, datePreset, customFrom, customTo].join("|");

  const buildParams = useCallback(
    (pageValue: number, pageSizeValue: number) => {
      const params = new URLSearchParams();
      params.set("materialId", materialId);
      if (scope === "all") params.set("allWarehouses", "1");
      else params.set("warehouseId", warehouseId);
      if (typeFilter === "VOID") {
        // 入库作废 = STOCK_OUT + refType=StockInVoid 的反向冲销流水
        params.set("type", "STOCK_OUT");
        params.set("refType", "StockInVoid");
      } else if (typeFilter) {
        params.set("type", typeFilter);
      }
      if (range.dateFrom) params.set("dateFrom", range.dateFrom);
      if (range.dateTo) params.set("dateTo", range.dateTo);
      params.set("page", String(pageValue));
      params.set("pageSize", String(pageSizeValue));
      return params;
    },
    [materialId, warehouseId, scope, typeFilter, range.dateFrom, range.dateTo],
  );

  // 请求序号守卫：快速切换物料/筛选时，旧请求的响应不得覆盖新结果
  useEffect(() => {
    if (customRangeInvalid) {
      requestSeqRef.current += 1;
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError("");
    (async () => {
      try {
        const response = await fetch(`/api/erp/stock-movements?${buildParams(page, PAGE_SIZE).toString()}`);
        const payload = (await response.json().catch(() => null)) as (MovementResponse & { error?: string }) | null;
        if (seq !== requestSeqRef.current) return;
        if (!response.ok) throw new Error(payload?.error || `加载物料进出库明细失败（HTTP ${response.status}）`);
        setData(payload);
        setLoadedKey(filterKey);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setData(null);
        setError(err instanceof Error ? err.message : "加载物料进出库明细失败");
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    })();
  }, [buildParams, page, customRangeInvalid, reloadKey, filterKey]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      requestSeqRef.current += 1;
    };
  }, [onClose]);

  // 日期区间非法或切换筛选加载中时不沿用上一次筛选的汇总，避免摘要与当前筛选条件不一致
  const summary = customRangeInvalid || loadedKey !== filterKey ? null : data?.summary ?? null;
  const material = summary?.material ?? inventory?.material ?? {};
  const unit = material.unit || inventory?.material?.unit || "";
  const warehouseLabel = scope === "all" ? "全部仓库" : summary?.warehouse?.name || inventory?.warehouse?.name || "—";
  // 全部仓库模式的库存/金额只能来自接口汇总，加载中或异常时显示占位符，不拿单仓行数值冒充
  const displayQty: number | null = summary ? summary.currentQty : scope === "all" ? null : Number(inventory?.quantity ?? 0);
  const displayAmount: number | null = summary ? summary.currentAmount : scope === "all" ? null : Number(inventory?.totalAmount ?? 0);
  const threshold = resolveInventoryWarningThreshold(inventory?.material || {});
  const isZero = displayQty !== null && displayQty <= 0;
  const isAlert = displayQty !== null && !isZero && threshold !== null && displayQty <= threshold;

  const rangeText = !range.dateFrom && !range.dateTo
    ? "全部时间"
    : `${range.dateFrom || "不限"} 至 ${range.dateTo || "不限"}`;
  const typeText = TYPE_FILTER_OPTIONS.find((option) => option.value === typeFilter)?.label || "全部类型";
  const scopeText = scope === "all" ? "全部仓库" : `${warehouseLabel}`;
  const openingSource = summary?.openingSource;
  const showAfterPeriod = Boolean(summary && Math.abs(summary.afterPeriodNet) > 0.0001);

  const resetPageAnd = (updater: () => void) => {
    updater();
    setPage(1);
  };

  const handlePrint = async () => {
    if (!summary) return;
    setPrinting(true);
    let printTotal = 0;
    try {
      const result = await collectPrintResults<MovementRow>(async (printPage, printPageSize) => {
        const response = await fetch(`/api/erp/stock-movements?${buildParams(printPage, printPageSize).toString()}`);
        const payload = (await response.json().catch(() => null)) as (MovementResponse & { error?: string }) | null;
        if (!response.ok) throw new Error(payload?.error || "加载明细打印数据失败");
        printTotal = Number(payload?.pagination?.total || 0);
        return { items: payload?.items || [], total: printTotal };
      });
      setPrintData({
        rows: result.items,
        total: printTotal || result.items.length,
        truncated: result.truncated,
        summary,
        rangeText,
        typeText,
        scopeText,
      });
      if (result.truncated) alert("筛选结果超过1000条，仅打印前1000条，请收窄筛选条件");
      const restore = () => {
        setPrintData(null);
        setPrinting(false);
      };
      window.addEventListener("afterprint", restore, { once: true });
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => window.print()));
    } catch (err) {
      setPrinting(false);
      alert(err instanceof Error ? err.message : "加载明细打印数据失败");
    }
  };

  const renderDocumentCell = (row: MovementRow) => {
    const label = row.documentNo || "—";
    const href = stockMovementDocumentHref(row.refType, row.documentId);
    if (href && canOpenStockDocument(role)) {
      return (
        <a href={href} className="font-mono text-xs text-blue-700 hover:underline" title="打开对应单据">
          {label}
        </a>
      );
    }
    return <span className="font-mono text-xs">{label}</span>;
  };

  const renderTypeBadge = (row: MovementRow) => {
    const text = row.typeLabel || stockMovementTypeLabel(row.type, row.refType);
    const isVoid = row.type === "STOCK_OUT" && row.refType === "StockInVoid";
    const tone = isVoid
      ? "bg-red-50 text-red-700"
      : row.type === "CHECK_ADJUST"
        ? "bg-blue-50 text-blue-700"
        : row.type === "STOCK_IN" || row.type === "TRANSFER_IN"
          ? "bg-green-50 text-green-700"
          : "bg-amber-50 text-amber-700";
    return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${tone}`}>{text}</span>;
  };

  const showWarehouseColumn = scope === "all";
  const rows = customRangeInvalid ? [] : data?.items ?? [];
  const pagination = data?.pagination;
  const displayLoading = customRangeInvalid ? false : loading;
  const displayError = customRangeInvalid ? "开始日期不能晚于结束日期" : error;
  const strongClass = summary && !summary.balanced ? "font-semibold text-red-700" : "font-semibold text-[var(--text-primary)]";

  return (
    <>
      <div className="fixed inset-0 z-50 flex justify-end">
        <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden="true" />
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="物料进出库明细"
          className="relative flex h-full w-full max-w-6xl flex-col border-l border-[var(--border)] bg-[var(--surface-solid)] text-[var(--text-primary)] shadow-2xl"
        >
          {/* 抽屉头部 */}
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold">物料进出库明细</h2>
              <p className="mt-0.5 truncate text-xs text-[var(--text-tertiary)]">
                {material.code || inventory?.material?.code} · {material.name || inventory?.material?.name}
                {material.spec ? ` · 规格 ${material.spec}` : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              aria-label="关闭明细"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {/* 物料与库存概览 */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              <InfoCell label="物料编码" value={<span className="font-mono text-xs">{material.code || inventory?.material?.code || "—"}</span>} />
              <InfoCell label="物料名称" value={material.name || inventory?.material?.name || "—"} />
              <InfoCell label="规格" value={material.spec || inventory?.material?.spec || "—"} />
              <InfoCell label="仓库" value={warehouseLabel} />
              <InfoCell label="当前库存" value={<span className="tabular-nums">{displayQty === null ? "—" : `${qtyText(displayQty)} ${unit}`}</span>} />
              <InfoCell label="库存金额" value={<span className="tabular-nums">{displayAmount === null ? "—" : formatMoney(displayAmount)}</span>} />
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs text-[var(--text-tertiary)]">
              <span>预警状态：</span>
              {displayQty === null ? (
                <span className="inline-flex items-center rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">—</span>
              ) : isZero ? (
                <span className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-xs text-red-700">零库存</span>
              ) : isAlert ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700">
                  <AlertTriangle className="h-3 w-3" />低于预警线
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-green-50 px-2 py-0.5 text-xs text-green-700">正常</span>
              )}
              {threshold !== null && <span>预警线 {qtyText(threshold)}</span>}
            </div>

            {/* 期间汇总（来自接口 summary，不用当前页求和冒充） */}
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <SummaryCard label="期间入库合计" hint="含入库、调拨入、盘点调增" value={summary ? `+${qtyText(summary.inboundTotal)}` : "—"} tone="text-green-700" />
              <SummaryCard label="期间出库合计" hint="含出库、调拨出、盘点调减、入库作废" value={summary ? `-${qtyText(summary.outboundTotal)}` : "—"} tone="text-red-700" />
              <SummaryCard
                label="净变化"
                hint="入库合计 − 出库合计"
                value={summary ? formatSignedQuantity(summary.netChange) : "—"}
                tone={summary ? (summary.netChange > 0 ? "text-green-700" : summary.netChange < 0 ? "text-red-700" : "text-[var(--text-secondary)]") : "text-[var(--text-secondary)]"}
              />
            </div>

            {/* 筛选 */}
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3">
              <select
                aria-label="流水类型筛选"
                value={typeFilter}
                onChange={(event) => resetPageAnd(() => setTypeFilter(event.target.value as TypeFilterValue))}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-sm text-[var(--text-primary)]"
              >
                {TYPE_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <select
                aria-label="日期范围"
                value={datePreset}
                onChange={(event) => {
                  const next = event.target.value as MovementDatePreset;
                  resetPageAnd(() => {
                    if (next === "custom" && !customFrom && !customTo) {
                      const base = resolveMovementDateRange("30d");
                      setCustomFrom(base.dateFrom || "");
                      setCustomTo(base.dateTo || "");
                    }
                    setDatePreset(next);
                  });
                }}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-sm text-[var(--text-primary)]"
              >
                {DATE_PRESET_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              {datePreset === "custom" && (
                <>
                  <input
                    type="date"
                    aria-label="开始日期"
                    value={customFrom}
                    onChange={(event) => resetPageAnd(() => setCustomFrom(event.target.value))}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-sm text-[var(--text-primary)]"
                  />
                  <span className="text-xs text-[var(--text-tertiary)]">至</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    value={customTo}
                    onChange={(event) => resetPageAnd(() => setCustomTo(event.target.value))}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-sm text-[var(--text-primary)]"
                  />
                </>
              )}
              <div className="flex overflow-hidden rounded-lg border border-[var(--border-strong)]">
                <button
                  type="button"
                  onClick={() => resetPageAnd(() => setScope("warehouse"))}
                  className={`px-3 py-1.5 text-sm ${scope === "warehouse" ? "bg-[var(--text-primary)] text-[var(--surface-solid)]" : "bg-[var(--surface-solid)] text-[var(--text-secondary)]"}`}
                >
                  当前仓库
                </button>
                <button
                  type="button"
                  onClick={() => resetPageAnd(() => setScope("all"))}
                  className={`px-3 py-1.5 text-sm ${scope === "all" ? "bg-[var(--text-primary)] text-[var(--surface-solid)]" : "bg-[var(--surface-solid)] text-[var(--text-secondary)]"}`}
                >
                  全部仓库
                </button>
              </div>
              <span className="ml-auto text-xs text-[var(--text-tertiary)]">
                筛选：{rangeText} · {typeText}
              </span>
              <button
                type="button"
                onClick={() => void handlePrint()}
                disabled={printing || !summary}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-solid)] px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <Printer className="h-4 w-4" />
                {printing ? "准备打印..." : "打印筛选结果"}
              </button>
            </div>

            {/* 对账行 */}
            {summary && (
              <div
                className={`mt-3 rounded-xl border p-3 text-sm ${
                  summary.balanced
                    ? "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]"
                    : "border-red-200 bg-red-50 text-red-700"
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>期初结存 <strong className={strongClass}>{qtyText(summary.openingQty)}</strong></span>
                  <span>+</span>
                  <span>期间入库 <strong className={strongClass}>{qtyText(summary.inboundTotal)}</strong></span>
                  <span>−</span>
                  <span>期间出库 <strong className={strongClass}>{qtyText(summary.outboundTotal)}</strong></span>
                  {showAfterPeriod && (
                    <>
                      <span>+</span>
                      <span>期后变动 <strong className={strongClass}>{formatSignedQuantity(summary.afterPeriodNet)}</strong></span>
                    </>
                  )}
                  <span>=</span>
                  <span>当前库存 <strong className={strongClass}>{qtyText(summary.currentQty)}</strong></span>
                  {summary.balanced ? (
                    <span className="ml-1 inline-flex items-center rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">对平</span>
                  ) : (
                    <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                      <AlertTriangle className="h-3 w-3" />不平 · 差额 {formatSignedQuantity(summary.difference)}
                    </span>
                  )}
                </div>
                {(openingSource === "HISTORICAL_INVENTORY" || openingSource === "MIXED") && (
                  <p className="mt-1 text-xs text-[var(--text-tertiary)]">期初结存含无流水历史库存（按当前结存计入期初，参与对账）。</p>
                )}
                {showAfterPeriod && (
                  <p className="mt-1 text-xs text-[var(--text-tertiary)]">
                    所选期间截止日早于当前，期后另有净变动 {formatSignedQuantity(summary.afterPeriodNet)}，已计入对账。
                  </p>
                )}
                {!summary.balanced && (
                  <p className="mt-1 text-xs font-medium">
                    按流水推算应为 {qtyText(summary.expectedQty)}，当前库存 {qtyText(summary.currentQty)}，差额 {formatSignedQuantity(summary.difference)}。
                  </p>
                )}
              </div>
            )}

            {/* 明细表：加载中 / 错误 / 空 / 数据 */}
            <div className="mt-3 overflow-x-auto rounded-xl border border-[var(--border)]">
              {displayLoading ? (
                <p className="py-12 text-center text-sm text-[var(--text-tertiary)]">加载中...</p>
              ) : displayError ? (
                <div className="flex flex-col items-center gap-3 py-12 text-center">
                  <p className="text-sm font-medium text-red-700">明细加载失败：{displayError}</p>
                  <button
                    type="button"
                    onClick={() => setReloadKey((key) => key + 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />重试
                  </button>
                </div>
              ) : rows.length === 0 ? (
                <p className="py-12 text-center text-sm text-[var(--text-tertiary)]">该筛选条件下暂无进出库明细</p>
              ) : (
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="sticky top-0 border-b border-[var(--border)] bg-[var(--surface-muted)]">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">时间</th>
                      <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">类型</th>
                      {showWarehouseColumn && <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">仓库</th>}
                      <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">单据编号</th>
                      <th className="px-3 py-2.5 text-right font-medium text-[var(--text-secondary)]">数量变化</th>
                      <th className="px-3 py-2.5 text-right font-medium text-[var(--text-secondary)]">变动前 → 变动后</th>
                      <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">操作人</th>
                      <th className="px-3 py-2.5 text-left font-medium text-[var(--text-secondary)]">备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const qty = Number(row.quantity);
                      return (
                        <tr key={row.id} className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface-hover)]">
                          <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-xs text-[var(--text-secondary)]">{formatShanghaiDateTime(row.createdAt)}</td>
                          <td className="px-3 py-2.5">{renderTypeBadge(row)}</td>
                          {showWarehouseColumn && <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[var(--text-secondary)]">{row.warehouseName || row.warehouse?.name || "—"}</td>}
                          <td className="px-3 py-2.5">{renderDocumentCell(row)}</td>
                          <td className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums ${qty > 0 ? "text-green-700" : qty < 0 ? "text-red-700" : "text-[var(--text-tertiary)]"}`}>
                            {formatSignedQuantity(qty)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-xs text-[var(--text-secondary)]">
                            {qtyText(row.beforeQty)} → {qtyText(row.afterQty)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[var(--text-secondary)]">{row.operatorName || "—"}</td>
                          <td className="max-w-[240px] break-words px-3 py-2.5 text-xs text-[var(--text-tertiary)]">{row.remark || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* 服务端分页 */}
            {!displayLoading && !displayError && pagination && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
                <span>
                  共 {pagination.total} 条 · 每页 {PAGE_SIZE} 条
                  {pagination.totalPages > 0 ? ` · 第 ${pagination.page} / ${pagination.totalPages} 页` : ""}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPage((value) => Math.max(1, value - 1))}
                    disabled={pagination.page <= 1 || displayLoading}
                    className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-sm text-[var(--text-secondary)] disabled:opacity-40"
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    onClick={() => setPage((value) => Math.min(Math.max(1, pagination.totalPages), value + 1))}
                    disabled={pagination.page >= pagination.totalPages || displayLoading}
                    className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-sm text-[var(--text-secondary)] disabled:opacity-40"
                  >
                    下一页
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 打印层：仅在打印介质显示，强制浅色纸面，深色主题下同样可读 */}
      {printData && (
        <div className="stock-movement-print-sheet" aria-hidden="true">
          <h1>物料进出库明细</h1>
          <p>
            物料：{material.code || ""} {material.name || ""}　规格：{material.spec || "-"}　单位：{unit || "-"}
          </p>
          <p>
            范围：{printData.scopeText}　期间：{printData.rangeText}　类型：{printData.typeText}
          </p>
          <p>
            期间汇总：入库合计 {qtyText(printData.summary.inboundTotal)}　出库合计 {qtyText(printData.summary.outboundTotal)}　净变化 {formatSignedQuantity(printData.summary.netChange)}
          </p>
          <p className={printData.summary.balanced ? "" : "print-unbalanced"}>
            对账：期初结存 {qtyText(printData.summary.openingQty)} + 期间入库 {qtyText(printData.summary.inboundTotal)} − 期间出库 {qtyText(printData.summary.outboundTotal)}
            {Math.abs(printData.summary.afterPeriodNet) > 0.0001 ? ` + 期后变动 ${formatSignedQuantity(printData.summary.afterPeriodNet)}` : ""} = 当前库存 {qtyText(printData.summary.currentQty)}
            （{printData.summary.balanced ? "对平" : `不平，差额 ${formatSignedQuantity(printData.summary.difference)}`}）
          </p>
          {printData.truncated && (
            <p className="print-unbalanced">提示：筛选结果共 {printData.total} 条，超过 1000 条上限，仅打印前 {printData.rows.length} 条，请收窄筛选条件。</p>
          )}
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>类型</th>
                {showWarehouseColumn && <th>仓库</th>}
                <th>单据编号</th>
                <th>数量变化</th>
                <th>变动前 → 变动后</th>
                <th>操作人</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {printData.rows.map((row) => {
                const qty = Number(row.quantity);
                return (
                  <tr key={row.id}>
                    <td>{formatShanghaiDateTime(row.createdAt)}</td>
                    <td>{row.typeLabel || stockMovementTypeLabel(row.type, row.refType)}</td>
                    {showWarehouseColumn && <td>{row.warehouseName || row.warehouse?.name || "—"}</td>}
                    <td>{row.documentNo || "—"}</td>
                    <td>{formatSignedQuantity(qty)}</td>
                    <td>{qtyText(row.beforeQty)} → {qtyText(row.afterQty)}</td>
                    <td>{row.operatorName || "—"}</td>
                    <td>{row.remark || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <style jsx global>{`
        .stock-movement-print-sheet { display: none; }
        @media print {
          body * { visibility: hidden !important; }
          .stock-movement-print-sheet, .stock-movement-print-sheet * { visibility: visible !important; }
          .stock-movement-print-sheet {
            display: block !important;
            position: fixed;
            inset: 0;
            z-index: 99999;
            overflow: visible;
            background: #fff;
            color: #111;
            padding: 14mm;
            font-family: "Microsoft YaHei", sans-serif;
          }
          .stock-movement-print-sheet h1 { font-size: 16pt; font-weight: 700; margin-bottom: 2mm; }
          .stock-movement-print-sheet p { font-size: 10pt; margin: 1mm 0; color: #333; }
          .stock-movement-print-sheet table { width: 100%; border-collapse: collapse; font-size: 9pt; margin-top: 4mm; }
          .stock-movement-print-sheet th, .stock-movement-print-sheet td { border: 1px solid #777; padding: 1.5mm 2mm; text-align: left; }
          .stock-movement-print-sheet th { background: #f3f3f3; }
          .stock-movement-print-sheet .print-unbalanced { color: #b91c1c; font-weight: 700; }
        }
      `}</style>
    </>
  );
}

function InfoCell({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
      <div className="text-xs text-[var(--text-tertiary)]">{label}</div>
      <div className="mt-0.5 truncate text-sm font-medium text-[var(--text-primary)]">{value}</div>
    </div>
  );
}

function SummaryCard({ label, hint, value, tone }: { label: string; hint: string; value: string; tone: string }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] px-4 py-3 shadow-[var(--shadow-card)]">
      <div className="text-xs text-[var(--text-tertiary)]">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${tone}`}>{value}</div>
      <div className="mt-0.5 text-xs text-[var(--text-tertiary)]">{hint}</div>
    </div>
  );
}
