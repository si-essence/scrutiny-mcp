#!/usr/bin/env node
/**
 * Live check against loopback Scrutiny v0.10.0 behind a labelled bearer proxy.
 * Spawns dist/index.js over stdio. Unsets DATABASE_URL. Does not print secrets.
 * HTTP 422 and 429 are not produced by Scrutiny 0.10.0. Those codes are unit-tested.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

delete process.env["DATABASE_URL"];

const root = fileURLToPath(new URL("..", import.meta.url));
const baseUrl = process.env["SCRUTINY_URL"] ?? "";
const directUrl = process.env["SCRUTINY_DIRECT_URL"] ?? "";
const tokenFile = process.env["SCRUTINY_BEARER_TOKEN_FILE"] ?? "";
const DEVICE_A = "868cc06a-61bb-500c-ac97-512763c9ff1c";
const DEVICE_B = "9091c910-69fd-5e8d-b3f0-48544038d477";
const UNKNOWN = "11111111-1111-4111-8111-111111111111";

function readToken() {
  if (tokenFile.length === 0) return "";
  try {
    return readFileSync(tokenFile, "utf8").trim();
  } catch {
    return "";
  }
}

const token = readToken();
const secrets = [token].filter((value) => value.length >= 8);

function redact(text) {
  let out = String(text);
  for (const secret of secrets) {
    out = out.split(secret).join("[redacted]");
    out = out.split(encodeURIComponent(secret)).join("[redacted]");
    out = out.split(Buffer.from(secret).toString("base64")).join("[redacted]");
  }
  out = out.replace(/(authorization:\s*)\S+/gi, "$1[redacted]");
  out = out.replace(/(bearer\s+)\S+/gi, "$1[redacted]");
  return out;
}

function clip(text) {
  let shortened = redact(text).replace(/\s+/g, " ").trim();
  if (shortened.length > 240) shortened = `${shortened.slice(0, 237)}...`;
  return shortened;
}

const writeLine = console.log.bind(console);
console.log = (line) => writeLine(redact(String(line)));
console.error = (line) => writeLine(redact(String(line)));

let failed = 0;
let passed = 0;
/** @type {string[]} */
const rows = [];
/** @type {number[]} */
const realStatuses = [];

function record(name, ok, detail) {
  if (ok) passed += 1;
  else failed += 1;
  rows.push(`${ok ? "PASS" : "FAIL"}  ${name}  ${clip(detail)}`);
}

function assertNoSecret(text) {
  for (const secret of secrets) {
    if (secret.length >= 8 && text.includes(secret)) {
      throw new Error("secret leaked into tool output");
    }
  }
}

async function raw(url, init) {
  const response = await fetch(url, { redirect: "manual", ...init });
  realStatuses.push(response.status);
  const proxy = response.headers.get("x-scrutiny-auth-proxy");
  await response.arrayBuffer();
  return { status: response.status, proxy };
}

async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content;
  const block = Array.isArray(content) ? content[0] : undefined;
  const text = block && typeof block === "object" && "text" in block ? String(block.text) : "";
  assertNoSecret(text);
  const isError = result.isError === true;
  let json = null;
  if (!isError && text.length > 0) json = JSON.parse(text);
  return { text, isError, json };
}

function authHeaders(bearer) {
  return { authorization: `Bearer ${bearer}`, accept: "application/json" };
}

if (!baseUrl.startsWith("http://127.0.0.1:") && !baseUrl.startsWith("http://localhost:")) {
  record("loopback", false, "SCRUTINY_URL must be an http loopback origin");
  console.log(rows.join("\n"));
  process.exit(1);
}
if (token.length < 16) {
  record("token-file", false, "SCRUTINY_BEARER_TOKEN_FILE is missing");
  console.log(rows.join("\n"));
  process.exit(1);
}

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/index.js"],
  cwd: root,
  env: {
    ...process.env,
    SCRUTINY_URL: baseUrl,
    SCRUTINY_BEARER_TOKEN_FILE: tokenFile,
    SCRUTINY_BEARER_TOKEN: "",
    SCRUTINY_ALLOW_WRITES: "true",
    SCRUTINY_PER_MINUTE: process.env["SCRUTINY_PER_MINUTE"] ?? "600",
    SCRUTINY_CACHE_TTL_SEC: "0",
    DATABASE_URL: "",
  },
});
const client = new Client({ name: "scrutiny-live-check", version: "0" });
await client.connect(transport);

try {
  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name).sort();
  record(
    "tools",
    names.join(",") ===
      "scrutiny_collector,scrutiny_devices,scrutiny_health,scrutiny_settings,scrutiny_summary",
    names.join(","),
  );

  const healthDirect = await raw(`${directUrl || baseUrl}/api/health`);
  record(
    "real-health-direct",
    directUrl.length > 0 && healthDirect.status === 200 && healthDirect.proxy === null,
    `status ${healthDirect.status} proxy ${healthDirect.proxy ?? "none"}`,
  );

  const missing = await raw(`${baseUrl}/api/health`);
  record(
    "real-401-proxy",
    missing.status === 401 && missing.proxy === "loopback-bearer-not-scrutiny",
    `status ${missing.status} labelled ${missing.proxy ?? "none"}`,
  );
  const wrong = await raw(`${baseUrl}/api/health`, {
    headers: authHeaders("wrong-bearer-token-000099"),
  });
  record(
    "real-403-proxy",
    wrong.status === 403 && wrong.proxy === "loopback-bearer-not-scrutiny",
    `status ${wrong.status} labelled ${wrong.proxy ?? "none"}`,
  );
  const ok = await raw(`${baseUrl}/api/health`, { headers: authHeaders(token) });
  record(
    "real-200-via-proxy",
    ok.status === 200 && ok.proxy === "loopback-bearer-not-scrutiny",
    `status ${ok.status}`,
  );
  const missingDevice = await raw(`${baseUrl}/api/device/${UNKNOWN}/friendly_name`, {
    method: "POST",
    headers: { ...authHeaders(token), "content-type": "application/json" },
    body: JSON.stringify({ friendly_name: "nobody" }),
  });
  record("real-404-scrutiny", missingDevice.status === 404, `status ${missingDevice.status}`);

  const summary = await call(client, "scrutiny_summary", { action: "summary" });
  const summaryText = JSON.stringify(summary.json ?? {});
  record(
    "summary",
    summary.isError === false &&
      summaryText.includes("FAKE-WD40EFRX") &&
      summaryText.includes(DEVICE_A),
    summary.isError ? summary.text : "two seeded devices",
  );

  const temp = await call(client, "scrutiny_summary", {
    action: "temperature",
    duration_key: "week",
  });
  record(
    "temperature",
    temp.isError === false && JSON.stringify(temp.json).includes("temp_history"),
    temp.isError ? temp.text : "temp_history present",
  );

  const details = await call(client, "scrutiny_devices", {
    action: "details",
    scrutiny_uuid: DEVICE_A,
    duration_key: "forever",
  });
  const failing = details.json?.["failing_attributes"];
  record(
    "details-failing",
    details.isError === false &&
      details.json?.["device_failing"] === true &&
      Array.isArray(failing) &&
      failing.length >= 1,
    details.isError ? details.text : `failing ${Array.isArray(failing) ? failing.length : 0}`,
  );

  const settings = await call(client, "scrutiny_settings", { action: "get" });
  const stored = settings.json?.["settings"];
  record(
    "settings-get",
    settings.isError === false && stored !== null && typeof stored === "object",
    settings.isError ? settings.text : "settings object",
  );

  const preview = await call(client, "scrutiny_devices", {
    action: "friendly_name",
    scrutiny_uuid: DEVICE_A,
    friendly_name: "Preview Must Not Stick",
    confirm: false,
  });
  record(
    "preview-friendly-name",
    preview.isError === false &&
      preview.json?.["dry_run"] === true &&
      preview.json?.["executed"] === false,
    preview.isError ? preview.text : "dry_run",
  );
  const afterPreview = await call(client, "scrutiny_devices", {
    action: "details",
    scrutiny_uuid: DEVICE_A,
  });
  const nameAfter = afterPreview.json?.["data"]?.["device"]?.["friendly_name"];
  record(
    "preview-sent-nothing",
    nameAfter !== "Preview Must Not Stick",
    `friendly_name ${String(nameAfter)}`,
  );

  const renamed = await call(client, "scrutiny_devices", {
    action: "friendly_name",
    scrutiny_uuid: DEVICE_A,
    friendly_name: "Live Bay",
    confirm: true,
  });
  record(
    "write-friendly-name",
    renamed.isError === false && renamed.json?.["executed"] === true,
    renamed.isError ? renamed.text : "executed",
  );

  const saved = await call(client, "scrutiny_settings", {
    action: "save",
    settings: stored,
    confirm: true,
  });
  record(
    "write-settings",
    saved.isError === false && saved.json?.["executed"] === true,
    saved.isError ? saved.text : "executed",
  );

  const archived = await call(client, "scrutiny_devices", {
    action: "archive",
    scrutiny_uuid: DEVICE_A,
    confirm: true,
  });
  const unarchived = await call(client, "scrutiny_devices", {
    action: "unarchive",
    scrutiny_uuid: DEVICE_A,
    confirm: true,
  });
  record(
    "write-archive",
    archived.isError === false &&
      archived.json?.["executed"] === true &&
      unarchived.isError === false &&
      unarchived.json?.["executed"] === true,
    `archive ${archived.isError} unarchive ${unarchived.isError}`,
  );

  const smart = JSON.parse(
    readFileSync(new URL("./fixtures/smartctl-ata.json", import.meta.url), "utf8"),
  );
  smart.local_time.time_t = Math.floor(Date.now() / 1000);
  const uploaded = await call(client, "scrutiny_collector", {
    action: "upload_smart",
    scrutiny_uuid: DEVICE_A,
    smart,
    confirm: true,
  });
  record(
    "write-upload-smart",
    uploaded.isError === false && uploaded.json?.["executed"] === true,
    uploaded.isError ? uploaded.text : "executed",
  );

  const removed = await call(client, "scrutiny_devices", {
    action: "delete",
    scrutiny_uuid: DEVICE_B,
    confirm: true,
  });
  record(
    "write-delete",
    removed.isError === false && removed.json?.["executed"] === true,
    removed.isError ? removed.text : "executed",
  );

  const notify = await call(client, "scrutiny_health", { action: "notify", confirm: true });
  const notifyOk =
    notify.isError === true
      ? notify.text.includes("success=false") || notify.text.includes("[upstream]")
      : notify.json?.["executed"] === true;
  record("write-notify", notifyOk, notify.isError ? notify.text : "executed");

  const blocked = await call(client, "scrutiny_health", { action: "check" });
  record(
    "health-check",
    blocked.isError === false && blocked.json?.["success"] === true,
    blocked.isError ? blocked.text : "success",
  );
} catch (error) {
  record("exception", false, error instanceof Error ? error.message : "failed");
} finally {
  await client.close();
  await transport.close();
}

record(
  "status-codes",
  realStatuses.includes(200) &&
    realStatuses.includes(401) &&
    realStatuses.includes(403) &&
    realStatuses.includes(404),
  `real ${[...new Set(realStatuses)].sort((a, b) => a - b).join(",")}; 422 and 429 not emitted live`,
);

console.log(rows.join("\n"));
console.log(`passed ${passed} failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
