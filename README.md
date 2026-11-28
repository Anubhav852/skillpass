# SkillPass: Certificate Issuance and Verification

A local, free, open-source platform for the fictional Navodaya Skills Mission. It decides who qualifies, issues certificates, delivers them, and lets anyone verify them. Nothing is deployed to any cloud.

## 1. Requirements

Scale: about 12,000 trainees a month, 30 courses, 400+ training centres.
Goals: fair qualification, fast issuing, every decision recorded, public and partner verification.

| Actor | Can do |
|---|---|
| Training centre | Upload a batch (CSV), see who qualifies and why, submit, fix returned batches |
| District officer | Review batches of their own district; two different officers must approve |
| Quality reviewer | Reviews large batches |
| State office | Final approval, overrides with a reason, cancel certificates, manage partners, demo controls |
| Candidate | Sees only their own certificates, downloads the PDF, asks for a correction |
| Public verifier | No login. Scans a QR code and sees only the status |
| Partner portal | API key. Verifies up to 1,000 numbers per request, gets signed notifications |

WhatsApp, SMS, workers and timers are system parts, not users.

### Assumptions (the brief did not say)
- Quality review applies to large batches (50 or more candidates); the threshold is configurable in the workflow service.
- If the two district officers disagree, the batch stays in review and is flagged for resolution.
- WhatsApp is tried 3 times, then SMS is used.
- Deadlines and escalation are configurable in the workflow service; the defaults are assessment assumptions, not facts from the brief.

## 2. Architecture

```mermaid
flowchart LR
    Web[React web app] --> Workflow[Workflow API]
    Workflow --> WDB[(Workflow DB)]
    WDB -->|outbox relay| Bus[Redpanda]
    Bus --> Cert[Certificate and verification API]
    Cert --> CDB[(Certificate DB)]
    Cert --> Files[(MinIO private PDFs)]
    Cert --> Redis[(Redis cache and rate limits)]
    Bus --> Delivery[Delivery and webhook worker]
    Delivery --> WA[WhatsApp stand-in]
    Delivery --> SMS[SMS stand-in]
    Delivery --> Hook[Partner webhook stand-in]
    Public[Public] --> Cert
    Partner[Partner portal] --> Cert
```

| Service | Port | Owns |
|---|---|---|
| web (React + Vite) | 5173 | Screens only |
| workflow (Express) | 4011 | Users, courses and rule versions, batches, approvals, audit, outbox |
| certificate (Express) | 4002 | Certificates, status, verification, partner keys, PDFs |
| delivery (Node worker) | 4003 | Notification attempts, webhook subscriptions and attempts |
| simulators | 4010 | Fake WhatsApp, SMS and partner portal |

One PostgreSQL container with a separate database and user per service. No service writes another service's tables.

## 3. How events flow
1. A state-changing request writes the data and an outbox row in one transaction.
2. A relay publishes outbox rows to Redpanda and retries if the broker is down.
3. Consumers record each processed event id (unique constraint), so repeated events do nothing.
4. After final approval, the certificate service creates one certificate per qualifier (unique constraints stop duplicates), stores the PDF, and emits `CertificateIssued`.
5. The delivery worker saves a notification job first, then tries WhatsApp 3 times, then SMS.
6. Cancel or replace updates the certificate database first, then emits an event. Partners that checked that certificate get a signed webhook, retried until they recover.

### Event catalogue
Every event has: `eventId, eventType, schemaVersion, aggregateType, aggregateId, aggregateVersion, occurredAt, correlationId, data`.

| Event | Emitted when | Used by |
|---|---|---|
| BatchSubmitted | Centre submits a batch | Audit |
| DistrictDecisionRecorded | An officer decides | Audit |
| QualityReviewCompleted | Quality reviewer decides | Audit |
| BatchApproved | State office approves | Certificate service |
| CertificateIssued | A certificate is created | Delivery worker |
| CertificateCancelled | State office cancels | Webhook worker |
| CertificateReplaced | Correction approved | Webhook worker |

The exact payloads are in `services/workflow/src/outbox.ts`.

## 4. Technical choices
| Tool | Why |
|---|---|
| PostgreSQL + Prisma | Constraints stop duplicate certificates and double approvals; migrations are committed |
| Redpanda | Free Kafka-compatible broker; durable, ordered events |
| Redis | Cache and per-partner rate counters only. If Redis is down, PostgreSQL is used |
| MinIO | S3-compatible private PDF storage, free locally |
| Simulators | Deterministic fake providers: working, offline, failing, timeout, late report |
| Vitest + Supertest | Unit and API tests |
| qrcode.react + jsQR | Make and read QR codes in the browser |

## 5. Run and demo
See `SETUP.md`. Demo path: Centre EKM-01, District Officer 1 (Ernakulam), District Officer 2 (Ernakulam), State Office Admin 1, then a Candidate. All demo users are fictional (`@example.test`). API details are in `API.md`; the production plan is in `DEPLOYMENT.md`.

## 6. Tests
Run `npm test` from the repo root. Test files cover approvals, batches, escalation, the outbox relay and webhook signing. The results of the last full run are not recorded here; run the command to see them. Any acceptance scenario without a passing test should be treated as not proven.

## 7. Known limitations
- The demo login has no password prompt (flag `DEMO_LOGIN_ENABLED`); never enable it in production. Seeded users do have hashed passwords.
- Plain forms in the UI, not React Hook Form, Zod or shadcn/ui.
- The delivery service does not log each send; attempts are stored in its database.
- Stopping a service for the failure demo is a command (`docker compose stop workflow`), not a button.
- The Docker image uses Node 20 while the project asks for Node 22 (warning only).
- Production scale is only planned (`DEPLOYMENT.md`), not built or load-tested.
- Local test data from earlier runs can remain until `docker compose down -v`.