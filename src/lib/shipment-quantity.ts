/**
 * 发货数量累计校验。
 *
 * 旧实现只在「新建发货」时校验累计量，把已存在的未发货记录逐条改成已发货即可超发
 * （合同 1 台 → 两条未发货各 1 台 → 逐条改已发货 → 累计 2 台）。这里统一口径，
 * 新建与修改共用同一套判断。
 */

export function totalContractQuantity(items: Array<{ quantity: unknown }> | null | undefined): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
}

export function isShippedStatus(status: unknown): boolean {
  return status === "SHIPPED" || status === "PARTIAL_SHIPPED";
}

export function exceedsContractQuantity(input: {
  contractTotal: number;
  otherShipped: number;
  currentQuantity: number;
}): boolean {
  const { contractTotal, otherShipped, currentQuantity } = input;
  if (!Number.isFinite(contractTotal) || contractTotal <= 0) return false;
  if (!Number.isFinite(otherShipped) || !Number.isFinite(currentQuantity)) return true;
  return otherShipped + currentQuantity > contractTotal;
}
