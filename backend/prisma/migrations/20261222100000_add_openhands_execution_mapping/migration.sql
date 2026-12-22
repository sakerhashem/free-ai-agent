ALTER TABLE "AgentTaskStep"
ADD COLUMN IF NOT EXISTS "openHandsExecutionId" TEXT;

CREATE TABLE "OpenHandsExecution" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "conversationId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "lastErrorCode" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpenHandsExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OpenHandsExecution_stepId_key" ON "OpenHandsExecution"("stepId");
CREATE UNIQUE INDEX "OpenHandsExecution_idempotencyKey_key" ON "OpenHandsExecution"("idempotencyKey");
CREATE UNIQUE INDEX "OpenHandsExecution_conversationId_key" ON "OpenHandsExecution"("conversationId");
CREATE INDEX "OpenHandsExecution_status_updatedAt_idx" ON "OpenHandsExecution"("status", "updatedAt");
CREATE INDEX "OpenHandsExecution_lastSyncedAt_idx" ON "OpenHandsExecution"("lastSyncedAt");

ALTER TABLE "OpenHandsExecution"
ADD CONSTRAINT "OpenHandsExecution_stepId_fkey"
FOREIGN KEY ("stepId") REFERENCES "AgentTaskStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;
