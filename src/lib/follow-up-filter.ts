import type { Prisma } from "@prisma/client";

export const FOLLOW_UP_FILTER_VALUES = ["today", "upcoming", "overdue", "due"] as const;
export type FollowUpFilter = (typeof FOLLOW_UP_FILTER_VALUES)[number];

/** 关闭态客户不进入跟进提醒（与工作台 followCustomerWhere 口径一致） */
export const CLOSED_CUSTOMER_STATUSES = ["WON", "LOST", "INACTIVE"] as const;

export function parseFollowUpFilter(value: string | null | undefined): FollowUpFilter | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  return (FOLLOW_UP_FILTER_VALUES as readonly string[]).includes(normalized)
    ? (normalized as FollowUpFilter)
    : null;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * 跟进提醒筛选（与工作台 / 客户端提醒页分组口径对齐）：
 * - today：今天 [今日 0 点, 明日 0 点)
 * - upcoming：明天起 7 天内 [明日 0 点, 今日+7 天 0 点)（与工作台 sevenDayFollowUp 的 lt 右界对齐）
 * - overdue：早于今日 0 点
 * - due：以上三组并集（< 今日+7 天 0 点）
 */
export function buildFollowUpWhere(filter: FollowUpFilter, now: Date = new Date()): Prisma.CustomerWhereInput {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const startOfTomorrow = addDays(startOfToday, 1);
  const windowEnd = addDays(startOfToday, 7);
  if (filter === "today") {
    return { nextFollowDate: { gte: startOfToday, lt: startOfTomorrow } };
  }
  if (filter === "upcoming") {
    return { nextFollowDate: { gte: startOfTomorrow, lt: windowEnd } };
  }
  if (filter === "overdue") {
    return { nextFollowDate: { lt: startOfToday } };
  }
  return { nextFollowDate: { lt: windowEnd } };
}
