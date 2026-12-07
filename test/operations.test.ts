import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EXCLUSIONS,
  OPERATIONS,
  SOURCE_COMMIT,
  SOURCE_VERSION,
  toolNames,
} from "../src/operations.js";

interface InventoryFile {
  path: string;
  sha256: string;
}

interface InventoryRoute {
  method: string;
  path: string;
  operationId: string;
}

interface Inventory {
  project: string;
  version: string;
  license: string;
  commit: string;
  sourceSha256: string;
  routeTreeSha256: string;
  files: InventoryFile[];
  routes: InventoryRoute[];
}

function loadInventory(): Inventory {
  return JSON.parse(
    readFileSync(new URL("../spec/api-inventory.json", import.meta.url), "utf8"),
  ) as Inventory;
}

function treeHash(files: InventoryFile[], routes: InventoryRoute[]): string {
  const lines = [
    ...files.map((file) => `${file.path} ${file.sha256}`),
    ...routes.map((route) => `${route.method} ${route.path} ${route.operationId}`),
  ];
  return createHash("sha256")
    .update(`${lines.join("\n")}\n`)
    .digest("hex");
}

describe("Scrutiny inventory", () => {
  const inventory = loadInventory();

  it("pins AnalogJ/scrutiny 0.10.0 MIT and a self-consistent route tree", () => {
    expect(inventory.project).toBe("AnalogJ/scrutiny");
    expect(inventory.version).toBe("0.10.0");
    expect(inventory.license).toBe("MIT");
    expect(inventory.commit).toBe("3ae9db201f5c51751d4b6779593f90144a128bf0");
    expect(SOURCE_VERSION).toBe("0.10.0");
    expect(SOURCE_COMMIT).toBe(inventory.commit);
    expect(inventory.routeTreeSha256).toBe(treeHash(inventory.files, inventory.routes));
    expect(inventory.routes).toHaveLength(19);
    expect(OPERATIONS).toHaveLength(14);
    expect(EXCLUSIONS).toHaveLength(5);
  });

  it("maps or excludes every inventory route exactly once", () => {
    const mapped = new Set(OPERATIONS.map((row) => `${row.method} ${row.path}`));
    const excluded = new Set(EXCLUSIONS.map((row) => `${row.method} ${row.path}`));
    for (const route of inventory.routes) {
      const key = `${route.method} ${route.path}`;
      const inMap = mapped.has(key);
      const inEx = excluded.has(key);
      expect(inMap || inEx, key).toBe(true);
      expect(inMap && inEx, key).toBe(false);
    }
    expect(mapped.size + excluded.size).toBe(inventory.routes.length);
  });

  it("publishes five tools and gates every write", () => {
    expect(toolNames()).toEqual([
      "scrutiny_collector",
      "scrutiny_devices",
      "scrutiny_health",
      "scrutiny_settings",
      "scrutiny_summary",
    ]);
    for (const operation of OPERATIONS) {
      if (!operation.write) continue;
      expect(operation.warnings.join(" ")).toContain("SCRUTINY_ALLOW_WRITES=true");
      expect(operation.warnings.join(" ")).toContain("confirm");
    }
    expect(OPERATIONS.filter((operation) => operation.write)).toHaveLength(9);
    expect(
      OPERATIONS.filter((operation) => operation.destructive).map((operation) => operation.action),
    ).toEqual(["delete"]);
  });
});
