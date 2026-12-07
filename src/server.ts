import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toolDescription, toolName } from "./brand.js";
import { CONNECTOR_NAME, CONNECTOR_TITLE, CONNECTOR_VERSION } from "./constants.js";
import {
  collectorInput,
  devicesInput,
  healthInput,
  settingsInput,
  summaryInput,
} from "./fields.js";
import {
  handleCollector,
  handleDevices,
  handleHealth,
  handleSettings,
  handleSummary,
} from "./handlers.js";
import { operationsForTool } from "./operations.js";
import type { Runtime } from "./runtime.js";
import {
  READ_ONLY_REMOTE,
  WRITE_DESTRUCTIVE,
  registerConnectorTool,
  type ToolAnnotations,
  type ToolContext,
} from "./tools.js";

const WRITE_REMOTE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
  idempotentHint: false,
};

export function createServer(runtime: Runtime): McpServer {
  const server = new McpServer({
    name: CONNECTOR_NAME,
    title: CONNECTOR_TITLE,
    version: CONNECTOR_VERSION,
  });
  const ctx: ToolContext = { secrets: runtime.secrets, logger: runtime.logger };

  registerConnectorTool(
    server,
    {
      name: toolName("scrutiny_summary"),
      description: toolDescription(
        "Read the Scrutiny dashboard summary and per-device temperature history. duration_key for temperature is day, week, month, year, or forever. The summary default in Scrutiny is the latest point. Temperature history defaults to week when duration_key is omitted. Reads only.",
      ),
      inputSchema: summaryInput,
      annotations: annotationsFor("scrutiny_summary"),
      handler: (args) => handleSummary(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("scrutiny_devices"),
      description: toolDescription(
        "Read one device, its SMART history, and a failing_attributes list (status bits FailedSmart or FailedScrutiny, or when_failed now). duration_key defaults to forever in Scrutiny. Archive, unarchive, friendly name, and delete run only when confirm is true and SCRUTINY_ALLOW_WRITES=true. Otherwise the tool returns a dry-run and sends nothing.",
      ),
      inputSchema: devicesInput,
      annotations: annotationsFor("scrutiny_devices"),
      handler: (args) => handleDevices(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("scrutiny_settings"),
      description: toolDescription(
        "Read or replace the Scrutiny UI settings stored in sqlite. save sends the whole settings object. Omitted fields become zero values on the server, so send the object returned by get. The write runs only when confirm is true and SCRUTINY_ALLOW_WRITES=true.",
      ),
      inputSchema: settingsInput,
      annotations: annotationsFor("scrutiny_settings"),
      handler: (args) => handleSettings(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("scrutiny_health"),
      description: toolDescription(
        "Read sqlite and InfluxDB health, or send the configured test notification. notify runs only when confirm is true and SCRUTINY_ALLOW_WRITES=true. With no notify.urls, Scrutiny returns success false and an errors list.",
      ),
      inputSchema: healthInput,
      annotations: annotationsFor("scrutiny_health"),
      handler: (args) => handleHealth(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("scrutiny_collector"),
      description: toolDescription(
        "Collector ingestion: register devices, upload a smartctl JSON document, or report a collector error. These change stored disks and may send notifications. They run only when confirm is true and SCRUTINY_ALLOW_WRITES=true. The smart object is a smartctl JSON document. Extra smartctl keys are forwarded. Unknown tool fields are rejected.",
      ),
      inputSchema: collectorInput,
      annotations: annotationsFor("scrutiny_collector"),
      handler: (args) => handleCollector(runtime, args),
    },
    ctx,
  );
  return server;
}

function annotationsFor(name: string): ToolAnnotations {
  const operations = operationsForTool(name);
  if (operations.some((operation) => operation.destructive)) return WRITE_DESTRUCTIVE;
  if (operations.some((operation) => operation.write)) return WRITE_REMOTE;
  return READ_ONLY_REMOTE;
}
