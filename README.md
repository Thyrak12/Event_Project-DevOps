# EventOps

EventOps contains three Express services with separate PostgreSQL databases. Nginx is the local API entry point. Each service emits JSON request logs with an `X-Request-ID`.

## Run the full stack

From `eventops/` in PowerShell, set a local service token and start Compose.

```powershell
$env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()
docker compose up --build -d --wait
.\scripts\smoke.ps1
docker compose down
```

Alternatively, copy the root `.env.example` to `.env` and set the token there. Run Compose commands in the same shell if using the environment variable. Set `API_PORT` to change the loopback gateway port and pass the new URL to the smoke script with `-BaseUrl`.

Nginx serves `http://127.0.0.1:8080`, routes `/api/events`, `/api/tasks` and `/api/notifications`, and blocks public access to `/api/notifications/internal`. The three service and database ports stay on the Docker network. Each application runs its Prisma migration after its database passes the health check. Compose waits for application health before starting Nginx. Stopping Compose retains the database volumes.

## Run services directly

Use the database-only commands below with `compose.dev.yaml` to publish each database on loopback. The Compose configuration requires the shared token even when starting only a database, so define it in the root `.env` or in each shell before running Compose.

Use Node.js 22 and Docker with Compose. In PowerShell, run the following from `eventops/`.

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

Run these commands from `eventops/` in a separate PowerShell session. Set `NOTIFICATION_INTERNAL_TOKEN` to a shared secret that Task Service will also use.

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

Start Event Service and Notification Service first. In a separate PowerShell session from `eventops/`, use the same `NOTIFICATION_INTERNAL_TOKEN` as Notification Service and run:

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
- [ ] Verify the stack and smoke script on a working Docker engine.
- [ ] Add CI/CD, observability, and the failure demo.
