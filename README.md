# scrutiny-mcp

MCP connector for a self-hosted [Scrutiny](https://github.com/AnalogJ/scrutiny) disk-health dashboard. It speaks stdio, and stateless Streamable HTTP on localhost.

Scrutiny is MIT software from AnalogJ/scrutiny. This connector pins release tag `v0.10.0` (1 Nov 2026). That tag is annotated object `528c02e3d3f7c74a2184f0d6c0c71533971616c0` and points at commit `3ae9db201f5c51751d4b6779593f90144a128bf0` (`(v0.10.0) Automated packaging of release by Packagr`). This connector is MIT. It does not copy Scrutiny source. It is not affiliated with AnalogJ.

`spec/api-inventory.json` is a hand-written inventory of every route registered in `webapp/backend/pkg/web/server.go` at that commit: method, path, handler, and a short purpose in our own words. It records version 0.10.0, that commit, MIT, sha256 of `server.go`, and `routeTreeSha256`. `scripts/gen-operations.mjs` maps every inventory route onto a tool action or an exclusion and writes `src/operations.ts` and `scrutiny.routes.json`. A route that is neither mapped nor excluded fails generation. Do not edit `src/operations.ts` by hand. `npm run ci` runs the generator with `--check`.

## Auth

Scrutiny 0.10.0 has no built-in authentication. The API is open on whatever interface the process binds.

This client can send one optional reverse-proxy header:

- `Authorization: Bearer <token>` from `SCRUTINY_BEARER_TOKEN` or `SCRUTINY_BEARER_TOKEN_FILE`
- `Authorization: Basic <base64>` from `SCRUTINY_BASIC_USER` and `SCRUTINY_BASIC_PASSWORD`, or the `*_FILE` pair

Prefer the `*_FILE` forms (mode 0600). When a file and an inline value are both set, the file is what is sent and the unused inline value is still redacted. Bearer and basic together are rejected. Leaving every auth variable empty is valid: no `Authorization` header is sent.

The bearer, the basic user, the basic password, the `user:password` pair, and the base64 form are redacted request-scoped. Redaction covers the exact string, the percent-encoded form, the JSON-escaped form, and URL userinfo. `SCRUTINY_URL` itself rejects userinfo, query strings, and fragments.

## Setup

```bash
npm install
npm run ci
npm start
npm run start:http
```

`npm start` speaks stdio. `npm run start:http` serves Streamable HTTP at `http://127.0.0.1:3000/mcp` and `GET /health`. HTTP mode has no authentication of its own. Keep it on localhost.

```json
{
  "mcpServers": {
    "scrutiny": {
      "command": "node",
      "args": ["dist/index.js"],
      "env": {
        "SCRUTINY_URL": "http://127.0.0.1:8080",
        "SCRUTINY_BEARER_TOKEN_FILE": "/path/to/bearer",
        "SCRUTINY_ALLOW_WRITES": "false"
      }
    }
  }
}
```

Do not append `/api` or `/web` to `SCRUTINY_URL`. If Scrutiny is mounted with `web.listen.basepath`, set `SCRUTINY_URL` to that prefix (`http://host/scrutiny`). The client adds `/api/...`.

```bash
docker build -t scrutiny-mcp .
docker run -p 127.0.0.1:8080:8080 \
  -e PORT=8080 \
  -e SCRUTINY_URL=http://127.0.0.1:8080 \
  -e SCRUTINY_BEARER_TOKEN_FILE=/run/secrets/bearer \
  scrutiny-mcp
```

Do not put secrets in the image. The image is the connector only. It does not run Scrutiny or InfluxDB.

```bash
npm run gen:operations
node scripts/gen-operations.mjs --check
node scripts/gen-operations.mjs --source-root /path/to/scrutiny --check
```

`--source-root` checks the pinned `server.go` hash. It does not rewrite the inventory and it does not copy that file into this package.

`scripts/live-check.mjs` talks to the built server over stdio. Set `SCRUTINY_URL` to a loopback origin. The script unsets `DATABASE_URL`. It prints pass or fail lines only, and it redacts the bearer. It does not run inside `npm run ci`. See `LIVE-CHECK.md`.

## Config

| Variable                       | Meaning                                                                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCRUTINY_URL`                 | Required. `http` or `https` origin, or that origin plus a basepath. No userinfo, query, or hash. A path that is or ends with `/api` or `/web` is rejected. |
| `SCRUTINY_BEARER_TOKEN`        | Optional proxy bearer. Minimum 8 characters.                                                                                                               |
| `SCRUTINY_BEARER_TOKEN_FILE`   | Optional. Preferred over the inline bearer.                                                                                                                |
| `SCRUTINY_BASIC_USER`          | Optional. Required together with the password when using basic. Minimum 8 characters.                                                                      |
| `SCRUTINY_BASIC_USER_FILE`     | Optional. Preferred over the inline user.                                                                                                                  |
| `SCRUTINY_BASIC_PASSWORD`      | Optional basic password. Minimum 8 characters.                                                                                                             |
| `SCRUTINY_BASIC_PASSWORD_FILE` | Optional. Preferred over the inline password.                                                                                                              |
| `SCRUTINY_ALLOW_WRITES`        | Must be the literal `true` before a confirmed write is sent. `TRUE`, `1`, and empty are dry-runs.                                                          |
| `SCRUTINY_PER_MINUTE`          | Local request budget. Default 30. Cache hits do not spend it. Live-check sets 600.                                                                         |
| `SCRUTINY_TIMEOUT_MS`          | Upstream timeout. Default 20000.                                                                                                                           |
| `SCRUTINY_CACHE_TTL_SEC`       | Read cache TTL. Default 60. Writes clear the cache.                                                                                                        |
| `SCRUTINY_CONTACT`             | Contact token in the User-Agent. Must not contain a credential.                                                                                            |
| `MCP_TRANSPORT`                | `stdio` or `http`. `--http` overrides.                                                                                                                     |
| `PORT`                         | HTTP port. Default 3000.                                                                                                                                   |

Invalid values are reported by field name and issue code. The rejected value is not included.

Calls go to paths from the operations registry. `Accept` is `application/json`. Redirects are refused. There are no automatic retries, including HTTP 429.

## Tools

Five action-field tools. `action` selects the operation. Unknown fields and fields that do not belong to that action are rejected before any HTTP call. The string `"true"` is not a boolean and is rejected. A `*` marks a write. A `!` marks a destructive write.

| Tool                 | Actions                                                           |
| -------------------- | ----------------------------------------------------------------- |
| `scrutiny_summary`   | `summary`, `temperature`                                          |
| `scrutiny_devices`   | `details`, `archive`_, `unarchive`_, `friendly_name`_, `delete`_! |
| `scrutiny_settings`  | `get`, `save`*                                                    |
| `scrutiny_health`    | `check`, `notify`*                                                |
| `scrutiny_collector` | `register`_, `upload_smart`_, `report_error`*                     |

14 actions. 9 writes. 1 destructive (`delete`). `scrutiny_summary` is read-only and has no `confirm` field. The other tools include `confirm` because at least one action writes.

### Reads

`summary` returns `data.summary`, a map keyed by scrutiny UUID. Each entry has `device` and, once SMART has been uploaded, `smart` (`temp`, `power_on_hours`). `device.device_status` is a bit field: 1 failed SMART, 2 failed Scrutiny's own thresholds.

`temperature` reads `/api/summary/temp`. `duration_key` is `day`, `week`, `month`, `year`, or `forever`. Scrutiny defaults this call to `week` when the query is omitted.

`details` reads `/api/device/{scrutiny_uuid}/details`. Scrutiny defaults `duration_key` to `forever`. The payload is `data.device`, `data.smart_results` (newest history, one point per day in the server), and `metadata` (threshold tables for ATA, NVMe, or SCSI). This connector adds `failing_attributes` and `device_failing`. An attribute is failing when `when_failed` is `now` (case-insensitive) or `status` has bit 1 (manufacturer SMART) or bit 4 (Scrutiny observed failure). `device_failing` is true when `device_status` has bit 1 or bit 2.

`settings` `get` returns the sqlite settings object: theme, layout, dashboard display and sort, temperature unit, file size units, line stroke, power-on-hours unit, `collector.discard_sct_temp_history`, and `metrics` notify level, attribute filter, status threshold, and repeat notifications.

`health` `check` pings sqlite and InfluxDB. Success is `{"success":true}`.

### Writes

Every write needs `confirm: true` and `SCRUTINY_ALLOW_WRITES=true`. Otherwise the tool returns a dry-run preview and sends nothing. A preview looks like:

```json
{
  "executed": false,
  "dry_run": true,
  "blocked": false,
  "method": "POST",
  "path": "api/device/868cc06a-61bb-500c-ac97-512763c9ff1c/archive",
  "summary": "Archive a device so the dashboard can hide it. The row stays in sqlite."
}
```

`blocked` is true when `confirm` is true and `SCRUTINY_ALLOW_WRITES` is not the exact string `true`. A confirmed write returns `executed: true` and `result`.

```json
{ "action": "summary" }
```

```json
{
  "action": "details",
  "scrutiny_uuid": "868cc06a-61bb-500c-ac97-512763c9ff1c",
  "duration_key": "week"
}
```

```json
{
  "action": "friendly_name",
  "scrutiny_uuid": "868cc06a-61bb-500c-ac97-512763c9ff1c",
  "friendly_name": "Bay 1",
  "confirm": true
}
```

`friendly_name` may be an empty string, which clears the name. An unknown device is HTTP 404. A path that is not a UUID is HTTP 400. Archive and unarchive keep the sqlite row and flip `archived`. `delete` removes the device row. InfluxDB SMART history is not deleted by that route.

`save` replaces the settings document. Scrutiny decodes JSON into the settings struct, so a missing field is stored as the zero value. Send the object from `get`.

`notify` calls `POST /api/health/notify`. On 0.10.0 with no `notify.urls`, the live server returned HTTP 200 `{"success":true}`. A notify transport error is HTTP 500 `{"success":false,"errors":["..."]}`.

### Collector

`register` POSTs `{ "data": [ device, ... ] }`. Each device needs `scrutiny_uuid`, `wwn`, `device_name`, `model_name`, `serial_number`, `device_protocol` (`ATA`, `NVMe`, or `SCSI`), `device_type`, and `host_id`. Unknown device fields are rejected. Scrutiny skips a device whose UUID is nil.

`upload_smart` POSTs a smartctl JSON document to `/api/device/{uuid}/smart`. The connector requires `json_format_version`, `device.name`, `device.protocol`, `model_name`, and `serial_number`. Extra smartctl keys are forwarded because smartctl's document grows by version. The device must already be registered. The upload updates identity, SMART history, temperature, and status, and it may notify.

`report_error` POSTs `{ "error", "host_id", "device_name", "device_type", "scrutiny_uuid" }`. Scrutiny may notify when `notify.on_smartctl_error` is on.

These three are confirm-gated because they change stored disks or can send notifications. They are the ingestion API. This connector does not shell out to `smartctl` and does not read host disks.

## Errors

Scrutiny success is JSON `success: true`. Failures are often HTTP 500 with `{ "success": false }` and sometimes `errors` (array of strings) or `error` (string). `POST /api/health/notify` uses `errors`. `GET /api/health` uses `error` when InfluxDB or sqlite fails. This client treats `success: false` on HTTP 200 as an error and does not retry.

| Status or envelope           | Client error                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------- |
| 401                          | `unauthorized`                                                                |
| 403                          | `forbidden`                                                                   |
| 404                          | `not_found`                                                                   |
| 400, 422                     | `input`                                                                       |
| 429                          | `rate_limit` (honors `Retry-After`, does not retry)                           |
| `success: false` on HTTP 200 | `upstream`, message includes `success=false` and any `errors` or `error` text |
| 3xx                          | refused redirect                                                              |
| 500 and other 5xx            | `upstream`                                                                    |

On 0.10.0 the process itself does not emit 401, 403, 422, or 429. 401 and 403 are what a reverse proxy returns. Gin `NoRoute` serves the frontend `index.html` with HTTP 200 for an unknown path, including an unknown `/api` path. That HTML is rejected as an error page. A real HTTP 404 from this tree is `POST /api/device/:uuid/friendly_name` when the UUID is valid and the device is missing. Invalid UUIDs on archive, unarchive, and delete are HTTP 500 `{success:false}`. Invalid UUIDs on friendly name are HTTP 400.

## Coverage

19 route registrations in `webapp/backend/pkg/web/server.go`. 14 mapped. 5 excluded.

| Method and path                                  | Result                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `GET /api/health`                                | `scrutiny_health` `check`                                                                           |
| `POST /api/health/notify`                        | `scrutiny_health` `notify`                                                                          |
| `POST /api/devices/register`                     | `scrutiny_collector` `register`                                                                     |
| `GET /api/summary`                               | `scrutiny_summary` `summary`                                                                        |
| `GET /api/summary/temp`                          | `scrutiny_summary` `temperature`                                                                    |
| `POST /api/collector/error`                      | `scrutiny_collector` `report_error`                                                                 |
| `POST /api/device/{scrutiny_uuid}/smart`         | `scrutiny_collector` `upload_smart`                                                                 |
| `GET /api/device/{scrutiny_uuid}/details`        | `scrutiny_devices` `details` (SMART history and failing attributes)                                 |
| `POST /api/device/{scrutiny_uuid}/archive`       | `scrutiny_devices` `archive`                                                                        |
| `POST /api/device/{scrutiny_uuid}/unarchive`     | `scrutiny_devices` `unarchive`                                                                      |
| `POST /api/device/{scrutiny_uuid}/friendly_name` | `scrutiny_devices` `friendly_name`                                                                  |
| `DELETE /api/device/{scrutiny_uuid}`             | `scrutiny_devices` `delete`                                                                         |
| `GET /api/settings`                              | `scrutiny_settings` `get`                                                                           |
| `POST /api/settings`                             | `scrutiny_settings` `save`                                                                          |
| `POST /api/device/{scrutiny_uuid}/selftest`      | Excluded. `UploadDeviceSelfTests` is an empty function. The route is registered and writes nothing. |
| `GET /web/*filepath`                             | Excluded. Frontend static files. Gin `StaticFS` registers GET.                                      |
| `HEAD /web/*filepath`                            | Excluded. Frontend static files. Gin `StaticFS` registers HEAD.                                     |
| `GET /`                                          | Excluded. Redirect to `/web`.                                                                       |
| `ANY /*`                                         | Excluded. Gin `NoRoute` serves `index.html`.                                                        |

`duration_key` values in the repository are `day`, `week`, `month`, `year`, and `forever`.

## Fork

[starosdev/scrutiny](https://github.com/starosdev/scrutiny) is a maintained fork. Checked 7 Dec 2026 on its default branch `server.go`. It is not what this connector speaks. The fork adds its own auth (`/api/auth/status`, `/api/auth/login`), and routes this pin does not have: mdadm, ZFS, btrfs, filesystems, hosts, workload, self-test reads, device mute, labels, TBW, performance, replacement risk, notify URL CRUD, attribute overrides, and reports. Its device path parameter is `:id`, not `:scrutiny_uuid`. It does not register `POST /api/device/:id/friendly_name` (friendly name on AnalogJ 0.10.0). Do not point this connector at the fork and expect the same routes.

## Rivals

Checked 7 Dec 2026. GitHub repository search for `scrutiny mcp` did not return a server for AnalogJ/scrutiny. The hits were `bryand410/mcp-scrutiny` (a security scanner whose name is "scrutiny") and an unrelated mind-upload SDK. npm search did not return an AnalogJ/scrutiny MCP. `@crocs-muni/scrutiny-fabric-mcp` publishes security-fabric events. It does not call this API.

The Scrutiny calls that do exist sit inside general homelab servers.

|           | This connector                                                                             | [arishaig/nest](https://github.com/arishaig/nest) `mcp/nest_mcp/tools/scrutiny.py`                                                                                                                                        | [DanielH2018/server](https://github.com/DanielH2018/server) `k8s/roles/homelab-mcp/files/app.py` |
| --------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Shape     | 5 action-field tools, 14 actions, pinned to v0.10.0                                        | 2 tools, `scrutiny_summary` and `scrutiny_disk_detail`                                                                                                                                                                    | 1 tool, `disk_health`, inside a homelab MCP                                                      |
| Reads     | Summary, temperature history, details, SMART history, failing attributes, settings, health | Summary, and one details call                                                                                                                                                                                             | Raw `GET /api/summary`                                                                           |
| Writes    | 9, dry-run unless `confirm: true` and `SCRUTINY_ALLOW_WRITES=true`                         | None in that module                                                                                                                                                                                                       | None on this tool                                                                                |
| Identity  | scrutiny UUID, which is what v0.10.0 puts in the path                                      | The details tool is named and documented as WWN. v0.10.0 details are keyed by scrutiny UUID. The summary helper also reads `smart.Status`, which is not the field v0.10.0 returns (`device.device_status`, `smart.temp`). | No device argument                                                                               |
| Auth      | Optional bearer or basic proxy header, redacted                                            | URL from nest config. No proxy header in this module.                                                                                                                                                                     | `SCRUTINY_URL`, no auth header in `disk_health`                                                  |
| Inventory | Every `server.go` route mapped or excluded                                                 | The two UI reads                                                                                                                                                                                                          | The summary route only                                                                           |

## License

MIT. Copyright (c) 2026 Issah Abubakari. See `LICENSE`.
