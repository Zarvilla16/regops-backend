import { Request } from "express";
import { assertTrustedRequest, readCookie } from "./http-util";

const req = (headers: Record<string, string>) =>
  ({ headers: { ...headers }, header: (n: string) => headers[n.toLowerCase()] }) as unknown as Request;

describe("http-util", () => {
  it("reads a named cookie and decodes it", () => {
    expect(readCookie(req({ cookie: "a=1; regops_sid=abc%2Bdef; b=2" }), "regops_sid")).toBe("abc+def");
    expect(readCookie(req({ cookie: "a=1" }), "regops_sid")).toBeUndefined();
    expect(readCookie(req({}), "regops_sid")).toBeUndefined();
  });

  it("requires the custom header", () => {
    expect(() => assertTrustedRequest(req({}), ["https://app.test"])).toThrow();
    expect(() => assertTrustedRequest(req({ "x-requested-with": "regops" }), ["https://app.test"])).not.toThrow();
  });

  it("rejects an Origin that is not allowed, accepts one that is", () => {
    const base = { "x-requested-with": "regops" };
    expect(() => assertTrustedRequest(req({ ...base, origin: "https://evil.test" }), ["https://app.test"])).toThrow();
    expect(() => assertTrustedRequest(req({ ...base, origin: "https://app.test" }), ["https://app.test"])).not.toThrow();
  });
});