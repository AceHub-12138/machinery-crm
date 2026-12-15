import { describe, expect, it } from "vitest";
import { isOwnedUploadUrl } from "@/lib/upload-url";

const PREFIX = "/uploads/contracts/crm/user-1/";

describe("isOwnedUploadUrl", () => {
  it("本人目录下的普通文件名通过", () => {
    expect(isOwnedUploadUrl(`${PREFIX}uuid_合同.pdf`, PREFIX)).toBe(true);
  });

  it("拒绝路径穿越与编码穿越", () => {
    expect(isOwnedUploadUrl(`${PREFIX}../user-2/secret.pdf`, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(`${PREFIX}%2e%2e%2fuser-2%2fsecret.pdf`, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(`${PREFIX}..%5cuser-2%5csecret.pdf`, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(`${PREFIX}sub/file.pdf`, PREFIX)).toBe(false);
  });

  it("拒绝他人目录、空值与带查询串地址", () => {
    expect(isOwnedUploadUrl("/uploads/contracts/crm/user-2/a.pdf", PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(`${PREFIX}`, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(`${PREFIX}a.pdf?x=1`, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(null, PREFIX)).toBe(false);
    expect(isOwnedUploadUrl(undefined, PREFIX)).toBe(false);
  });
});
