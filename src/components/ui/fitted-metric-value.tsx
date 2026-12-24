"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function FittedMetricValue({
  children,
  className = "",
  baseSize = 30,
  minimumSize = 15,
}: {
  children: ReactNode;
  className?: string;
  baseSize?: number;
  minimumSize?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const value = valueRef.current;
    if (!container || !value) return;

    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let fontSize = baseSize;
        value.style.fontSize = `${fontSize}px`;
        while (value.scrollWidth > container.clientWidth && fontSize > minimumSize) {
          fontSize = Math.max(minimumSize, fontSize - 1);
          value.style.fontSize = `${fontSize}px`;
        }
      });
    };

    fit();
    const resizeObserver = new ResizeObserver(fit);
    const mutationObserver = new MutationObserver(fit);
    resizeObserver.observe(container);
    mutationObserver.observe(value, { characterData: true, childList: true, subtree: true });

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [baseSize, minimumSize]);

  return (
    <div ref={containerRef} className="w-full min-w-0 overflow-hidden text-left">
      <span ref={valueRef} className={`inline-block max-w-full whitespace-nowrap text-left ${className}`}>
        {children}
      </span>
    </div>
  );
}
