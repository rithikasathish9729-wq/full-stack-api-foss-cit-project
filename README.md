# Full-Stack API Observability — FOSS CIT End Project

A Node.js REST API ("shopping-api") instrumented with **OpenTelemetry**
(traces, metrics, logs), shipping telemetry through the **OpenTelemetry
Collector (OTLP)** to **Grafana Tempo** (traces), **Prometheus** (metrics)
and **Grafana Loki** (logs), all explored in **Grafana**.

**Scenario this project demonstrates:** a user clicks "Buy Now" and the API
takes ~3 seconds to respond. The `POST /api/checkout` endpoint is
deliberately instrumented so you can open the slow trace, see which child
span (`inventory.check` vs `payment.process`) ate the time, pivot to the
metrics that show it happening across many requests, and pivot to the logs
for that exact request — all correlated by `trace_id`.

## 1. Architecture

```
┌────────────────┐  OTLP/HTTP   ┌────────────────────┐
│  shopping-api   │ ───────────▶│ OpenTelemetry       │
│  (Node/Express) │ traces      │ Collector           │
│  + OTel SDK     │ metrics     │ (receives OTLP,     │
│                 │ logs        │  fans out)          │
└────────────────┘              └─────────┬───────────┘
                                           │
                 ┌─────────────────────────┼─────────────────────────┐
                 ▼                         ▼                         ▼
          ┌─────────────┐          ┌──────────────┐          ┌─────────────┐
          │ Tempo        │          │ Prometheus   │          │ Loki        │
          │ (traces)     │          │ (metrics)    │          │ (logs)      │
          └──────┬───────┘          └──────┬───────┘          └──────┬──────┘
                 └─────────────────────────┼─────────────────────────┘
                                           ▼
                                     ┌───────────┐
                                     │  Grafana  │
                                     │ dashboard │
                                     │ + Explore │
                                     └───────────┘
```

**Why Tempo instead of Jaeger:** the brief says to pick one trace backend.
Tempo was chosen because it speaks native OTLP and is pre-wired into
Grafana's trace-to-logs / trace-to-metrics correlation out of the box. To
use Jaeger instead, see [Swapping Tempo for Jaeger](#swapping-tempo-for-jaeger).

## 2. Project layout

```
.
├── src/
│   ├── tracing.js       # OpenTelemetry SDK bootstrap (traces+metrics+logs, OTLP exporters)
│   ├── logger.js         # Winston logger, auto-correlated with active trace/span
│   ├── metrics.js        # Custom app metrics (orders, checkout/payment/inventory durations)
│   └── server.js         # Express REST API, incl. the deliberately slow /api/checkout
├── scripts/
│   └── generate-load.js  # Generates normal + forced-slow checkout traffic for the demo
├── otel-collector/
│   ├── otel-collector-config.yaml  # OTLP receivers -> Tempo/Prometheus/Loki pipelines
│   ├── tempo.yaml                  # Tempo config (local storage)
│   ├── prometheus.yml              # Prometheus scrape config (scrapes the Collector)
│   └── loki-config.yaml            # Loki config (local filesystem storage)
├── grafana/
│   ├── provisioning/datasources/   # Auto-provisioned Tempo/Prometheus/Loki datasources
│   ├── provisioning/dashboards/    # Dashboard provider pointing at grafana/dashboards
│   └── dashboards/api-observability.json  # Pre-built dashboard
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## 3. Requirements

- Node.js 18+ and npm (for running the API outside Docker, and for the load script)
- Docker + Docker Compose (recommended, for the observability stack)

## 4. Running everything locally

### Step 1 — start the whole stack (API + Collector + Tempo + Prometheus + Loki + Grafana)

```bash
docker compose up --build
```

This starts:

| Service          | URL                               |
|------------------|------------------------------------|
| shopping-api     | http://localhost:3000             |
| OTel Collector   | OTLP gRPC :4317, OTLP HTTP :4318   |
| Tempo            | http://localhost:3200             |
| Prometheus       | http://localhost:9090             |
| Loki             | http://localhost:3100             |
| **Grafana**      | **http://localhost:3001** (anonymous admin access, no login needed) |

Wait ~10-15s for all containers to report healthy, then open Grafana at
**http://localhost:3001** — the datasources and the "FOSS CIT - Shopping API
Observability" dashboard are already provisioned.

### Step 2 — generate normal and slow traffic

In a second terminal, with Node installed locally:

```bash
npm install
npm run load
# or: node scripts/generate-load.js --count 50
# or only slow requests: node scripts/generate-load.js --slow-only
```

This hits `/api/products`, `/api/cart` and `/api/checkout` repeatedly. About
1 in 4 checkout calls is forced into the slow path (~2.5-3.5s), matching the
"Buy Now takes 3 seconds" scenario; the rest are normal/fast, and there's a
small chance of a simulated payment failure too.

You can also trigger a single slow checkout directly:

```bash
curl -X POST http://localhost:3000/api/checkout \
  -H 'Content-Type: application/json' \
  -d '{"userId":"u1","items":[{"productId":"p1","quantity":1}],"slow":true}'
```

### Step 3 — run the API without Docker (optional, for local dev)

```bash
npm install
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
npm start
```

(Run `docker compose up otel-collector tempo prometheus loki grafana` first
if you want telemetry to land somewhere.)

## 5. API endpoints

| Method | Path                 | Notes                                               |
|--------|----------------------|------------------------------------------------------|
| GET    | `/health`             | Liveness check                                       |
| GET    | `/api/products`       | List catalog                                         |
| GET    | `/api/products/:id`   | Single product                                       |
| POST   | `/api/cart`           | Add an item to a cart                                |
| POST   | `/api/checkout`       | **Deliberately slow** "Buy Now" endpoint. Body: `{ userId, items: [{productId, quantity}], slow?: boolean }`. `slow: true` forces the ~3s payment-gateway delay. |

## 6. The demo workflow (what to show in the presentation)

1. **Generate traffic**: `npm run load` (or the single `curl` above).
2. **Find the slow trace** — in Grafana, go to **Explore → Tempo**, and
   either search by duration (`{ duration > 2s }`) or click a slow request
   from the dashboard. Open the trace.
3. **Read the trace** — the trace for `POST /api/checkout` shows two child
   spans: `inventory.check` (fast, ~15-50ms) and `payment.process` (the slow
   one, ~2.5-3.5s when triggered). Span attributes on `payment.process`
   include `app.payment_provider`, `app.simulated_slow_path`, and
   `app.duration_ms`, plus `payment_gateway.retry` / `payment_gateway.confirmed`
   span events — this is the evidence for *why* it was slow.
4. **Pivot to metrics** — from the trace panel, use "Trace to metrics" (or
   open the dashboard panel "Checkout sub-operation latency: inventory vs
   payment") to see the `payment.process` p95 latency spiking across many
   requests, not just this one — i.e. it's systemic, not a one-off.
5. **Pivot to logs** — click "Trace to logs" on the span (or the Loki panel
   on the dashboard, filtered by `trace_id`) to see the structured
   `checkout started` / `checkout completed` log lines for that exact
   request, correlated via `trace_id`/`span_id`.
6. **Show the dashboard** — the provisioned Grafana dashboard
   ("FOSS CIT - Shopping API Observability") gives request rate, orders
   processed/failed, p95 latency by route, and the inventory-vs-payment
   latency comparison, plus a live Loki log panel.

## 7. Useful Grafana queries

**Explore → Tempo:**
```
{ name = "payment.process" && duration > 2s }
```

**Explore → Prometheus:**
```
histogram_quantile(0.95, sum(rate(payment_processing_duration_milliseconds_bucket[5m])) by (le))
```

**Explore → Loki:**
```
{service_name="shopping-api"} |= "checkout"
```

## 8. Swapping Tempo for Jaeger

The brief allows either backend. To use Jaeger instead of Tempo:

1. In `docker-compose.yml`, replace the `tempo` service with:
   ```yaml
   jaeger:
     image: jaegertracing/all-in-one:1.58
     container_name: jaeger
     environment:
       - COLLECTOR_OTLP_ENABLED=true
     ports:
       - '16686:16686' # Jaeger UI
       - '4317' # internal OTLP gRPC, used by the Collector
   ```
2. In `otel-collector/otel-collector-config.yaml`, change the trace exporter's
   endpoint from `tempo:4317` to `jaeger:4317` (the OTLP exporter config stays
   otherwise identical — Jaeger accepts OTLP natively).
3. In `grafana/provisioning/datasources/datasources.yaml`, either add a
   Jaeger datasource (`type: jaeger`, `url: http://jaeger:16686`) or just use
   the Jaeger UI directly at `http://localhost:16686` instead of Grafana's
   Tempo/Explore view.

## 9. Deploying / live demo

This stack is designed to run locally via Docker Compose (as the brief
allows — "a paid cloud monitoring service is not required"). For the
submission:

- **If you deploy it** (e.g. a small VM running `docker compose up -d`,
  with Grafana's port exposed, ideally behind basic auth / a reverse proxy
  instead of anonymous access), provide that **live demo URL**.
- **If it only runs locally** (the expected path for this project), record
  a short screen capture walking through section 6 above, and link that
  recording, along with these setup instructions, in your submission.

## 10. Troubleshooting

- **No data in Grafana**: confirm all containers are up
  (`docker compose ps`), and that `shopping-api` logs show no connection
  errors to `otel-collector:4318`. Check Collector logs
  (`docker compose logs otel-collector`) — the `debug` exporter in the
  pipeline prints every batch it receives, which is the fastest way to
  confirm telemetry is arriving.
- **Prometheus panel empty**: Prometheus scrapes the Collector's
  `:8889/metrics` endpoint every 5s — give it a few scrape cycles after
  starting traffic.
- **Loki panel empty**: logs only ship once `OpenTelemetryTransportV3`
  flushes its batch; generate a bit more traffic and wait a few seconds.
