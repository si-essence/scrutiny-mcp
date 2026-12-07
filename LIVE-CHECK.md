# Live check

Real AnalogJ/scrutiny **0.10.0** (`scrutiny-web-linux-amd64`, version string `linux.amd64-0.10.0`) on `127.0.0.1:18080`, with InfluxDB **2.10.1** `influxd` on `127.0.0.1:18086`. No Docker. The collector binary was not run and no host disks were scanned.

A throwaway bearer is checked by `/workspace/tools/scrutiny/auth-proxy.mjs`, which is **not** Scrutiny. Responses from that process include `x-scrutiny-auth-proxy: loopback-bearer-not-scrutiny`. Scrutiny itself has no auth. The proxy listens on `127.0.0.1:18081` and is what `SCRUTINY_URL` points at. Direct health checks use `SCRUTINY_DIRECT_URL` and do not send the bearer.

Devices were seeded by POSTing a hand-written smartctl JSON document (`scripts/fixtures/smartctl-ata.json`) to the real API. `DATABASE_URL` was unset.

## Three runs

`scripts/live-check.mjs` was green three times. `stop.sh` then `start.sh` ran between run 1 and run 2, and between run 2 and run 3.

| Run | Result              |
| --- | ------------------- |
| 1   | 20 passed, 0 failed |
| 2   | 20 passed, 0 failed |
| 3   | 20 passed, 0 failed |

Each run checked summary, week temperature history, device details with one failing attribute (id 5, `when_failed` `now`, status bit 1), settings get, a friendly-name dry-run that did not change the stored name, then confirmed friendly name, settings save, archive, unarchive, SMART upload, delete of the second device, test notification, and health.

## Status codes

| Code | Where it was seen                                                                                                        | Source                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| 200  | `/api/health` on Scrutiny directly, and through the proxy with the throwaway bearer. Summary, details, settings, notify. | Real Scrutiny                                                |
| 401  | `/api/health` on the proxy with no `Authorization` header                                                                | Labelled loopback proxy, not Scrutiny                        |
| 403  | `/api/health` on the proxy with the wrong bearer                                                                         | Labelled loopback proxy, not Scrutiny                        |
| 404  | `POST /api/device/{unknown-uuid}/friendly_name`                                                                          | Real Scrutiny                                                |
| 400  | `POST /api/device/not-a-uuid/friendly_name` during a manual probe (not part of the 20 assertions)                        | Real Scrutiny `{"success":false}`                            |
| 422  | Not emitted by Scrutiny 0.10.0 or by the proxy                                                                           | Simulated in `test/http.test.ts`                             |
| 429  | Not emitted. There is no retry.                                                                                          | Simulated in `test/http.test.ts`, including `Retry-After: 3` |

`POST /api/health/notify` returned real HTTP 200 `{"success":true,"errors":null,"data":null}` with no `notify.urls` configured.

## Rerun

```bash
/workspace/tools/scrutiny/stop.sh
/workspace/tools/scrutiny/start.sh
cd /workspace/connectors/scrutiny
set -a
. /workspace/tools/scrutiny/runtime/env.sh
set +a
unset DATABASE_URL
npm run build
node scripts/live-check.mjs
/workspace/tools/scrutiny/stop.sh
```

`runtime/env.sh` points at the proxy and the bearer file. It does not contain the bearer.
