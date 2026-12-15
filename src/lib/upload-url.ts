/**
 * 附件地址归属校验：必须严格位于本人上传目录下且只包含一个文件名。
 * 仅用 startsWith 会被 `/uploads/contracts/crm/{me}/../{other}/x.pdf` 绕过
 * （浏览器/请求库会先规范化 `..`，最终读取到他人附件）。
 */
export function isOwnedUploadUrl(value: unknown, ownerPrefix: string): boolean {
  if (typeof value !== "string") return false;
  if (!value.startsWith(ownerPrefix)) return false;
  const rest = value.slice(ownerPrefix.length);
  if (!rest || rest.includes("?") || rest.includes("#")) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return false;
  }
  if (!decoded || decoded === "." || decoded === "..") return false;
  if (/[\\/\0]/.test(decoded) || decoded.includes("..")) return false;
  return true;
}
