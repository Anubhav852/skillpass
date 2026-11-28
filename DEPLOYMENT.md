# Deployment plan (planning only)

> **Hypothetical. Nothing here is provisioned or deployed.** The local project is free.
> Running at the stated scale in production is **not free**. All costs below are estimates to be checked with the official AWS Pricing Calculator, not a bill.

## Scale to plan for
200,000 registered users, 20,000 daily active, 800 approved batches/hour, about 60,000 PDFs and 60,000 messages in the peak hour (about 17/second average, plan for bursts of several times that), 50 partner portals, up to 2 million verification lookups/day in bursts.

## Proposed hosting
| Part | Choice | Reason |
|---|---|---|
| Web app | S3 + CloudFront | Static files, cheap, fast |
| APIs and workers | Containers on ECS Fargate, behind a load balancer | No servers to manage; scale on CPU and queue size |
| PostgreSQL | RDS Multi-AZ, one database per service, read replica for verification | Failover; keeps read load off the writer |
| Broker | Managed Kafka (MSK) or keep Redpanda on containers | Same event model as local |
| Redis | ElastiCache | Cache and rate-limit counters |
| PDFs | S3, private, short-lived signed links | Local MinIO maps directly to S3 |
| Secrets | Secrets Manager | No secrets in images or code |
| Monitoring | CloudWatch + distributed tracing (OpenTelemetry) | Follow one correlation id across services |

## Scaling and bottlenecks
- Scale out: web, verification API, certificate workers, delivery workers (add consumers; partitions keyed by batch or certificate id).
- Bottlenecks: PDF rendering, WhatsApp/SMS provider rate limits, the database writer.
- Queue drain: 60,000 messages at provider limit X/sec takes 60,000 / X seconds; set worker count to match provider limits and let the queue absorb bursts.
- Verification is read-heavy: Redis cache plus a read replica; cache is evicted on cancel or replace and PostgreSQL stays the source of truth.

## Recovery
| Failure | What happens |
|---|---|
| Service crash | Orchestrator restarts it; consumers resume from the last committed offset; unique constraints prevent duplicate certificates |
| Broker outage | Outbox rows stay in the database; the relay publishes when the broker returns |
| Redis restart | Cache is rebuilt from PostgreSQL; rate limits reset briefly |
| WhatsApp outage | 3 tries, then SMS; failures stay visible to operators |
| SMS outage | Retries with backoff, then flagged for operator action |
| Partner webhook down for a day | Jobs are kept and retried with growing delays up to at least 24 hours; exhausted jobs are shown to operators, never dropped |
| Slow database | Verification served from cache and replica; slow work queued; autoscaling and alarms |

## Security
- Partner keys: only a hash is stored; rotate and revoke supported; a rate limit and quota per key so one partner cannot slow the others.
- Public endpoints are rate-limited and return minimal data.
- PDFs are private; downloads need ownership checks or a short-lived signed link.
- Webhooks are signed with HMAC and include a timestamp and event id.

## Rough monthly cost
Do not trust a made-up number. To estimate:
1. Open the AWS Pricing Calculator.
2. Pick one region (for example ap-south-1).
3. Enter: Fargate tasks (CPU, memory, count), RDS Multi-AZ instance and storage, MSK or broker, ElastiCache, S3 storage and requests (about 60,000 PDFs per peak hour), CloudFront traffic, and monitoring.
4. Add provider costs separately: WhatsApp and SMS are charged per message, so about 12,000 trainees a month times messages sent.
5. Record the total and the assumptions here.

## Trade-offs and cheaper options
- Cheaper: one Postgres instance with separate schemas, a single small broker, fewer replicas.
- Simpler: a managed queue instead of Kafka if ordering per batch is not needed.
- Cost of simplicity: weaker isolation and less headroom for bursts.