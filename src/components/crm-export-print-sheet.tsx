"use client";

import { useEffect } from "react";

export type CrmExportPrintContent = {
  title: string;
  subtitle: string;
  headers: string[];
  rows: Array<Array<string | number>>;
};

export function CrmExportPrintSheet({
  content,
  onDone,
}: {
  content: CrmExportPrintContent | null;
  onDone: () => void;
}) {
  useEffect(() => {
    if (!content) return;
    document.documentElement.classList.add("crm-export-printing");
    const restore = () => {
      document.documentElement.classList.remove("crm-export-printing");
      onDone();
    };
    window.addEventListener("afterprint", restore, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", restore);
      document.documentElement.classList.remove("crm-export-printing");
    };
  }, [content, onDone]);

  if (!content) return null;
  return (
    <div className="crm-export-print-sheet" aria-hidden="true">
      <header>
        <h1>{content.title}</h1>
        <p>{content.subtitle}</p>
      </header>
      <table>
        <thead>
          <tr>{content.headers.map((header) => <th key={header}>{header}</th>)}</tr>
        </thead>
        <tbody>
          {content.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => <td key={cellIndex}>{String(cell ?? "")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
