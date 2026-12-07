# EventOps observability verification

Start the authenticated workspace and monitoring stack from the repository root:

```sh
node scripts/setup.mjs
npm --prefix frontend ci
docker compose -f compose.yaml -f compose.observability.yaml up --build -d --wait
```

Use a disposable local project for tests that register accounts. Run `node scripts/e2e.mjs` to verify HTTP authorization, task assignments, RabbitMQ delivery, and private Socket.IO notifications. On PowerShell, run `./scripts/observability-smoke.ps1` to check Prometheus, Loki, Alloy, Grafana, and correlation IDs. Add `-FailureDemo` to stop Notification Service briefly and verify that a task saved during the outage still produces an inbox notification after recovery.

## Check a request

1. Open Grafana at [http://127.0.0.1:3000](http://127.0.0.1:3000) and select **EventOps Observability Overview**.
2. Register or sign in through the dashboard. Create an event and invite a member.
3. Copy the `X-Request-ID` for an API request from the browser Network panel.
4. In Grafana Explore, select Loki and query `{job="eventops"} |= "<request-id>"`.
5. Compare the gateway and service request logs. Task membership requests and domain envelopes carry the same correlation ID.

Inspect Prometheus at [http://127.0.0.1:9090/targets](http://127.0.0.1:9090/targets). The four Express targets should be up. Check HTTP volume, response statuses, latency, and Node.js runtime metrics in Grafana or Prometheus.

## Inspect asynchronous queues

```sh
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged
```

The main notification queue can accumulate during a consumer outage. The retry queue holds transient failures before redelivery. The dead-letter queue retains rejected envelopes and messages that exceeded their retry limit. Investigate the source failure before manually replaying a dead-letter message. The notification source-event key prevents a replay from creating a second inbox row.

Stop the monitoring stack and keep database volumes with `docker compose -f compose.yaml -f compose.observability.yaml down`.
