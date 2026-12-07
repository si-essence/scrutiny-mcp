import { z, type core, type ZodType } from "zod";
import { confirmField } from "./confirm.js";
import { operationsForTool, type FieldSchema } from "./operations.js";
import { fixedError } from "./zod-messages.js";

export { confirmField };

const actionError = fixedError("action must be a published Scrutiny operation for this tool");
const stringError = fixedError("must be 1 to 256 characters without control characters");
const labelError = fixedError("must be 0 to 200 characters without control characters");
const uuidError = fixedError("must be a UUID");
const durationError = fixedError("must be day, week, month, year, or forever");
const intError = fixedError("must be an integer from 0 to 1000000000000");
const boolError = fixedError("must be a boolean");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

export function actionField(actions: [string, ...string[]]): z.ZodType<string> {
  return z.enum(actions, { error: actionError }).describe("Scrutiny operation to call.");
}

const textField = z
  .string()
  .trim()
  .min(1, { error: stringError })
  .max(256, { error: stringError })
  .refine((value) => !hasControlChar(value), { error: stringError });

const labelField = z
  .string()
  .max(200, { error: labelError })
  .refine((value) => value.trim() === value && !hasControlChar(value), { error: labelError });

const uuidField = z
  .string()
  .regex(UUID_RE, { error: uuidError })
  .refine((value) => !hasControlChar(value), { error: uuidError });

const durationField = z.enum(["day", "week", "month", "year", "forever"], {
  error: durationError,
});

const integerField = z
  .number()
  .int()
  .min(0, { error: intError })
  .max(1_000_000_000_000, { error: intError });

const settingText = z
  .string()
  .max(64)
  .refine((value) => !hasControlChar(value), { error: stringError });

const deviceSchema = z
  .object({
    scrutiny_uuid: uuidField,
    wwn: textField,
    device_name: textField,
    model_name: textField,
    serial_number: textField,
    device_protocol: z.enum(["ATA", "NVMe", "SCSI"]),
    device_type: textField,
    host_id: textField,
    device_uuid: textField.optional(),
    device_serial_id: textField.optional(),
    device_label: textField.optional(),
    manufacturer: textField.optional(),
    interface_type: textField.optional(),
    interface_speed: textField.optional(),
    firmware: textField.optional(),
    rotational_speed: integerField.optional(),
    capacity: integerField.optional(),
    form_factor: textField.optional(),
    smart_support: z.boolean().optional(),
    label: labelField.optional(),
    friendly_name: labelField.optional(),
  })
  .strict();

const devicesField = z.array(deviceSchema).min(1).max(32);

const smartField = z.looseObject({
  json_format_version: z.array(z.number().int()).min(1).max(4),
  device: z.looseObject({
    name: textField,
    protocol: z.enum(["ATA", "NVMe", "SCSI"]),
  }),
  model_name: textField,
  serial_number: textField,
});

const settingsField = z
  .object({
    theme: settingText,
    layout: settingText,
    dashboard_display: settingText,
    dashboard_sort: settingText,
    temperature_unit: settingText,
    file_size_si_units: z.boolean(),
    line_stroke: settingText,
    powered_on_hours_unit: settingText,
    collector: z
      .object({
        discard_sct_temp_history: z.boolean(),
      })
      .strict(),
    metrics: z
      .object({
        notify_level: z.number().int().min(0).max(100),
        status_filter_attributes: z.number().int().min(0).max(100),
        status_threshold: z.number().int().min(0).max(100),
        repeat_notifications: z.boolean(),
      })
      .strict(),
  })
  .strict();

function zodFor(field: FieldSchema): ZodType {
  switch (field.type) {
    case "integer":
      return integerField;
    case "boolean":
      return z.boolean({ error: boolError });
    case "uuid":
      return uuidField;
    case "duration":
      return durationField;
    case "label":
      return labelField;
    case "devices":
      return devicesField;
    case "smart":
      return smartField;
    case "settings":
      return settingsField;
    default:
      return textField;
  }
}

function inputKeysFor(tool: string, action: string): ReadonlySet<string> | undefined {
  const operation = operationsForTool(tool).find((item) => item.action === action);
  if (operation === undefined) return undefined;
  const keys = new Set<string>(["action"]);
  for (const field of operation.fields) keys.add(field.name);
  for (const field of operation.bodyFields) keys.add(field.name);
  if (operation.write) keys.add("confirm");
  return keys;
}

function rejectForeignFields(tool: string) {
  return (value: Record<string, unknown>, ctx: core.$RefinementCtx): void => {
    const action = value["action"];
    if (typeof action !== "string") return;
    const allowed = inputKeysFor(tool, action);
    if (allowed === undefined) return;
    for (const key of Object.keys(value)) {
      if (allowed.has(key)) continue;
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `${key} is not valid for ${action}`,
      });
    }
  };
}

export function toolInput(tool: string): z.ZodObject<Record<string, ZodType>> {
  const operations = operationsForTool(tool);
  const actions = operations.map((operation) => operation.action);
  if (actions.length === 0 || actions[0] === undefined) {
    throw new Error(`No operations for ${tool}`);
  }
  const shape: Record<string, ZodType> = {
    action: actionField(actions as [string, ...string[]]),
  };
  const seen = new Set<string>();
  for (const operation of operations) {
    for (const field of [...operation.fields, ...operation.bodyFields]) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      shape[field.name] = zodFor(field).optional().describe(field.name);
    }
  }
  if (operations.some((operation) => operation.write)) {
    shape["confirm"] = confirmField;
  }
  return z.object(shape).strict().superRefine(rejectForeignFields(tool));
}

export const summaryInput = toolInput("scrutiny_summary");
export const devicesInput = toolInput("scrutiny_devices");
export const settingsInput = toolInput("scrutiny_settings");
export const healthInput = toolInput("scrutiny_health");
export const collectorInput = toolInput("scrutiny_collector");

export type SummaryInput = z.infer<typeof summaryInput>;
export type DevicesInput = z.infer<typeof devicesInput>;
export type SettingsInput = z.infer<typeof settingsInput>;
export type HealthInput = z.infer<typeof healthInput>;
export type CollectorInput = z.infer<typeof collectorInput>;
