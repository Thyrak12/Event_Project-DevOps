# EventOps observability team runbook

Use this runbook for local manual exploration and the observability portion of
the project presentation. Run all commands from the repository root.

## 1. Start everything

From the project root:

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()

docker compose `
  -f compose.yaml `
  -f compose.observability.yaml `
  up --build -d --wait
```

Check container status:

```powershell
docker compose `
  -f compose.yaml `
  -f compose.observability.yaml `
  ps
```

All services should show `healthy` or `running`.

The stack provides:

```text
Application gateway: http://127.0.0.1:8080
Grafana:             http://127.0.0.1:3000
Prometheus:          http://127.0.0.1:9090
Loki readiness:      http://127.0.0.1:3100/ready
Alloy UI:            http://127.0.0.1:12345
```

Grafana credentials:

```text
Username: admin
Password: admin
```

Alloy reads Docker container logs through the Docker socket and forwards them to Loki, following Grafana’s documented Docker source and Loki writer pattern. [Alloy Docker log source documentation](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/)

## 2. Test the application and request correlation

The application APIs should be tested through Nginx:

```text
http://127.0.0.1:8080/api/events
http://127.0.0.1:8080/api/tasks
http://127.0.0.1:8080/api/notifications
```

Run this PowerShell flow:

```powershell
$base = 'http://127.0.0.1:8080'
$headers = @{ 'X-Request-ID' = 'manual-flow-001' }

$eventBody = @{
  name = 'Observability Test Event'
  startDate = '2026-12-10T02:00:00Z'
  endDate = '2026-12-10T10:00:00Z'
} | ConvertTo-Json

$eventResponse = Invoke-WebRequest `
  "$base/api/events" `
  -Method Post `
  -Headers $headers `
  -ContentType 'application/json' `
  -Body $eventBody

$event = $eventResponse.Content | ConvertFrom-Json
$eventId = $event.data.id

$taskBody = @{
  eventId = $eventId
  title = 'Check centralized logs'
  assignedTo = 'student@example.com'
  priority = 'HIGH'
} | ConvertTo-Json

$taskResponse = Invoke-WebRequest `
  "$base/api/tasks" `
  -Method Post `
  -Headers $headers `
  -ContentType 'application/json' `
  -Body $taskBody

$taskResponse.Headers['X-Request-ID']
$taskResponse.Content
```

Expected result:

- HTTP `201`
- returned request ID: `manual-flow-001`
- task response contains `notificationDelivered: true`
- a notification is created

Check notifications:

```powershell
Invoke-RestMethod `
  "$base/api/notifications?recipient=student%40example.com"
```

## 3. Explore centralized logs in Grafana

Open:

```text
http://127.0.0.1:3000
```

Then:

1. Select `Explore`.
2. Select the `Loki` datasource.
3. Run:

```logql
{job="eventops"} |= "manual-flow-001"
```

You should see the same request ID in:

- Task Service logs
- Event Service logs
- Notification Service logs
- Nginx access logs

Useful queries:

```logql
{service="task-service"}
```

```logql
{service="event-service"} | json | status >= 400
```

```logql
{job="eventops"} |= "NOTIFICATION_DELIVERY_FAILED"
```

The request ID is intentionally kept inside the log body rather than used as a Loki label.

## 4. Explore Prometheus metrics

Open:

```text
http://127.0.0.1:9090/targets
```

The following targets should be `UP`:

```text
event-service
task-service
notification-service
prometheus
```

The application `/metrics` endpoints are internal and are not exposed through Nginx. Prometheus accesses them through Docker DNS:

```text
event-service:3001/metrics
task-service:3002/metrics
notification-service:3003/metrics
```

Useful PromQL queries:

Request rate:

```promql
sum(rate(eventops_http_requests_total[1m])) by (service, route)
```

5xx error rate:

```promql
sum(rate(eventops_http_requests_total{status_code=~"5.."}[5m]))
by (service, route)
```

95th-percentile latency:

```promql
histogram_quantile(
  0.95,
  sum by (le, service, route) (
    rate(eventops_http_request_duration_seconds_bucket[5m])
  )
)
```

Business operations:

```promql
sum(rate(eventops_business_operations_total[5m]))
by (service, operation, outcome)
```

Task upstream calls:

```promql
sum(rate(eventops_upstream_requests_total[5m]))
by (service, upstream_service, operation, outcome)
```

Service availability:

```promql
up
```

Application process CPU:

```promql
sum by (service) (rate(eventops_process_cpu_seconds_total[5m]))
```

Application process memory:

```promql
sum by (service) (eventops_process_resident_memory_bytes)
```

The same queries are already displayed in the provisioned Grafana dashboard:
`EventOps Observability Overview`.

## 5. Test an intentional failure

Stop Notification Service:

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = 'observability-validation-token'

docker compose `
  -f compose.yaml `
  -f compose.observability.yaml `
  stop notification-service
```

Create another assigned task using the previous `$taskBody`:

```powershell
$failedTask = Invoke-WebRequest `
  "$base/api/tasks" `
  -Method Post `
  -Headers @{ 'X-Request-ID' = 'notification-failure-001' } `
  -ContentType 'application/json' `
  -Body $taskBody

$failedTask.Content
```

Expected behavior:

- task creation still succeeds
- `notificationDelivered` becomes `false`
- Task Service logs `NOTIFICATION_DELIVERY_FAILED`
- upstream failure metrics increase
- the request ID is searchable in Loki

Search Grafana:

```logql
{job="eventops"} |= "notification-failure-001"
```

```logql
{job="eventops"} |= "NOTIFICATION_DELIVERY_FAILED"
```

Check the metric:

```promql
sum(rate(eventops_upstream_requests_total{outcome="failure"}[5m]))
by (service, upstream_service, operation)
```

Restore Notification Service:

```powershell
docker compose `
  -f compose.yaml `
  -f compose.observability.yaml `
  up -d notification-service
```

## 6. Stop the stack

To stop containers while preserving database and observability data:

```powershell
docker compose `
  -f compose.yaml `
  -f compose.observability.yaml `
  down
```

Do not use `down -v` unless you intentionally want to delete the stored PostgreSQL, Loki, Prometheus, and Grafana volumes.

## 7. Presentation checklist

For a 10-minute demonstration, show these in order:

1. Architecture: Nginx, three services, three databases, and the monitoring stack.
2. A request through Nginx with `X-Request-ID`.
3. The same request in Loki across multiple services.
4. Prometheus targets and the Grafana dashboard.
5. The Notification Service failure demo and the resulting log/metric evidence.
6. `/live` versus `/health`, explaining that readiness includes database connectivity.
