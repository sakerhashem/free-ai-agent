-- Add explicit dependency metadata to task steps.
ALTER TABLE "AgentTaskStep"
ADD COLUMN "dependsOn" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
