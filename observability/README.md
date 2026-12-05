# EventOps observability

This directory contains the observability contract and local monitoring stack for
the EventOps microservices. The implementation includes Prometheus metrics,
centralized Loki logs collected by Alloy, Grafana dashboards, alert rules, and
health/readiness checks.

For the team’s complete start-up, manual testing, failure demonstration, and
presentation procedure, read [Run_test.md](Run_test.md).

## Stack overview

| Signal | Tool | Purpose |
| --- | --- | --- |
| Metrics | Prometheus | Request rate, errors, latency, business operations, upstream calls, CPU, and memory |
| Dashboards | Grafana | Shared view of service health and application behavior |
| Logs | Loki + Grafana Alloy | Centralized JSON logs searchable by service and request ID |
| Alerts | Prometheus rules | Detect unavailable services, high error rate, high latency, and upstream failures |

Start the complete local stack from the repository root:

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()
docker compose -f compose.yaml -f compose.observability.yaml up --build -d --wait
```

Prometheus scrapes the internal service `/metrics` endpoints. Alloy discovers
Compose containers through the Docker socket and forwards their logs to Loki.
Grafana reads both data sources. The Docker socket is suitable for this local
demonstration; production deployments should use a restricted collector setup.

## Instrumented services

The Event, Task, and Notification services expose the same internal endpoint:

```text
GET /metrics
```

The endpoint returns Prometheus-compatible metrics and is intentionally not routed
through Nginx. It should be reachable only from the internal Docker network or a
protected monitoring network.

## Metric contract

Every service exports:

- `eventops_http_requests_total`
- `eventops_http_request_duration_seconds`
- `eventops_http_requests_in_flight`
- `eventops_business_operations_total`
- `eventops_upstream_requests_total` when the service calls another service
- `eventops_upstream_request_duration_seconds` when the service calls another service
- Node.js process and runtime metrics supplied by the Prometheus client

HTTP metric labels are limited to `method`, `route`, and `status_code`. Routes use
Express route templates or a normalized `:id` fallback so UUIDs do not create
unbounded metric-cardinality growth.

Business operation labels are `operation` and `outcome`. Current operations include
event CRUD, task CRUD, notification CRUD, event verification, and notification
delivery.

## Correlation

The existing `X-Request-ID` is retained as the request correlation identifier. It is
returned to callers, written to JSON logs, and passed from Task Service to Event and
Notification Services. The identifier is deliberately not a Prometheus label because
request IDs have high cardinality.

## Initial monitoring questions

The implemented monitoring stack answers:

1. Are all services available?
2. Which service and endpoint receive the most traffic?
3. What are the 4xx/5xx rates and p95 latency?
4. Are Task Service upstream calls failing or becoming slow?
5. Are notification deliveries succeeding?
6. Which application processes are using excessive CPU or memory?

## Local monitoring URLs

| Component | URL | Default credentials |
| --- | --- | --- |
| API gateway | `http://127.0.0.1:8080` | — |
| Grafana | `http://127.0.0.1:3000` | `admin` / `admin` |
| Prometheus | `http://127.0.0.1:9090` | — |
| Loki readiness | `http://127.0.0.1:3100/ready` | — |
| Alloy UI | `http://127.0.0.1:12345` | — |
