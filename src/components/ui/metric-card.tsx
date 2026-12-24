import Link from "next/link";
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { AnimatedNumber } from "@/components/motion/AnimatedNumber";
import { FittedMetricValue } from "@/components/ui/fitted-metric-value";

import { LoadingSkeleton } from "./loading-skeleton";
import { SurfaceCard } from "./surface-card";
import { SingleLineMetricTitle } from "./single-line-metric-title";

export type MetricCardProps = {
  icon?: ReactNode;
  number?: ReactNode;
  title: string;
  shortTitle?: string;
  hint?: ReactNode;
  href?: string;
  loading?: boolean;
  error?: boolean | string;
  surface?: "default" | "dashboard";
  animateNumber?: boolean;
  numberFormat?: (value: number) => ReactNode;
  numberPrecision?: number;
};

export function MetricCard({
  icon,
  number,
  title,
  shortTitle,
  hint,
  href,
  loading = false,
  error = false,
  surface = "default",
  animateNumber = false,
  numberFormat,
  numberPrecision,
}: MetricCardProps) {
  const surfaceVariant = surface === "dashboard"
    ? href ? "dashboardInteractive" : "dashboard"
    : href ? "interactive" : "default";
  const card = (
    <SurfaceCard
      className={surface === "dashboard" ? "h-[180px] overflow-hidden p-5" : "h-full p-5"}
      variant={surfaceVariant}
    >
      {loading ? (
        <LoadingSkeleton lines={3} />
      ) : error ? (
        <div className="flex min-h-24 items-center gap-3 text-[var(--danger)]">
          <AlertCircle aria-hidden="true" className="size-5 shrink-0" />
          <div>
            <p className="font-medium">{title}</p>
            <p className="mt-1 text-sm">
              {typeof error === "string" ? error : "数据加载失败"}
            </p>
          </div>
        </div>
      ) : (
        <div className={surface === "dashboard" ? "relative flex h-full min-w-0 flex-col items-start text-left" : "flex min-w-0 items-start justify-between gap-4"}>
          <div className={surface === "dashboard" ? "flex h-full min-w-0 w-full flex-col items-start" : "min-w-0"}>
            {surface === "dashboard" ? <SingleLineMetricTitle title={title} shortTitle={shortTitle} hasIcon={Boolean(icon)} /> : <p className="text-sm text-[var(--text-secondary)]">{title}</p>}
            {number !== undefined && (
              <div className={`${surface === "dashboard" ? "mt-2 flex min-h-10 w-full items-center" : "mt-2"} min-w-0 text-left`}>
                <FittedMetricValue className="text-3xl font-semibold leading-tight text-[var(--text-primary)] tabular-nums">
                {animateNumber && typeof number === "number" ? (
                  <AnimatedNumber
                    format={numberFormat}
                    precision={numberPrecision}
                    value={number}
                  />
                ) : number}
                </FittedMetricValue>
              </div>
            )}
            {hint && (
              <div className={`${surface === "dashboard" ? "mt-auto min-h-5 w-full" : "mt-2"} text-left text-sm text-[var(--text-tertiary)]`}>
                {hint}
              </div>
            )}
          </div>
          {icon && (
            <div className={surface === "dashboard" ? "absolute -right-1 top-0 text-[var(--brand-orange)]" : "shrink-0 text-[var(--brand-orange)]"} aria-hidden="true">
              {icon}
            </div>
          )}
        </div>
      )}
    </SurfaceCard>
  );

  return href ? (
    <Link className="block h-full rounded-[var(--radius-lg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-orange)]" href={href}>
      {card}
    </Link>
  ) : (
    card
  );
}
