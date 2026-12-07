# EventOps

EventOps is an authenticated event and task workspace. The TypeScript Next.js dashboard talks to four independently deployable Express services through Nginx. Each service owns a PostgreSQL database. Event and task writes use transactional outboxes, RabbitMQ carries domain events, and the Notification Service stores a private inbox and delivers live updates through Socket.IO.

## Run locally

Install Node.js 22 and Docker with Compose. From the repository root, run:

```sh
node scripts/setup.mjs
docker compose up --build -d --wait
```

Open [EventOps](http://127.0.0.1:8080/), register, and create an event. Register a second account in another browser profile. From the event’s **Members** tab, invite that address, then assign the account a task. The recipient sees the assignment in **Notifications** and **My tasks**.

If the Docker VM reaches its memory limit during a build, use `docker compose --parallel 1 up --build -d --wait`.

Setup generates a local RSA key pair, a broker password, and an internal service credential in the ignored `.eventops/` and `.env` paths. It preserves existing values. Only Nginx is published by the base Compose configuration. Set `API_PORT` to change the loopback port. Turn on `COOKIE_SECURE=1` when serving through HTTPS and set `EVENTOPS_ORIGIN` to the public HTTPS origin.

`docker compose down` stops the containers and keeps PostgreSQL and RabbitMQ volumes. On an existing installation, the migrations preserve previously stored records. Events without an owner and old notifications without an authenticated recipient stay outside the authenticated workspace. An existing passwordless profile cannot sign in or be claimed through registration. Old production data needs an operator-reviewed identity and ownership mapping.

### Restore a legacy event

After confirming who controls the old profile and who should own the event, run the following from the Docker host. The first command takes a password over standard input and prints the account UUID. Skip it when the owner already has an authenticated account. The second command claims only an unowned event and preserves its existing tasks.

```sh
read -r -s legacy_password
printf '%s' "$legacy_password" | docker compose exec -T user-service node dist/activate-legacy.js user@example.com
unset legacy_password
docker compose exec event-service node dist/claim-legacy.js EVENT_UUID ACCOUNT_UUID
```

## Architecture and API

- [Service boundaries, schemas, domain events, diagrams, and implementation order](docs/architecture.md)
- [OpenAPI 3.1 contract](docs/openapi.json). When running locally, the [served contract](http://127.0.0.1:8080/openapi.json) can be imported into Swagger UI or an API client.
- [GitHub Actions](.github/workflows/ci.yml) builds and tests the stack. A verified `v*` tag publishes separately deployable images to GitHub Container Registry.

The UI offers event search, individual event workspaces, event-member roles, a task list and board, My Tasks, and a notification inbox. The Event Service is the authority for event membership. Owners control the event and its membership. Managers can manage its tasks. Members can see events they belong to and change the progress of tasks assigned to them. Invitations add a registered account immediately and create an in-app notification.

Assignment responses report the saved task. Notification delivery happens asynchronously. A successful save therefore remains valid when RabbitMQ is briefly unavailable. Notifications are stored by recipient and source event ID. The inbox is loaded again on sign-in and reconnect.

## Seed accounts

On a local stack, run the seed script. It creates two demo accounts, invites the member, and assigns a sample task. The script displays the generated passwords in your terminal.

```sh
node scripts/seed.mjs
```

Set `EVENTOPS_TEST_URL` to use a different local gateway URL. The seed script targets loopback addresses.

## Development and tests

```sh
npm ci
npm --prefix frontend ci
npm test
npm --prefix frontend run build
node scripts/e2e.mjs
```

Run the end-to-end test against a disposable local stack. It registers temporary accounts and verifies session rotation, event roles, assignment rules, RabbitMQ delivery, Socket.IO recipient isolation, offline history, reminders, and read state. To develop the UI with fast refresh, start the Compose API and run `npm --prefix frontend run dev`. Set `EVENTOPS_ORIGIN=http://127.0.0.1:3000` for the Auth Service if using the development browser origin, and `NEXT_PUBLIC_SOCKET_ORIGIN=http://127.0.0.1:8080` in `frontend/.env.local` for direct development Socket.IO connections.

On the same disposable stack, run `node scripts/broker-recovery.mjs` to verify that a task saved while RabbitMQ is down still generates a notification after RabbitMQ restarts.

The four service package scripts support independent build and start. Copy each service’s `.env.example` for a process running directly on the host. `compose.dev.yaml` publishes separate PostgreSQL ports and AMQP on loopback for that workflow. Mount the public verification key in each service and give only Auth the signing key.

## Observability

```sh
docker compose -f compose.yaml -f compose.observability.yaml up --build -d --wait
```

Grafana is available on [port 3000](http://127.0.0.1:3000) with the existing local `admin` / `admin` defaults. Prometheus runs on [port 9090](http://127.0.0.1:9090). Express services emit structured requests with correlation IDs and expose private metrics, readiness, and liveness endpoints. RabbitMQ is internal to the Compose network. The consumer uses the `eventops.notifications.dead` queue for messages that exhaust its retry policy.
