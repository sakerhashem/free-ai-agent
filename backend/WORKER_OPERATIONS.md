# Standalone task worker operations

The API server and the autonomous task worker are separate processes. The API server does not start the standalone worker automatically.

## Safe default

The standalone worker is disabled unless its own process environment contains:

```env
ENABLE_STANDALONE_TASK_WORKER=true
```

Keep this value unset or set to `false` until the worker is intentionally deployed and an operator has reviewed the queue. The embedded worker uses a separate setting, `ENABLE_EMBEDDED_WORKER`, which should remain `false` when using a separate worker service.

Even when the process is enabled, it only claims tasks whose `autoRun` field is explicitly `true`. Task-level approval and step-level approval gates remain enforced by the worker.

## Separate Render Background Worker

When deliberately enabling autonomous execution, create a separate Render Background Worker using:

- Root directory: `backend`
- Build command: `npm install && npx prisma generate`
- Start command: `npm run worker`
- Environment: the same required server-side database and provider secrets as the API service.
- Set `ENABLE_STANDALONE_TASK_WORKER=true` only on this background worker.
- Keep `ENABLE_EMBEDDED_WORKER=false` on the API service.
- Start with `TASK_WORKER_CONCURRENCY=1`; increase only after observing queue health and provider limits.

Do not set the activation flag on the API service. Do not enable the worker before reviewing queued tasks and confirming that only intended tasks have `autoRun=true`.

## Monitoring and shutdown

Use the API endpoints `GET /api/worker/status` and `GET /api/worker/readiness` to inspect worker heartbeats, queue counts, database connectivity, and worker configuration. A readiness response does not start the worker.

The worker handles SIGINT and SIGTERM, stops claiming new work, and waits for active work within its configured shutdown timeout. If shutdown exceeds that timeout, task leases expire so another worker can recover the task.

## Manual development

From `backend`, run:

```powershell
$env:ENABLE_STANDALONE_TASK_WORKER = "true"
npm run worker
```

Stop with Ctrl+C. Do not run this command against production unless autonomous execution has been explicitly approved.
