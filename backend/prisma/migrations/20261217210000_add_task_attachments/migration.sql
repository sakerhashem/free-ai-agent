ALTER TABLE "AgentTask"
ADD COLUMN "attachments" JSONB NOT NULL DEFAULT '[]'::jsonb;
