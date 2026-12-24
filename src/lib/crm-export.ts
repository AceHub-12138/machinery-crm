export type CrmExportFormat = "excel" | "pdf";

export function crmExportFilename(name: string, extension: string, now = new Date()) {
  const datePart = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("");
  const timePart = [String(now.getHours()).padStart(2, "0"), String(now.getMinutes()).padStart(2, "0")].join("");
  return `${name}_${datePart}_${timePart}.${extension}`;
}

export async function downloadCrmExcel(input: {
  filename: string;
  sheetName: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}) {
  const XLSX = await import("xlsx");
  const sheet = XLSX.utils.aoa_to_sheet([input.headers, ...input.rows]);
  sheet["!cols"] = input.headers.map((header, index) => {
    const longestCell = input.rows.reduce((max, row) => Math.max(max, String(row[index] ?? "").length), header.length);
    return { wch: Math.min(36, Math.max(12, longestCell + 2)) };
  });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, input.sheetName);
  XLSX.writeFile(workbook, input.filename);
}

export function exportDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("zh-CN");
}
