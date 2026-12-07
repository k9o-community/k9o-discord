import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

const PKG = join(import.meta.dir, "..");

// No code writes any table, so none is declared.
describe("discord persists nothing: no table was ever written by src", () => {
  test("declares no schema and no personal_data", () => {
    expect((manifest as Record<string, unknown>)["schema"]).toBeUndefined();
    expect((manifest as Record<string, unknown>)["personal_data"]).toBeUndefined();
  });

  test("no migrations directory", () => {
    expect(existsSync(join(PKG, "migrations"))).toBe(false);
  });

  test("no tables grant, and no src file reaches the tables client", () => {
    expect(manifest.permissions.some((p) => p.domain === "tables")).toBe(false);
    for (const f of readdirSync(join(PKG, "src")).filter((x) => x.endsWith(".ts"))) {
      expect({ f, tables: /\.tables\b|k9o\.tables/.test(readFileSync(join(PKG, "src", f), "utf8")) }).toEqual({ f, tables: false });
    }
  });

  test("runtime_api carries no prefix", () => {
    expect((manifest.surfaces as { runtime_api?: Record<string, unknown> }).runtime_api?.["prefix"]).toBeUndefined();
  });
});
