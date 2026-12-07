import { describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { fillPath } from "../src/json.js";
import { OPERATIONS, type Operation } from "../src/operations.js";
import { WRITES_DISABLED } from "../src/write-gate.js";
import {
  BEARER,
  DEVICE_UUID,
  bearerHeader,
  jsonFetch,
  jsonResponse,
  runtimeFor,
} from "./harness.js";
import { connectServer } from "./mcp.js";
import { readToolText } from "./result.js";

const TOOL_NAMES = [
  "scrutiny_collector",
  "scrutiny_devices",
  "scrutiny_health",
  "scrutiny_settings",
  "scrutiny_summary",
];
const WRITE_TOOLS = new Set(
  OPERATIONS.filter((operation) => operation.write).map((operation) => operation.tool),
);
const WRITES = OPERATIONS.filter((operation) => operation.write);

const SETTINGS = {
  theme: "dark",
  layout: "grid",
  dashboard_display: "all",
  dashboard_sort: "name",
  temperature_unit: "celsius",
  file_size_si_units: false,
  line_stroke: "smooth",
  powered_on_hours_unit: "hours",
  collector: { discard_sct_temp_history: false },
  metrics: {
    notify_level: 1,
    status_filter_attributes: 0,
    status_threshold: 1,
    repeat_notifications: false,
  },
};

const DEVICE = {
  scrutiny_uuid: DEVICE_UUID,
  wwn: "0x5000c500a1b2c3d4",
  device_name: "/dev/sda",
  model_name: "FAKE-WD40EFRX",
  serial_number: "FAKEWDDJ324KSO",
  device_protocol: "ATA",
  device_type: "sat",
  host_id: "testhost",
};

const SMART = {
  json_format_version: [1, 0],
  device: { name: "/dev/sda", protocol: "ATA", type: "sat" },
  model_name: "FAKE-WD40EFRX",
  serial_number: "FAKEWDDJ324KSO",
};

function requiredArgs(operation: Operation): Record<string, unknown> {
  const args: Record<string, unknown> = { action: operation.action };
  for (const field of [...operation.fields, ...operation.bodyFields]) {
    if (!field.required) continue;
    if (field.type === "devices") args[field.name] = [DEVICE];
    else if (field.type === "smart") args[field.name] = SMART;
    else if (field.type === "settings") args[field.name] = SETTINGS;
    else if (field.type === "uuid") args[field.name] = DEVICE_UUID;
    else if (field.type === "label") args[field.name] = "Bay 1";
    else if (field.name === "error") args[field.name] = "smartctl exited 2";
    else args[field.name] = "value";
  }
  return args;
}

function pathParamsOf(operation: Operation, args: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const name of operation.pathParams) params[name] = String(args[name]);
  return params;
}

async function withClient(
  fetchImpl: typeof fetch,
  extra: NodeJS.ProcessEnv,
  run: (client: Client) => Promise<void>,
): Promise<void> {
  const runtime = runtimeFor(fetchImpl, extra);
  const connected = await connectServer(runtime);
  try {
    await run(connected.client);
  } finally {
    await connected.close();
  }
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean; json: Record<string, unknown> | null }> {
  const result = readToolText(await client.callTool({ name, arguments: args }));
  expect(result.text).not.toContain(BEARER);
  expect(result.text).not.toContain(encodeURIComponent(BEARER));
  if (result.isError) return { ...result, json: null };
  return { ...result, json: JSON.parse(result.text) as Record<string, unknown> };
}

describe("scrutiny tools", () => {
  it("publishes every tool with confirm only on tools that write", async () => {
    const { fetchImpl } = jsonFetch(() => jsonResponse({ success: true }));
    await withClient(fetchImpl, {}, async (client) => {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual(TOOL_NAMES);
      for (const tool of listed.tools) {
        expect((tool.description ?? "").trim().length).toBeGreaterThan(40);
        const schema = JSON.stringify(tool.inputSchema);
        expect(schema).toContain("action");
        if (WRITE_TOOLS.has(tool.name)) expect(schema).toContain("confirm");
        else expect(schema).not.toContain("confirm");
      }
    });
  });

  it("reads summary and adds failing attributes on device details", async () => {
    const { fetchImpl, calls } = jsonFetch((captured) => {
      expect(captured.authorization).toBe(bearerHeader());
      expect(captured.url).not.toContain(BEARER);
      expect(captured.redirect).toBe("manual");
      if (captured.url.includes("/details")) {
        return jsonResponse({
          success: true,
          data: {
            device: { device_status: 1, model_name: "FAKE-WD40EFRX" },
            smart_results: [
              {
                date: "2026-12-07T00:00:00Z",
                attrs: {
                  "5": {
                    attribute_id: 5,
                    name: "Reallocated_Sector_Ct",
                    value: 1,
                    raw_value: 8,
                    when_failed: "now",
                    status: 1,
                    status_reason: "failing",
                  },
                  "194": { attribute_id: 194, value: 100, when_failed: "", status: 0 },
                },
              },
            ],
          },
        });
      }
      return jsonResponse({ success: true, data: { summary: {} } });
    });
    await withClient(fetchImpl, {}, async (client) => {
      const summary = await call(client, "scrutiny_summary", { action: "summary" });
      expect(summary.isError).toBe(false);
      expect(summary.json).toMatchObject({ success: true });
      const details = await call(client, "scrutiny_devices", {
        action: "details",
        scrutiny_uuid: DEVICE_UUID,
        duration_key: "week",
      });
      expect(details.isError).toBe(false);
      expect(details.json).toMatchObject({ device_failing: true });
      const failing = details.json?.["failing_attributes"];
      expect(Array.isArray(failing)).toBe(true);
      expect(failing).toHaveLength(1);
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toContain("duration_key=week");
    expect(calls[1]?.url).toContain(DEVICE_UUID);
  });

  it("rejects unknown fields, the string true, and fields from another action", async () => {
    const { fetchImpl, calls } = jsonFetch(() => jsonResponse({ success: true }));
    await withClient(fetchImpl, {}, async (client) => {
      const unknown = await call(client, "scrutiny_summary", { action: "summary", extra: 1 });
      expect(unknown.isError).toBe(true);
      expect(unknown.text.toLowerCase()).toMatch(/input|unrecognized key|invalid/);
      const foreign = await call(client, "scrutiny_devices", {
        action: "details",
        scrutiny_uuid: DEVICE_UUID,
        friendly_name: "nope",
      });
      expect(foreign.isError).toBe(true);
      expect(foreign.text).toContain("friendly_name");
      const confirm = await call(client, "scrutiny_devices", {
        action: "delete",
        scrutiny_uuid: DEVICE_UUID,
        confirm: "true",
      });
      expect(confirm.isError).toBe(true);
      expect(confirm.text.toLowerCase()).toMatch(/confirm|boolean|invalid/);
    });
    expect(calls).toHaveLength(0);
  });

  it("runs the full write gate matrix with zero HTTP on previews", async () => {
    for (const operation of WRITES) {
      const args = requiredArgs(operation);
      const cases: { env: string | undefined; confirm: unknown; expectWrite: boolean }[] = [
        { env: undefined, confirm: undefined, expectWrite: false },
        { env: undefined, confirm: false, expectWrite: false },
        { env: undefined, confirm: true, expectWrite: false },
        { env: "true", confirm: undefined, expectWrite: false },
        { env: "true", confirm: false, expectWrite: false },
        { env: "true", confirm: true, expectWrite: true },
        { env: "TRUE", confirm: true, expectWrite: false },
        { env: "1", confirm: true, expectWrite: false },
      ];
      for (const item of cases) {
        const extra: NodeJS.ProcessEnv = {};
        if (item.env === undefined) extra["SCRUTINY_ALLOW_WRITES"] = "";
        else extra["SCRUTINY_ALLOW_WRITES"] = item.env;
        const { fetchImpl, calls } = jsonFetch(() => jsonResponse({ success: true }));
        await withClient(fetchImpl, extra, async (client) => {
          const payload = { ...args };
          if (item.confirm !== undefined) payload["confirm"] = item.confirm;
          const result = await call(client, operation.tool, payload);
          expect(result.isError, `${operation.routeId} ${item.env} ${String(item.confirm)}`).toBe(
            false,
          );
          if (item.expectWrite) {
            expect(result.json).toMatchObject({ executed: true, dry_run: false, blocked: false });
            expect(calls).toHaveLength(1);
            expect(calls[0]?.method).toBe(operation.method);
            const filled = fillPath(operation.path, pathParamsOf(operation, args));
            expect(calls[0]?.url).toContain(`/${filled}`);
            expect(calls[0]?.authorization).toBe(bearerHeader());
          } else {
            expect(result.json).toMatchObject({ executed: false, dry_run: true });
            expect(calls).toHaveLength(0);
            if (item.confirm === true && item.env !== "true") {
              expect(result.json).toMatchObject({ blocked: true, reason: WRITES_DISABLED });
            }
          }
        });
      }
    }
  });

  it("does not echo a bearer token from an upstream 403", async () => {
    const { fetchImpl } = jsonFetch(() =>
      jsonResponse({ success: false, errors: [`denied ${BEARER}`] }, 403),
    );
    await withClient(fetchImpl, {}, async (client) => {
      const result = await call(client, "scrutiny_summary", { action: "summary" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("[forbidden]");
      expect(result.text).not.toContain(BEARER);
      expect(result.text).not.toContain(JSON.stringify(BEARER).slice(1, -1));
    });
  });
});
