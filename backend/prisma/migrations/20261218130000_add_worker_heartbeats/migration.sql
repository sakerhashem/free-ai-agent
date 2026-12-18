CREATE TABLE "TaskWorkerHeartbeat" (
    "workerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "activeTaskCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHeartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "TaskWorkerHeartbeat_pkey" PRIMARY KEY ("workerId")
);

CREATE INDEX "TaskWorkerHeartbeat_status_lastHeartbeatAt_idx"
ON "TaskWorkerHeartbeat"("status", "lastHeartbeatAt");
