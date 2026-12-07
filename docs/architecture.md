# EventOps microservices architecture

EventOps extends the existing four Express services, the Next.js workspace, and the Nginx gateway. Each service builds and deploys independently. Service URLs, verification keys, and database credentials are configured at runtime.

## Service boundaries

| Service | Owns | Runtime dependencies |
| --- | --- | --- |
| Authentication and User | Profiles, password digests, signed access tokens, rotating refresh sessions | Auth PostgreSQL |
| Event | Event details, owner and member roles, event timeline, outbox | Event PostgreSQL, Auth REST for invited user validation, RabbitMQ publisher |
| Task | Task data, assignment and progress, deadline reminder schedule, outbox | Task PostgreSQL, Event REST for authorization and membership, RabbitMQ publisher |
| Notification | Recipient inbox, delivery deduplication, unread state and private sockets | Notification PostgreSQL, RabbitMQ consumer |

Nginx forwards HTTP and WebSocket traffic. Service-internal routes use a separate service credential and are excluded from the public gateway. Access tokens use an asymmetric signature with an Auth-owned private key. Every service verifies the signature, issuer, audience, subject, expiration, and token purpose. The browser keeps the access token in memory and receives a rotating refresh token in an HttpOnly same-site cookie.

Owners edit and delete events and manage members and roles. Owners and managers create, assign, edit, and delete tasks. Members can read event tasks and change the status of tasks assigned to them. Server queries use authenticated user IDs and Event Service membership. Assignment to an unrelated user fails. A removed member loses access to the event and its tasks.

```mermaid
flowchart LR
  browser["Next.js browser workspace"] --> gateway["Nginx gateway"]
  gateway --> auth["Authentication and User"]
  gateway --> ev["Event Service"]
  gateway --> task["Task Service"]
  gateway --> inbox["Notification Service"]
  ev -->|"Verify invited user"| auth
  task -->|"Verify roles and membership"| ev
  auth --> adb[("Auth PostgreSQL")]
  ev --> edb[("Event PostgreSQL")]
  task --> tdb[("Task PostgreSQL")]
  inbox --> ndb[("Notification PostgreSQL")]
  ev -->|"Confirmed outbox publish"| broker["RabbitMQ"]
  task -->|"Confirmed outbox publish"| broker
  broker -->|"Durable notifications queue"| inbox
  inbox -->|"Authenticated Socket.IO via Nginx"| browser
```

## Database schemas

Each database owns its transactions. UUIDs referencing another service are values with no cross-database foreign key.

### Auth
```mermaid
erDiagram
  USER ||--o{ REFRESH_SESSION : authenticates
  USER {
    uuid id PK
    string name
    string email UK
    string passwordHash
  }
  REFRESH_SESSION {
    uuid id PK
    uuid userId FK
    uuid familyId
    datetime expiresAt
    datetime revokedAt
  }
```

### Event
```mermaid
erDiagram
  EVENT ||--o{ EVENT_MEMBER : includes
  EVENT ||--o{ EVENT_ACTIVITY : records
  EVENT {
    uuid id PK
    uuid createdBy
    string name
    string description
    string location
    datetime startDate
    datetime endDate
    string status
  }
  EVENT_MEMBER {
    uuid eventId PK
    uuid userId PK
    string role
  }
  EVENT_ACTIVITY {
    uuid id PK
    uuid eventId FK
    uuid actorId
    string type
    datetime createdAt
  }
  EVENT_OUTBOX {
    uuid id PK
    json envelope
    datetime publishedAt
  }
```

### Task
```mermaid
erDiagram
  TASK {
    uuid id PK
    uuid eventId
    uuid createdBy
    uuid assigneeId
    string title
    string description
    string status
    string priority
    datetime dueDate
    datetime reminderQueuedAt
    datetime createdAt
    datetime updatedAt
  }
  TASK_OUTBOX {
    uuid id PK
    json envelope
    datetime publishedAt
  }
```

### Notification
```mermaid
erDiagram
  NOTIFICATION {
    uuid id PK
    uuid recipientUserId
    uuid sourceEventId UK
    string type
    string title
    string message
    uuid referenceEntityId
    uuid eventId
    boolean isRead
    datetime createdAt
  }
```

Existing PostgreSQL data stays in place. Unowned legacy events and notifications without a registered recipient are excluded from authenticated views. Existing passwordless profiles require an operator-managed migration before they can become accounts. Registration cannot claim a passwordless profile or inherit its historical identity.

## REST contracts

Request bodies are validated. Responses use `{ success, data, requestId }` or `{ success: false, error: { code, message }, requestId }`. Updates return the saved record unless indicated otherwise. Deletes return HTTP 204.

| Methods | Public route | Contract |
| --- | --- | --- |
| POST | `/api/auth/register`, `/api/auth/login` | Accept identity credentials, return the user and access token, set refresh cookie |
| POST | `/api/auth/refresh`, `/api/auth/logout` | Rotate or revoke refresh session |
| GET, PATCH | `/api/auth/me` | Get the signed-in user or change their display name |
| GET | `/api/users?email=...` | Find an account for an invitation by exact email |
| GET, POST | `/api/events` | List membership-scoped events or create an event with owner membership |
| GET, PUT, DELETE | `/api/events/:id` | Read event or make owner changes |
| GET, POST | `/api/events/:id/members` | List members or invite an existing user with Member or Manager role |
| PATCH, DELETE | `/api/events/:id/members/:userId` | Set a role or remove a member |
| GET | `/api/events/:id/timeline` | List event activity |
| GET, POST | `/api/tasks` | Filter tasks by authorized event, assignee, status, or priority. Create an event task with `assigneeId`. |
| GET, PUT, DELETE | `/api/tasks/:id` | Read, modify, or delete a task with event-role enforcement |
| PATCH | `/api/tasks/:id/status` | Set progress with role and assignment enforcement |
| GET | `/api/notifications`, `/api/notifications/unread-count` | Read the authenticated recipient's inbox or unread count |
| PATCH | `/api/notifications/:id/read`, `/api/notifications/read-all` | Set read or unread status or mark the entire inbox read |

Task statuses are `TODO`, `IN_PROGRESS`, `IN_REVIEW`, and `COMPLETED`. Priorities are `LOW`, `MEDIUM`, `HIGH`, and `URGENT`. The Task Service uses service-authenticated Event endpoints for membership and the caller's event scope. Notification sockets join a room derived from the verified access token subject.

## Domain event contracts

RabbitMQ topic exchange `eventops.domain` uses the event type as the routing key. The envelope is versioned and contains `id`, `type`, `version`, `occurredAt`, `requestId`, `eventId`, `actorId`, and `data`. IDs are UUIDs. Timestamps are UTC. Publishers keep authoritative data in their own stores. Producers never publish passwords, tokens, or email addresses.

| Event | Producer | Data |
| --- | --- | --- |
| `event.created` | Event | `eventName` |
| `event.member.invited` | Event | `userId`, `role`, `eventName` |
| `event.member.removed` | Event | `userId`, `role`, `eventName` |
| `task.created` | Task | `taskId`, `title`, optional `assigneeId` |
| `task.assigned`, `task.reassigned` | Task | `taskId`, `title`, `assigneeId`, optional `previousAssigneeId` |
| `task.status.updated`, `task.completed` | Task | `taskId`, `title`, `status`, `previousStatus`, optional `assigneeId` |
| `task.deadline.reminder` | Task | `taskId`, `title`, `assigneeId`, `dueDate` |

Event and task writes commit the outbox rows in the same database transaction. Relay workers retry unpublished rows and mark them published only after RabbitMQ confirms them. Notification processing uses durable queues, bounded retries, dead-letter routing, acknowledgement after persistence, and unique source event IDs. The task reminder worker selects unfinished assigned tasks nearing their deadline and records the reminder in the same transaction as the outbox row. Socket events update live inboxes. The stored inbox is authoritative on reconnect.

```mermaid
sequenceDiagram
  participant UI as Authenticated browser
  participant T as Task Service
  participant E as Event Service
  participant D as Task database
  participant R as RabbitMQ
  participant N as Notification Service
  participant I as Notification database
  UI->>T: Save task and assignee
  T->>E: Check actor role and assignee membership
  E-->>T: Membership result
  T->>D: Commit task and outbox event
  T-->>UI: Return saved task
  T->>R: Publish persisted outbox event
  R-->>T: Confirm publish
  R->>N: Deliver assignment event
  N->>I: Insert by unique source event ID
  N-->>R: Acknowledge delivery
  N-->>UI: Emit to verified recipient room
```

### Session rotation

```mermaid
sequenceDiagram
  participant UI as Browser
  participant A as Auth Service
  participant D as Auth database
  participant S as Event Service
  UI->>A: Sign in with email and password
  A->>D: Load profile and password digest
  A->>D: Create refresh session
  A-->>UI: Access token and HttpOnly refresh cookie
  UI->>S: Bearer access token
  S-->>UI: Membership-scoped data
  UI->>A: Refresh with cookie
  A->>D: Revoke old session and commit replacement
  A-->>UI: New access token and refresh cookie
```

## Repository layout and implementation order

```text
frontend/                     Next.js workspace and client-side session
services/user-service/        Auth, profiles, refresh sessions
services/event-service/       Events, roles, timeline, publisher
services/task-service/        Tasks, publisher, deadline worker
services/notification-service/ Inbox, consumer, Socket.IO
packages/                     Shared HTTP, auth, domain-event and observability utilities
infrastructure/               Nginx and broker configuration
docs/                         Architecture and OpenAPI
scripts/                      Local setup, seed and acceptance checks
.github/workflows/            Build and integration CI
```

1. Keep the existing gateway and independent containers, add RabbitMQ and runtime key setup.
2. Add account registration, authentication, token rotation, and profile updates.
3. Move active membership decisions to Event Service and enforce event visibility.
4. Update task schema and authorize all task writes through event access checks.
5. Attach outboxes and define broker topology and lifecycle.
6. Store and emit recipient notifications, including reminders and offline history.
7. Add the authenticated workspace, event details, member-only assignments, task views, and inbox.
8. Verify authorization, delivery, failure recovery, and a clean Docker deployment. CI builds and runs checks on each change.
