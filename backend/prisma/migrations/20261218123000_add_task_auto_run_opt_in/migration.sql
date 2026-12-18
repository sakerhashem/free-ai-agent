ALTER TABLE "AgentTask"
ADD COLUMN "autoRun" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "AgentTask_autoRun_status_nextRunAt_idx"
ON "AgentTask"("autoRun", "status", "nextRunAt");
