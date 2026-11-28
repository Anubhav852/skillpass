# SkillPass: Certificate Issuance and Verification Platform

> Assessment project. Runs fully locally with free, open-source tools. No cloud account, paid API or real personal data is needed. AWS appears only as a planning document in `DEPLOYMENT.md` and nothing is deployed.

**Status:** Part 1 (requirements and architecture). Nothing below is claimed as working until it is implemented and tested. See "Implementation status" at the end.

## 1. Requirements note

The fictional **Navodaya Skills Mission** trains about 12,000 people a month across 30 courses and more than 400 training centres. The system must:

- decide fairly who qualifies, using versioned course rules
- issue certificates quickly after approval
- record every decision in an append-only audit trail
- support public and partner verification

### 1.1 Actors and permissions

Seven actor categories (role types, not account counts): six human roles and one system-to-system role. WhatsApp, SMS, consumers, timers and workers are system components, not roles. Authorization is enforced in the backend, including row ownership and district/centre scope.

| Actor | Allowed actions |
|---|---|
| Training centre | Create batches for its own courses; upload attendance and marks; see outcomes and reasons; submit batches; track status; correct and resubmit returned batches |
| District officer | See assigned work in own district; approve, reject or return with a reason; hand work to a colleague. Approval needs two distinct officers |
| Quality team | Review flagged batches and record the outcome |
| State office | Create and version course rules; give final approval; see stuck work; record overrides with reasons; decide correction requests; cancel certificates; manage escalations |
| Candidate | See only their own certificates; download them securely; request a correction |
| Employer or public verifier | No login. Check a certificate by number or QR; receive minimal, non-sensitive data |
| Partner job portal | Partner API key; verify up to 1,000 numbers per request; per-partner limits; signed notifications for cancellation or replacement of certificates it checked |

### 1.2 Functional requirements (summary)

1. Course rules: minimum attendance, minimum marks, optional practical criteria. State office changes them without a code change. A rule version is immutable once used for a decision.
2. Centre uploads a spreadsheet and sees exact row-level errors. An invalid upload commits nothing.
3. The server computes qualification with reasons and records the exact rule version used.
4. A failing candidate gets a certificate only through a state-office override with a reason.
5. District review needs two distinct officers to agree, state office decides finally, and large batches get quality review.
6. Officers can hand pending work to a colleague. The outgoing officer loses authority immediately. Deadlines and escalation stop work sitting untouched.
7. After final approval: exactly one canonical certificate per qualifier, delivered by WhatsApp, with SMS fallback after repeated WhatsApp failure.
8. A worker restart during generation or delivery resumes without gaps or duplicates.
9. Approved correction creates a replacement; the old certificate becomes `REPLACED` and links to the new one; full audit history is kept.
10. State office can cancel a certificate. Verification reports the latest status and portals that checked it get signed notifications.
11. Public/QR verification needs no login. Partner bulk API returns one result per input, in input order.
12. Partner keys are isolated and rate-limited independently.
13. Users see authorized changes live via Server-Sent Events (SSE).

### 1.3 Acceptance scenarios (each becomes an automated test)

| # | Scenario |
|---|---|
| A1 | Upload with bad rows reports every affected row and leaves no partial data |
| A2 | A rule change does not affect decided batches; new batches use the new version; every decision names its rule version |
| A3 | Two simultaneous district approvals advance the batch once |
| A4 | Approving a batch with 75 qualifiers yields one canonical certificate each, and each candidate is reached by WhatsApp or SMS despite provider unreliability |
| A5 | A certificate worker crashing halfway resumes with no gaps or duplicate records |
| A6 | A workflow service outage does not interrupt public or partner verification; approvals committed just before the outage are not lost |
| A7 | Cancellation shows in later verification, and portals that checked the credential are notified even after an hour-long portal outage |
| A8 | Approved correction creates a valid replacement; the old one is replaced and points to it; history is retained |
| A9 | Officer leave with ten pending batches triggers reassignment or senior escalation before the deadline |
| A10 | Partner bulk verification of 1,000 IDs returns 1,000 results; over-limit traffic is throttled per partner |
| A11 | Verification read data can be rebuilt from the durable event record and gives the same answers |

### 1.4 Assumptions (not from the brief; all configurable)

| Topic | Local default | Why it is an assumption |
|---|---|---|
| Quality-review trigger | Batch has 50 or more candidates | Brief says "large" without a number. 50 means the 75-qualifier scenario (A4) exercises it |
| District SLA | 48 hours | Brief gives no durations |
| Quality SLA | 48 hours | Same |
| State SLA | 72 hours | Same |
| Escalation | Reminder at 75% of the deadline; auto-reassign to another officer in the district at 100%; if none is available, escalate to state office | Brief requires escalation but not its shape |
| District disagreement | If the two officers decide differently, the batch stays in `DISTRICT_REVIEW`, is flagged "disagreement" and appears in the state-office stuck-work view. State office can send it back for a new decision round | Brief does not define this path |
| WhatsApp retry | 3 attempts with exponential backoff, then SMS | Brief says "configured repeated failure" |
| SMS retry | 3 attempts, then the job is `EXHAUSTED` and shown to operators | Same |
| Webhook retry | Retries for at least 48 hours, backoff capped at 1 hour, then `EXHAUSTED` and visible to operators | Brief requires a one-day outage to be recoverable |
| Upload limits | CSV and XLSX, 5 MB, 2,000 rows | Not specified |
| Partner limits | 60 requests per minute per key; 1,000 IDs per request | Not specified |
| Public limits | 120 requests per minute per IP | Not specified |
| Login | Demo dropdown picks a seeded user; the backend still issues a real JWT (1 hour expiry) and checks roles and scope on every call | UI simplification requested by the author; backend security still follows the brief |
| Data | All names, phones and numbers are fictional seed data | Brief forbids real personal data |

### 1.5 Batch state machine

Legal transitions live in one place in the workflow service and are tested, including illegal ones.

```mermaid
stateDiagram-v2
    [*] --> DRAFT: centre creates and uploads
    DRAFT --> SUBMITTED: centre submits
    SUBMITTED --> DISTRICT_REVIEW: assigned to officers
    DISTRICT_REVIEW --> QUALITY_REVIEW: two officers approve and batch is large
    DISTRICT_REVIEW --> STATE_REVIEW: two officers approve and batch is not large
    DISTRICT_REVIEW --> RETURNED: district returns with reason
    DISTRICT_REVIEW --> REJECTED: district rejects with reason
    QUALITY_REVIEW --> STATE_REVIEW: quality passes
    QUALITY_REVIEW --> RETURNED: quality returns with reason
    STATE_REVIEW --> APPROVED: state approves
    STATE_REVIEW --> RETURNED: state returns with reason
    STATE_REVIEW --> REJECTED: state rejects with reason
    RETURNED --> DRAFT: centre edits
    APPROVED --> ISSUING: BatchApproved event consumed
    ISSUING --> ISSUED: all certificates issued
    REJECTED --> [*]
    ISSUED --> [*]
```

## 2. Architecture

### 2.1 Diagram

```mermaid
flowchart LR
    Centre[Training centre]
    Officers[District officers]
    Quality[Quality team]
    State[State office]
    Candidate[Candidate]
    Public[Employer or public]
    Partner[Partner portal]

    Web[React Vite web app]
    Workflow[Workflow API]
    WDB[(Workflow DB)]
    Bus[Redpanda broker]
    Cert[Certificate and verification API]
    CDB[(Certificate DB)]
    Redis[(Redis: cache and rate limits)]
    Files[(Private MinIO files)]
    Delivery[Delivery and webhook worker]
    DDB[(Worker DB)]
    WA[WhatsApp stand-in]
    SMS[SMS stand-in]
    Hook[Partner webhook stand-in]

    Centre --> Web
    Officers --> Web
    Quality --> Web
    State --> Web
    Candidate --> Web
    Web --> Workflow
    Web -->|download, cancel| Cert
    Workflow --> WDB
    WDB -->|outbox relay| Bus
    Bus --> Cert
    Cert --> CDB
    CDB -->|outbox relay| Bus
    Cert --> Files
    Public --> Cert
    Partner --> Cert
    Cert --> Redis
    Bus --> Workflow
    Bus --> Delivery
    Delivery --> DDB
    Delivery --> WA
    Delivery --> SMS
    Delivery --> Hook
    Hook --> Partner
```

Notes on what changed from the brief's sketch:

- The candidate never touches storage directly. The Certificate API checks ownership and then streams the PDF or returns a short-lived signed link.
- The Certificate service also publishes events (for example `CertificateIssued`), so it has its own outbox.
- The Workflow service consumes certificate events to move a batch from `ISSUING` to `ISSUED`.

### 2.2 Services and data ownership

| Service | Owns | Never touches |
|---|---|---|
| Web app (React, Vite, TypeScript) | Nothing durable. Calls APIs | Databases |
| Workflow API (Express, TypeScript) | Users and roles, scopes, courses, rule versions, batches, candidates, qualification results, approvals, handovers, correction requests, audit events, outbox, processed events | Certificate DB, Worker DB |
| Certificate API (Express, TypeScript) | Certificates, status, replacement links, QR identifiers, PDF files, partner keys and rate-limit config, check history, its own append-only certificate event log, outbox, processed events | Workflow DB, Worker DB |
| Delivery and webhook worker | Notification jobs and attempts, webhook subscriptions, webhook jobs and attempts, processed events | Workflow DB, Certificate DB |

Rules:

- One PostgreSQL server locally, but three databases with three separate roles and credentials. A service can only connect to its own database.
- Services talk through events (Redpanda) or public HTTP APIs, never through each other's tables.
- Events carry the data their consumers need. For example, `BatchApproved` includes the full list of qualifying candidates and their user IDs, because the Certificate service cannot query the workflow database.
- Public verification reads only the Certificate database, so a workflow outage does not affect it (A6).
- Redis is a cache and a counter store only. If it is down, verification reads PostgreSQL.
- Both APIs validate JWTs with a shared local HS256 secret from `.env`. Production would use asymmetric keys.

### 2.3 Event envelope

All events use this versioned envelope.

```json
{
  "eventId": "uuid",
  "eventType": "BatchApproved",
  "schemaVersion": 1,
  "aggregateType": "Batch",
  "aggregateId": "batch-uuid",
  "aggregateVersion": 7,
  "occurredAt": "2026-11-28T06:30:00.000Z",
  "correlationId": "uuid",
  "data": {}
}
```

Rules:

- **Delivery is at-least-once.** Consumers record `eventId` in `processed_events` (unique constraint) in the same transaction as the business effect.
- **Ordering:** Messages are keyed by `aggregateId` so one batch or certificate stays in order. Consumers compare `aggregateVersion` and ignore stale versions explicitly.
- **Outbox:** state change and outbox row are written in one transaction. A relay publishes to Redpanda and retries after broker recovery.
- **Retention:** each service keeps its own append-only event or audit table. These are never deleted. Redpanda topics are replay aids, not the system of record.

### 2.4 Event catalogue

| Event | Producer | Key | Consumers | Purpose |
|---|---|---|---|---|
| `RuleVersionPublished` | Workflow | courseId | Audit | New immutable rule version |
| `BatchSubmitted` | Workflow | batchId | Audit, SSE | Batch sent for review |
| `BatchHandedOver` | Workflow | batchId | Audit, SSE | Work moved between officers |
| `DistrictDecisionRecorded` | Workflow | batchId | Audit, SSE | One officer's decision |
| `QualityReviewCompleted` | Workflow | batchId | Audit, SSE | Quality outcome |
| `StateDecisionRecorded` | Workflow | batchId | Audit, SSE | Final decision, return or reject |
| `BatchApproved` | Workflow | batchId | Certificate | Carries qualifiers and rule version; triggers issuance |
| `CorrectionRequested` | Workflow | correctionId | Audit, SSE | Candidate asks for a change |
| `CorrectionApproved` | Workflow | certificateId | Certificate | Carries approved details; triggers replacement |
| `CorrectionRejected` | Workflow | correctionId | Audit, SSE | Request refused with reason |
| `CertificateIssued` | Certificate | certificateId | Delivery, Workflow | PDF stored; ready to deliver |
| `BatchIssuingCompleted` | Certificate | batchId | Workflow | All qualifiers have certificates; batch becomes `ISSUED` |
| `CertificateCancelled` | Certificate | certificateId | Delivery (webhooks) | Status is `CANCELLED` |
| `CertificateReplaced` | Certificate | certificateId | Delivery (webhooks), Workflow | Old is `REPLACED`; links to new |
| `CertificateChecked` | Certificate | partnerId + certificateId | Delivery | First check by a partner (deduplicated); builds the notify list |
| `NotificationExhausted` | Delivery | jobId | Operator view | Delivery gave up |
| `WebhookExhausted` | Delivery | jobId | Operator view | Webhook gave up |

Schemas, error codes, rate-limit headers and webhook signatures go into `openapi.yaml` during Part 5.

## 3. Technical decisions

This table is filled in as each component is added, with the reason for each choice. Planned stack: React, Vite, TypeScript, TanStack Query, React Hook Form, Zod, Tailwind and shadcn/ui; Node, Express, TypeScript; PostgreSQL with Prisma; Redpanda; Redis; MinIO; Vitest and Supertest.

## 4. Build, run and test

Written when the Docker Compose setup exists (Part 3).

## 5. Demo roles

Written when seed data exists.

## 6. Implementation status

| Area | Status |
|---|---|
| Requirements, assumptions, state machine, architecture, event catalogue | Written (Part 1) |
| Everything else | Not started |

## 7. Known limitations

None recorded yet. Limitations are added honestly as the build progresses.
