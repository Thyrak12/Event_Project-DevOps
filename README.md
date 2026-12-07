# EventOps

EventOps contains three Express services with separate PostgreSQL databases. Nginx is the local API entry point. Each service emits JSON request logs with an `X-Request-ID`.

## Run the full stack

From the repository root in PowerShell, set a local service token and start Compose.

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()
docker compose up --build -d --wait
.\scripts\smoke.ps1
docker compose down
```

## CI/CD

GitHub Actions uses the Node.js version in `.nvmrc` to install dependencies, build, and run the HTTP contract tests on pull requests and pushes to `main`. Require the **Build and test** check in the branch rules for `main` to gate merges.

After those checks pass on `main`, the release job builds the three Linux amd64 service images and runs [the API smoke test](scripts/smoke.ps1) against a disposable Compose stack. It pushes the tested images to GHCR as `ghcr.io/<owner>/eventops-<service>-service:<commit-sha>`. The run artifact named `eventops-release-<attempt>` contains the exact image digests and matching Compose and Nginx configuration.

### Staging deployment

Create a GitHub Actions environment named `staging`. Prepare a reachable Linux amd64 host with Bash, curl, Docker, and a Compose version that supports `!reset`. Give the SSH deploy user Docker access and a writable staging directory. Put a `.env` file in that directory with `NOTIFICATION_INTERNAL_TOKEN` and, optionally, `API_PORT`. If the GHCR packages are private, log that user into GHCR on the host with read access to the packages.

| Environment setting | Kind | Value |
| --- | --- | --- |
| `STAGING_SSH_HOST` | Variable | Hostname or IPv4 address for SSH on port 22 |
| `STAGING_SSH_USER` | Variable | SSH deploy user |
| `STAGING_DIRECTORY` | Variable | Absolute path on the host, defaults to `/opt/eventops` |
| `STAGING_SSH_PRIVATE_KEY` | Secret | Private key for the deploy user |
| `STAGING_SSH_KNOWN_HOSTS` | Secret | Verified OpenSSH known-hosts entry for the host |

Run **Deploy EventOps staging** from `main` with the CI run ID and attempt number to deploy a published release manually. Set the repository variable `EVENTOPS_STAGING_ENABLED` to `true` to deploy automatically after each successful publish.

Staging uses the `eventops-staging` Compose project and publishes the gateway on the host’s loopback address. Deployment waits for Compose health checks and verifies the gateway and all three collection routes. If activation fails, it attempts to restore the previous healthy release. To roll back manually, select an earlier CI run and attempt whose artifact is still available. Keep database migrations compatible with the release you may need to restore.

## Run the observability stack

Start the application together with Prometheus, Loki, Grafana, and Alloy from the
project root:

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()
docker compose -f compose.yaml -f compose.observability.yaml up --build -d --wait
```

For the complete manual testing and presentation procedure, see
[observability/Run_test.md](observability/Run_test.md). The implementation and
signal definitions are summarized in [observability/README.md](observability/README.md).

The monitoring endpoints are bound to loopback for local use:

| Component | URL |
| --- | --- |
| Grafana | `http://127.0.0.1:3000` |
| Prometheus | `http://127.0.0.1:9090` |
| Loki readiness | `http://127.0.0.1:3100/ready` |
| Alloy UI | `http://127.0.0.1:12345` |

Grafana automatically provisions the `EventOps Observability Overview` dashboard
from `observability/grafana/dashboards`. It contains request rate, HTTP 5xx rate,
p95 latency, service availability, upstream failures, Node.js process CPU and memory, and
centralized warning/error logs. Prometheus alert rules are loaded from
`observability/prometheus/alerts.yml` and can be viewed at
`http://127.0.0.1:9090/alerts`.

Grafana is provisioned with Prometheus and Loki data sources. The local Grafana
credentials are `admin` / `admin`. Prometheus scrapes the three internal service
`/metrics` endpoints, while Alloy discovers Docker containers and forwards their
logs to Loki. The Docker socket mount is required for local container log
collection; use a restricted monitoring host or another collector arrangement in
production.

Each application exposes `/live` for process liveness and `/health` for database
readiness. The Compose health checks use `/health`, so a service can be alive while
still correctly reporting that its database is not ready.

Run the observability contract and correlation checks with:

```powershell
.\scripts\observability-smoke.ps1
```

Add `-FailureDemo` to stop Notification Service temporarily, create an assigned
task, verify `notificationDelivered: false`, and restore the service:

```powershell
.\scripts\observability-smoke.ps1 -FailureDemo
```

Alternatively, copy the root `.env.example` to `.env` and set the token there. Run Compose commands in the same shell if using the environment variable. Set `API_PORT` to change the loopback gateway port and pass the new URL to the smoke script with `-BaseUrl`.

Nginx serves `http://127.0.0.1:8080`, routes `/api/events`, `/api/tasks` and `/api/notifications`, and blocks public access to `/api/notifications/internal`. The three service and database ports stay on the Docker network. Each application runs its Prisma migration after its database passes the health check. Compose waits for application health before starting Nginx. Stopping Compose retains the database volumes.

## Run services directly

Use the database-only commands below with `compose.dev.yaml` to publish each database on loopback. The Compose configuration requires the shared token even when starting only a database, so define it in the root `.env` or in each shell before running Compose.

Use Node.js 22 and Docker with Compose. In PowerShell, run the following from the repository root.

```powershell
docker compose -f compose.yaml -f compose.dev.yaml up -d --wait event-db
Copy-Item services/event-service/.env.example services/event-service/.env
npm.cmd ci
npm.cmd run db:deploy -w @eventops/event-service
npm.cmd run build
npm.cmd start -w @eventops/event-service
```

If you already have PostgreSQL, create a dedicated Event Service database and role and set its connection string in `services/event-service/.env`. Compose binds the demo database to loopback port 5433.

In another terminal, run this smoke test.

```powershell
Invoke-RestMethod http://localhost:3001/health
$eventBody = @{
  name = 'University Tech Fair'
  startDate = '2026-12-10T02:00:00Z'
  endDate = '2026-12-10T10:00:00Z'
} | ConvertTo-Json
$created = Invoke-RestMethod http://localhost:3001/events -Method Post -ContentType 'application/json' -Body $eventBody
Invoke-RestMethod "http://localhost:3001/events/$($created.data.id)"
```

Run `npm.cmd test` for HTTP contract tests. Run `npm.cmd run test:integration -w @eventops/event-service` against a migrated development database to verify the same flow through Prisma and PostgreSQL.

Stop the service with Ctrl+C and run `docker compose down` to stop the database while retaining its volume.

Event routes include `GET /events`, `GET /events/:id`, `POST /events`, `PUT /events/:id`, and `DELETE /events/:id`. PUT accepts partial updates, and the resulting end date must be after the start date. Deletion returns `204` and retains existing tasks and notifications as history. New tasks for a deleted event are rejected.

## Run Notification Service

Run these commands from the repository root in a separate PowerShell session. Set `NOTIFICATION_INTERNAL_TOKEN` to a shared secret that Task Service will also use.

```powershell
docker compose -f compose.yaml -f compose.dev.yaml up -d --wait notification-db
Copy-Item services/notification-service/.env.example services/notification-service/.env
npm.cmd run db:deploy -w @eventops/notification-service
npm.cmd run build -w @eventops/notification-service
npm.cmd start -w @eventops/notification-service
```

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Check database readiness |
| POST | `/notifications/internal` | Create a notification with the `X-Internal-Token` header |
| GET | `/notifications` | List notifications with optional `recipient` and `isRead` filters |
| GET | `/notifications/:id` | Get a notification |
| PATCH | `/notifications/:id/read` | Mark a notification as read |

The service listens on port 3003. Its database has its own role and volume and is available locally on loopback port 5435. The internal POST expects `recipient`, `message`, `type`, and a UUID `relatedTaskId`. Supported types are `TASK_CREATED`, `TASK_ASSIGNED`, and `TASK_STATUS_CHANGED`. Keep the internal POST off the public reverse proxy when adding Nginx.

Run `npm.cmd run test:integration -w @eventops/notification-service` against its migrated development database.

## Run Task Service

Start Event Service and Notification Service first. In a separate PowerShell session from the repository root, use the same `NOTIFICATION_INTERNAL_TOKEN` as Notification Service and run:

```powershell
docker compose -f compose.yaml -f compose.dev.yaml up -d --wait task-db
Copy-Item services/task-service/.env.example services/task-service/.env
npm.cmd run db:deploy -w @eventops/task-service
npm.cmd run build
npm.cmd start -w @eventops/task-service
```

Task Service listens on port 3002. Its PostgreSQL database uses a separate role and volume on loopback port 5434.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Check Task database readiness |
| GET | `/tasks` | List all tasks |
| GET | `/tasks/:id` | Retrieve a task |
| GET | `/tasks/event/:eventId` | List tasks for an event |
| POST | `/tasks` | Validate the event and create a task |
| PUT | `/tasks/:id` | Update one or more editable fields, including assignment |
| PATCH | `/tasks/:id/status` | Update status |
| DELETE | `/tasks/:id` | Delete the task |

Create a task with `eventId` and `title`, plus optional `description`, `assignedTo`, `priority`, `status`, and `dueDate`. The event ID is fixed after creation. Priority defaults to `MEDIUM` and accepts `LOW`, `MEDIUM`, or `HIGH`. Status defaults to `TODO` and accepts `TODO`, `IN_PROGRESS`, or `COMPLETED`.

Assigned task creation, reassignment, and status changes notify the current assignee. Writes return `notificationDelivered: true` when all requested notifications succeed, `false` when any attempt fails, and `null` when no notification is needed. Task writes are committed before notification delivery. Failed notifications are logged with the request ID and have no automatic retry. Event lookup failures reject task creation before any write.

For the cross-service test, migrate three dedicated test databases, run `npm.cmd run build`, export their URLs as `EVENT_DATABASE_URL`, `DATABASE_URL` (Task), and `NOTIFICATION_DATABASE_URL`, then run `npm.cmd run test:integration -w @eventops/task-service`.

## Project checklist

- [x] Define the service boundaries, API contracts, and schemas.
- [x] Scaffold Event Service and its initial migration.
- [x] Implement health, create, and retrieve-by-ID routes.
- [x] Implement Notification Service and its database migration.
- [x] Implement Task Service and REST integration with Event and Notification services.
- [x] Complete Event CRUD.
- [x] Add service Dockerfiles, Compose, Nginx, and cross-service tests.
- [x] Define application metrics and the observability logging contract.
- [x] Add service `/metrics` endpoints and Prometheus scrape configuration.
- [x] Add Loki and Alloy centralized container log collection.
- [x] Add Grafana dashboards, Prometheus alert rules, and the observability smoke test.
- [x] Add liveness and readiness endpoints.
- [x] Add application process CPU and memory metrics to the dashboard.
- [x] Verify the full local stack and failure demonstration.
- [ ] Add a privileged host-level cAdvisor deployment only if the target environment requires host/container-level CPU and memory metrics.
