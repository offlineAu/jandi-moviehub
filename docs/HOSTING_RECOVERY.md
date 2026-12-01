# Hosting recovery investigation

Investigated 2026-12-01. Budget confirmed by the user: free services only.
Recovery update: the API now uses Aiven Valkey on the `free-1` plan in Singapore.
Render's API and the frontend-proxied readiness endpoint both returned HTTP 200 with
Postgres and Redis up. The previous Render Key Value instance remains suspended.
The following investigation records the original failure and recovery options.

## Confirmed failure

Read-only Render CLI inspection returned:

| Component                                  | Observed state                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| Vercel frontend                            | Public homepage returned HTTP 200                                       |
| Render API `srv-dbli9o942hec738afj7g`      | `not_suspended`, Free, Singapore; process fails during startup          |
| Render Redis `red-dbli9du1egvs73fcdhd0`    | `suspended`, Free                                                       |
| Render resolver `srv-dboq7as9v7es7382evq0` | `not_suspended`, Free, Singapore; functionality not tested              |
| Neon database                              | Existing deployment documented; independent database health not checked |

API logs around 11:56 UTC showed repeated Redis `connect ECONNREFUSED` errors,
`MaxRetriesPerRequestError`, process exit status 1, and an instance restart.
Initial direct API readiness and frontend-proxied readiness requests timed out after 20 seconds.
The homepage being available does not establish backend health.

The current evidence identifies suspended Redis as the immediate startup blocker. It does
not establish why Render suspended Redis or prove there are no further failures after Redis
is restored. Check Render's Redis dashboard Events and suspension email for that reason.

## Why Redis cannot simply be removed

- `apps/api/src/main.ts` awaits Redis adapter connection before listening for HTTP traffic.
- `apps/api/src/redis/redis.module.ts` uses standard TCP/TLS Redis through `ioredis`.
- `apps/api/src/realtime/io-adapter.ts` uses Redis Pub/Sub for Socket.IO.
- `apps/api/src/realtime/playback.service.ts` uses Lua for authoritative playback state.
- `apps/api/src/queue/timer-queue.service.ts` embeds a BullMQ worker in the API process.
- Rate limits, catalog caches, presence, and single-use WebSocket tickets also use Redis.

The replacement needs Redis-compatible commands, Lua, Pub/Sub, blocking queue connections,
and a suitable memory policy. An HTTP-only key/value service is insufficient. Setting
`QUEUE_WORKERS=false` does not remove the other dependencies and disables timer processing.

## Recommended order

1. Keep the existing Vercel frontend and Neon Postgres database.
2. Create an **Aiven Free Valkey** service and validate it with the existing API.
3. Replace Render API's `REDIS_URL`, restart/redeploy on the existing Free plan, and check
   readiness. This is the smallest recovery and keeps the current API URL.
4. If Render remains unusable, evaluate **Koyeb Free** for the API, subject to the signup
   billing caveat below. Keep Aiven for Redis-compatible storage.
5. Pursue Oracle signup support separately; it need not block the Redis replacement.

Aiven is a researched candidate, not a deployment tested with this repository. Its free
Valkey plan has one node, 1 GB RAM with 50% `maxmemory`, backups, and no card requirement.
It can be powered off for inactivity and its location can change. The pricing page says
the specific cloud/region cannot be selected. Measure latency, especially with Neon in
Singapore. Aiven documents `ioredis` connection using its service URI, and BullMQ documents
Valkey compatibility. Retain `noeviction`; confirm it in the actual service settings.

Sources: [Aiven Free Valkey](https://aiven.io/docs/products/valkey/concepts/valkey-free-tier),
[Aiven regions and pricing](https://aiven.io/pricing/valkey),
[ioredis connection](https://aiven.io/docs/products/valkey/howto/connect-node),
[memory policy](https://aiven.io/docs/products/valkey/concepts/memory-usage),
[BullMQ compatibility](https://docs.bullmq.io/quick-start).

## Smallest recovery: Aiven plus existing Render API

1. Sign up at Aiven and explicitly create the **Free Valkey** service, rather than a
   temporary paid-plan trial. Keep credentials in provider settings, never in Git or chat.
2. Copy the TLS service URI into Render API's `REDIS_URL` secret. Use the actual
   `rediss://...` URI and port supplied by Aiven. Keep certificate verification enabled.
3. Preserve the API's existing database, frontend origins, signing secret, mail and optional
   integration settings. Save and restart/redeploy the API on **Free**.
4. Verify direct `/api/v1/health/ready` returns 200 and reports both database and Redis up.
   Then verify the same path through `https://jandi-moviehub.vercel.app`.
5. Test login, room creation, two-browser chat and play/pause sync, a delayed room timer,
   and reconnect after an API restart. Readiness alone does not test Pub/Sub or BullMQ.

`render.yaml` currently derives `REDIS_URL` from the suspended Render service using
`fromService`. Before using a future Blueprint sync, replace that binding with an externally
supplied secret (`sync: false`), or it could restore the old dependency. Do not remove the
old datastore until the new service is validated and any recoverable state is considered.

Starting with a fresh Redis loses cached data, pending jobs, and live presence. Playback has
a Postgres fallback; pending timers need application-level review/retry. Do not reset or
reseed the production database as part of this recovery.

Render also has shared free usage limits, and this repository provisions two web services
(API and resolver). Review usage for both. The suspension reason was not retrieved here.
Moving Redis outside Render introduces additional public-network traffic, so recovery on
Render is not a guarantee against future free-tier limits.

Source: [Render free service limits](https://render.com/docs/free).

## Alternative API host: Koyeb Free

Koyeb documents one free web instance per organization: 512 MB RAM, 0.1 vCPU, Frankfurt or
Washington, D.C., no persistent volume, and sleep after one hour without traffic. This is
a candidate for an interactive demo; scheduled timers cannot execute while the API sleeps.
Cross-region latency and memory usage need testing. It cannot provide a second free instance
for the optional resolver, so resolver hosting remains a separate decision.

**Signup billing caveat:** Koyeb requires a card, documents a $29 temporary authorization
hold, and says its signup defaults to a paid Pro plan with a prorated charge. For a strict
$0 budget, proceed only if onboarding explicitly offers Starter with the free instance
without purchasing Pro. If it requires a paid signup, discard this option. Downgrading after
a charge does not satisfy a zero-budget requirement.

Deployment outline if free onboarding is available:

1. Use the repository root as build context and
   `infrastructure/docker/railway-api.Dockerfile` as the Dockerfile. Despite its name, it
   builds a normal Node container and retains Prisma tooling. The Railway JSON configuration
   does not configure Koyeb; set Koyeb's deployment fields explicitly. Container build was
   not verified locally because Docker is unavailable.
2. Expose the API's configured port (4000) over HTTP and use
   `/api/v1/health/ready` for health checks. Start one instance.
3. Supply pooled Neon `DATABASE_URL`, Aiven TLS `REDIS_URL`, `NODE_ENV=production`,
   `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `ENABLE_DEV_ROUTES=false`, and
   `NODE_OPTIONS=--max-old-space-size=384` as the initial runtime heap setting.
4. Set `WEB_ORIGINS` and `PUBLIC_WEB_URL` to the existing Vercel HTTPS origin;
   set `PUBLIC_API_URL` to the new API HTTPS origin. Preserve `MEDIA_SIGNING_SECRET`,
   Resend credentials and optional integration flags. Leave `QUEUE_WORKERS=true`.
5. Apply production migrations once using `prisma migrate deploy` with the direct Neon
   connection before rollout. The Dockerfile's default command does not run migrations;
   use a supported release job or controlled one-off migration process. Never use reset.
6. Set Vercel's `API_INTERNAL_URL` and `NEXT_PUBLIC_WS_URL` to the new API HTTPS origin
   and rebuild/redeploy the frontend. Both values affect the frontend build, including CSP
   and WebSocket routing. Keep cookie handling and single-use WebSocket tickets as designed.
7. Repeat the functional checks above, including WebSocket upgrades and timers. Keep the
   old frontend deployment available for rollback until validation passes.

The existing `/tmp/jandi-storage` setup remains ephemeral. Account recovery and room sync
can be tested without solving uploaded-media storage, but uploads need persistent external
storage before they can be relied upon. Resend's unverified test sender still restricts
delivery to the account email; changing hosting does not fix public signup/reset email.

Sources: [Koyeb free instance limits](https://www.koyeb.com/docs/reference/instances),
[Koyeb signup and billing](https://www.koyeb.com/docs/faqs/pricing).

## Other candidates

| Option                | Assessment for this project                                                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upstash Free Redis    | Supports BullMQ over TLS, but 500,000 commands/month is a risk for continuous queue checks and room heartbeats. At 30 days this averages about 0.19 commands/second. Measure before choosing; use its Redis endpoint, not REST credentials. |
| Redis Cloud Free      | Backup candidate: 30 MB, 30 connections, 100 ops/second and 5 GB monthly bandwidth. Catalog caches and queue history share that small memory budget. Validate memory policy, TLS availability and actual command compatibility.             |
| Railway Free          | $1 monthly usage credit is not an assurance that this continuously polling API plus Redis can run for the whole month. Do not treat trial credits as sustainable free hosting.                                                              |
| Oracle Always Free VM | Potential host for API plus Redis, but account creation currently blocks it. VM capacity and ongoing operations would still need evaluation.                                                                                                |

Sources: [Upstash pricing](https://upstash.com/pricing/redis),
[Upstash BullMQ](https://upstash.com/docs/redis/integrations/bullmq),
[Redis Cloud limits](https://redis.io/docs/latest/operate/rc/subscriptions/view-essentials-subscription/essentials-plan-details/),
[Railway pricing](https://railway.com/pricing).

## Oracle signup failure after card verification

The user recalls a generic error after card verification. The exact error is unavailable,
so the cause cannot be diagnosed. A successful bank verification is not proof that Oracle
finished provisioning the cloud account.

1. Check for an account-creation email and try signing in to the cloud account before
   submitting another registration.
2. For a browser failure, retry once with a clean browser session, extensions disabled,
   and a normal connection without a VPN. This is general troubleshooting, not a proven fix.
3. Confirm the entered billing details match the card and that the card meets Oracle's
   requirements. Oracle excludes virtual, single-use and prepaid cards.
4. If it fails again, retain the exact error, approximate timestamp and signup email, and
   contact **Oracle Cloud Support using the Chat link in Oracle's menu bar**. Ask them to
   check failed signup after successful card verification. Do not send card numbers/CVV.

Oracle explicitly directs signup problems to that chat. Its FAQ says card authorization
holds are usually removed by the bank in three to five days. Do not create multiple free
accounts as a workaround; Oracle permits one free account per person.

Source: [Oracle Free Tier signup FAQ](https://www.oracle.com/cloud/free/faq/).
