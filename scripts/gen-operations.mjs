#!/usr/bin/env node
/**
 * Generate scrutiny.routes.json and src/operations.ts from spec/api-inventory.json.
 * Facts are method and path from AnalogJ/scrutiny v0.10.0 webapp/backend/pkg/web/server.go.
 *
 *   node scripts/gen-operations.mjs
 *   node scripts/gen-operations.mjs --check
 *   node scripts/gen-operations.mjs --source-root /path/to/scrutiny --check
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = join(root, "spec", "api-inventory.json");
const routesPath = join(root, "scrutiny.routes.json");
const outPath = join(root, "src", "operations.ts");
const PINNED_VERSION = "0.10.0";
const PINNED_LICENSE = "MIT";
const PINNED_COMMIT = "3ae9db201f5c51751d4b6779593f90144a128bf0";

const WRITE_GATE =
  "Requires confirm true and SCRUTINY_ALLOW_WRITES=true. Otherwise this is a dry-run preview and no HTTP write is sent.";

const str = (name, required = false) => ({ name, required, type: "string" });
const uuid = (name, required = false) => ({ name, required, type: "uuid" });
const duration = (name, required = false) => ({ name, required, type: "duration" });
const label = (name, required = false) => ({ name, required, type: "label" });

function read(tool, action, summary, extra = {}) {
  return {
    write: false,
    destructive: false,
    tool,
    action,
    summary,
    path: extra.path ?? [],
    query: extra.query ?? [],
    body: extra.body ?? [],
  };
}

function write(tool, action, summary, extra = {}) {
  return {
    write: true,
    destructive: extra.destructive === true,
    tool,
    action,
    summary,
    warning: extra.warning ?? `${summary} ${WRITE_GATE}`,
    path: extra.path ?? [],
    query: extra.query ?? [],
    body: extra.body ?? [],
  };
}

const DEVICE = [uuid("scrutiny_uuid", true)];

/** @type {Record<string, object>} */
const MAP = {
  "GET /api/health": read(
    "scrutiny_health",
    "check",
    "Check sqlite and InfluxDB. Scrutiny returns success true when both respond.",
  ),
  "POST /api/health/notify": write(
    "scrutiny_health",
    "notify",
    "Send the configured test notification. With no notify urls, Scrutiny returns success false and an errors list.",
  ),
  "POST /api/devices/register": write(
    "scrutiny_collector",
    "register",
    "Register collector devices. The body is sent as {data: devices}. A device without a scrutiny UUID is skipped by Scrutiny.",
    {
      body: [{ name: "devices", required: true, type: "devices" }],
    },
  ),
  "GET /api/summary": read(
    "scrutiny_summary",
    "summary",
    "Read the dashboard device summary, including device status and the latest SMART temperature and power-on hours.",
  ),
  "GET /api/summary/temp": read(
    "scrutiny_summary",
    "temperature",
    "Read temperature history for every device. duration_key defaults to week in Scrutiny. Allowed values are day, week, month, year, and forever.",
    { query: [duration("duration_key")] },
  ),
  "POST /api/collector/error": write(
    "scrutiny_collector",
    "report_error",
    "Report that the collector could not gather data. Scrutiny may send a notification when on_smartctl_error is enabled.",
    {
      body: [
        str("error", true),
        str("host_id"),
        str("device_name"),
        str("device_type"),
        uuid("scrutiny_uuid"),
      ],
    },
  ),
  "POST /api/device/{scrutiny_uuid}/smart": write(
    "scrutiny_collector",
    "upload_smart",
    "Upload one smartctl JSON document for a registered device. Extra smartctl keys are forwarded. This updates device identity, SMART history, temperature, and device status, and it may notify.",
    {
      path: DEVICE,
      body: [{ name: "smart", required: true, type: "smart" }],
    },
  ),
  "GET /api/device/{scrutiny_uuid}/details": read(
    "scrutiny_devices",
    "details",
    "Read one device, SMART history for duration_key (Scrutiny defaults to forever), and metadata. The connector adds failing_attributes for attributes that are failing now or have a failed status bit.",
    { path: DEVICE, query: [duration("duration_key")] },
  ),
  "POST /api/device/{scrutiny_uuid}/archive": write(
    "scrutiny_devices",
    "archive",
    "Archive a device so the dashboard can hide it. The row stays in sqlite.",
    { path: DEVICE },
  ),
  "POST /api/device/{scrutiny_uuid}/unarchive": write(
    "scrutiny_devices",
    "unarchive",
    "Return an archived device to the active dashboard list.",
    { path: DEVICE },
  ),
  "POST /api/device/{scrutiny_uuid}/friendly_name": write(
    "scrutiny_devices",
    "friendly_name",
    "Set the stored friendly name. An empty string clears it. An unknown device is HTTP 404.",
    { path: DEVICE, body: [label("friendly_name", true)] },
  ),
  "DELETE /api/device/{scrutiny_uuid}": write(
    "scrutiny_devices",
    "delete",
    "Delete a device row. SMART history in InfluxDB is not removed by this route.",
    { destructive: true, path: DEVICE },
  ),
  "GET /api/settings": read(
    "scrutiny_settings",
    "get",
    "Read UI settings stored in sqlite (theme, layout, temperature unit, collector and metrics flags).",
  ),
  "POST /api/settings": write(
    "scrutiny_settings",
    "save",
    "Replace the stored settings object. Scrutiny decodes the JSON into the settings struct, so omitted fields are saved as zero values.",
    { body: [{ name: "settings", required: true, type: "settings" }] },
  ),
};

/** @type {Record<string, string>} */
const EXCLUDE = {
  "POST /api/device/{scrutiny_uuid}/selftest":
    "UploadDeviceSelfTests is an empty handler. The route is registered and writes nothing, so it is not a tool.",
  "GET /web/*filepath":
    "Frontend static files from Gin StaticFS. The dashboard HTML, JavaScript, and CSS are not an API.",
  "HEAD /web/*filepath":
    "HEAD for the same frontend static tree. Gin StaticFS registers GET and HEAD.",
  "GET /": "Redirects the base URL to /web. It is the dashboard entry, not a JSON API.",
  "ANY /*":
    "Gin NoRoute serves the frontend index.html for unknown paths, including unknown /api paths. It is not a JSON 404.",
};

function treeHash(files, routes) {
  const lines = [
    ...files.map((file) => `${file.path} ${file.sha256}`),
    ...routes.map((route) => `${route.method} ${route.path} ${route.operationId}`),
  ];
  return createHash("sha256")
    .update(`${lines.join("\n")}\n`)
    .digest("hex");
}

function loadInventory() {
  const inventory = JSON.parse(readFileSync(specPath, "utf8"));
  if (inventory.version !== PINNED_VERSION) {
    throw new Error(`Inventory version ${inventory.version} != ${PINNED_VERSION}`);
  }
  if (inventory.license !== PINNED_LICENSE) {
    throw new Error(`Inventory license ${inventory.license} != ${PINNED_LICENSE}`);
  }
  if (inventory.commit !== PINNED_COMMIT) {
    throw new Error(`Inventory commit ${inventory.commit} != ${PINNED_COMMIT}`);
  }
  const hashed = treeHash(inventory.files, inventory.routes);
  if (inventory.routeTreeSha256 !== hashed) {
    throw new Error(
      `routeTreeSha256 mismatch. Inventory has ${inventory.routeTreeSha256}, computed ${hashed}.`,
    );
  }
  if (inventory.files[0]?.sha256 !== inventory.sourceSha256) {
    throw new Error("sourceSha256 does not match the pinned server.go hash.");
  }
  return inventory;
}

function verifySource(inventory, sourceRoot) {
  for (const file of inventory.files) {
    const bytes = readFileSync(join(sourceRoot, file.path));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.sha256) throw new Error(`sha256 mismatch for ${file.path}`);
  }
}

function buildRow(operation, mapped) {
  const path = mapped.path ?? [];
  const query = mapped.query ?? [];
  const body = mapped.body ?? [];
  const fields = [
    ...path.map((field) => ({ ...field, in: "path" })),
    ...query.map((field) => ({ ...field, in: "query" })),
  ];
  return {
    method: operation.method,
    path: operation.path,
    routeId: operation.operationId,
    operationId: operation.operationId,
    tool: mapped.tool,
    action: mapped.action,
    write: mapped.write,
    destructive: mapped.destructive,
    kind: "json",
    summary: mapped.summary,
    pathParams: path.map((field) => field.name),
    queryParams: query.map((field) => field.name),
    fields,
    bodyFields: body.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required,
    })),
    warnings: mapped.warning === undefined ? [] : [mapped.warning],
  };
}

function planOperations(operations) {
  for (const key of Object.keys(MAP)) {
    if (!operations.some((item) => `${item.method} ${item.path}` === key)) {
      throw new Error(`Mapped route is not in the inventory: ${key}`);
    }
  }
  const rows = [];
  const exclusions = [];
  const pairs = new Set();
  const missing = [];
  for (const operation of operations) {
    const key = `${operation.method} ${operation.path}`;
    const mapped = MAP[key];
    if (mapped !== undefined) {
      if (!/^scrutiny_[a-z0-9_]+$/.test(mapped.tool)) {
        throw new Error(`Bad tool name ${mapped.tool}`);
      }
      const pair = `${mapped.tool}:${mapped.action}`;
      if (pairs.has(pair)) throw new Error(`Duplicate tool action ${pair}`);
      pairs.add(pair);
      rows.push(buildRow(operation, mapped));
      continue;
    }
    const reason = EXCLUDE[key];
    if (reason === undefined) {
      missing.push(key);
      continue;
    }
    if (reason.length < 20) throw new Error(`Exclusion reason too short for ${key}`);
    exclusions.push({
      method: operation.method,
      path: operation.path,
      routeId: operation.operationId,
      operationId: operation.operationId,
      reason,
    });
  }
  if (missing.length > 0) {
    throw new Error(`Unmapped Scrutiny operations (map or exclude each): ${missing.join(", ")}`);
  }
  return { rows, exclusions };
}

function tsString(value) {
  return JSON.stringify(value);
}

function emitObjectList(items, indent) {
  if (items.length === 0) return "[]";
  if (items.length === 1) return `[${items[0]}]`;
  const inner = indent + "  ";
  return `[\n${items.map((item) => `${inner}${item}`).join(",\n")},\n${indent}]`;
}

function emitFields(fields, withIn, indent) {
  const items = fields.map((field) => {
    const loc = withIn && field.in !== undefined ? `, in: ${tsString(field.in)}` : "";
    return `{ name: ${tsString(field.name)}, type: ${tsString(field.type)}, required: ${field.required}${loc} }`;
  });
  return emitObjectList(items, indent);
}

function emitRow(row) {
  const warningItems = row.warnings.map((item) => tsString(item));
  const oneLineWarnings = `[${warningItems.join(", ")}]`;
  const warnings =
    warningItems.length === 0
      ? "[]"
      : oneLineWarnings.length <= 80
        ? oneLineWarnings
        : `[\n      ${warningItems.join(",\n      ")},\n    ]`;
  return `  row(${tsString(row.method)}, ${tsString(row.path)}, ${tsString(row.tool)}, {
    action: ${tsString(row.action)},
    routeId: ${tsString(row.routeId)},
    operationId: ${tsString(row.operationId)},
    write: ${row.write},
    destructive: ${row.destructive},
    kind: ${tsString(row.kind)},
    summary: ${tsString(row.summary)},
    pathParams: [${row.pathParams.map((name) => tsString(name)).join(", ")}],
    queryParams: [${row.queryParams.map((name) => tsString(name)).join(", ")}],
    fields: ${emitFields(row.fields, true, "    ")},
    bodyFields: ${emitFields(row.bodyFields, false, "    ")},
    warnings: ${warnings},
  })`;
}

function emitExclusions(exclusions) {
  if (exclusions.length === 0) return "";
  return exclusions
    .map(
      (row) => `  {
    method: ${tsString(row.method)},
    path: ${tsString(row.path)},
    routeId: ${tsString(row.routeId)},
    operationId: ${tsString(row.operationId)},
    reason:
      ${tsString(row.reason)},
  }`,
    )
    .join(",\n");
}

function emitOperations(rows, exclusions) {
  return `/** Generated by scripts/gen-operations.mjs from AnalogJ/scrutiny 0.10.0 spec/api-inventory.json. Do not edit by hand. */

import { ConnectorError } from "./errors.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "ANY";
export type ResponseKind = "json";

export interface FieldSchema {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly in?: "path" | "query";
}

export interface Operation {
  readonly method: HttpMethod;
  readonly path: string;
  readonly routeId: string;
  readonly tool: string;
  readonly action: string;
  readonly operationId: string;
  readonly write: boolean;
  readonly destructive: boolean;
  readonly kind: ResponseKind;
  readonly summary: string;
  readonly pathParams: readonly string[];
  readonly queryParams: readonly string[];
  readonly fields: readonly FieldSchema[];
  readonly bodyFields: readonly FieldSchema[];
  readonly warnings: readonly string[];
}

export interface ExcludedOperation {
  readonly method: HttpMethod;
  readonly path: string;
  readonly routeId: string;
  readonly operationId: string;
  readonly reason: string;
}

function row(
  method: HttpMethod,
  path: string,
  tool: string,
  options: {
    action: string;
    routeId: string;
    operationId: string;
    write: boolean;
    destructive: boolean;
    kind: ResponseKind;
    summary: string;
    pathParams: readonly string[];
    queryParams: readonly string[];
    fields: readonly FieldSchema[];
    bodyFields: readonly FieldSchema[];
    warnings: readonly string[];
  },
): Operation {
  return {
    method,
    path,
    tool,
    action: options.action,
    routeId: options.routeId,
    operationId: options.operationId,
    write: options.write,
    destructive: options.destructive,
    kind: options.kind,
    summary: options.summary,
    pathParams: options.pathParams,
    queryParams: options.queryParams,
    fields: options.fields,
    bodyFields: options.bodyFields,
    warnings: options.warnings,
  };
}

export const SOURCE_VERSION = ${tsString(PINNED_VERSION)};
export const SOURCE_COMMIT = ${tsString(PINNED_COMMIT)};

export const OPERATIONS: readonly Operation[] = [
${rows.map((item) => emitRow(item)).join(",\n")},
];

export const EXCLUSIONS: readonly ExcludedOperation[] = [
${emitExclusions(exclusions)},
];

export function toolNames(): string[] {
  return [...new Set(OPERATIONS.map((operation) => operation.tool))].sort();
}

export function operationsForTool(name: string): Operation[] {
  return OPERATIONS.filter((operation) => operation.tool === name);
}

export function requireOp(tool: string, action: string): Operation {
  const found = OPERATIONS.find(
    (operation) => operation.tool === tool && operation.action === action,
  );
  if (found === undefined) {
    throw new ConnectorError("input", \`Unknown Scrutiny operation \${tool} \${action}.\`);
  }
  return found;
}
`;
}

function catalog(inventory, plan) {
  return {
    source: {
      project: inventory.project,
      version: inventory.version,
      license: inventory.license,
      commit: inventory.commit,
      tag: inventory.tag,
      tagObject: inventory.tagObject,
      root: inventory.root,
      sourceSha256: inventory.sourceSha256,
      routeTreeSha256: inventory.routeTreeSha256,
      files: inventory.files,
    },
    operations: inventory.routes.map((operation) => {
      const row = plan.rows.find((item) => item.routeId === operation.operationId);
      const excluded = plan.exclusions.find((item) => item.operationId === operation.operationId);
      if (row !== undefined) {
        return {
          method: operation.method,
          path: operation.path,
          operationId: operation.operationId,
          sourceFile: operation.sourceFile,
          exclude: false,
          tool: row.tool,
          action: row.action,
          write: row.write,
          destructive: row.destructive,
          summary: row.summary,
        };
      }
      if (excluded !== undefined) {
        return {
          method: operation.method,
          path: operation.path,
          operationId: operation.operationId,
          sourceFile: operation.sourceFile,
          exclude: true,
          reason: excluded.reason,
        };
      }
      throw new Error(`Missing plan for ${operation.operationId}`);
    }),
  };
}

function readFlag(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
  return value;
}

function formatText(text, filepath) {
  const bin = join(root, "node_modules", "prettier", "bin", "prettier.cjs");
  const result = spawnSync(process.execPath, [bin, "--stdin-filepath", filepath], {
    input: text,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || "prettier failed");
  }
  return result.stdout;
}

function main() {
  const check = process.argv.includes("--check");
  const sourceRoot = readFlag("--source-root");
  const inventory = loadInventory();
  if (sourceRoot !== undefined) verifySource(inventory, sourceRoot);
  const plan = planOperations(inventory.routes);
  const operationsText = formatText(emitOperations(plan.rows, plan.exclusions), outPath);
  const catalogJson = formatText(
    `${JSON.stringify(catalog(inventory, plan), null, 2)}\n`,
    routesPath,
  );
  const summary = `${plan.rows.length} mapped routes, ${plan.exclusions.length} excluded routes, ${plan.rows.length} registry actions\n`;
  if (check) {
    const currentOps = readFileSync(outPath, "utf8");
    const currentRoutes = readFileSync(routesPath, "utf8");
    if (currentOps !== operationsText || currentRoutes !== catalogJson) {
      throw new Error(
        "Generated operations are stale. Run node scripts/gen-operations.mjs and commit the result.",
      );
    }
    process.stderr.write(summary);
    return;
  }
  writeFileSync(outPath, operationsText);
  writeFileSync(routesPath, catalogJson);
  process.stderr.write(summary);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "generator failed";
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
