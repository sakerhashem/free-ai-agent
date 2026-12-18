CREATE TABLE "AgentTaskEvent" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentTaskEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentTaskEvent_taskId_createdAt_idx" ON "AgentTaskEvent"("taskId", "createdAt");

ALTER TABLE "AgentTaskEvent"
ADD CONSTRAINT "AgentTaskEvent_taskId_fkey"
FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
