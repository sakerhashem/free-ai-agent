-- CreateTable
CREATE TABLE "AgentProject" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentProjectMemory" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'note',
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentProjectMemory_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN "projectId" TEXT;

-- CreateIndex
CREATE INDEX "AgentProject_updatedAt_idx" ON "AgentProject"("updatedAt");
CREATE INDEX "AgentProjectMemory_projectId_createdAt_idx" ON "AgentProjectMemory"("projectId", "createdAt");
CREATE INDEX "AgentTask_projectId_createdAt_idx" ON "AgentTask"("projectId", "createdAt");

-- AddForeignKey
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "AgentProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentProjectMemory" ADD CONSTRAINT "AgentProjectMemory_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "AgentProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
