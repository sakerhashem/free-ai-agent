-- CreateTable
CREATE TABLE "AIModel" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "name" TEXT,
    "description" TEXT,
    "contextLength" INTEGER,
    "pricing" JSONB,
    "pricingStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelCheck" (
    "id" TEXT NOT NULL,
    "aiModelId" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "httpStatus" INTEGER,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AIModel_pricingStatus_idx" ON "AIModel"("pricingStatus");

-- CreateIndex
CREATE UNIQUE INDEX "AIModel_provider_modelId_key" ON "AIModel"("provider", "modelId");

-- CreateIndex
CREATE INDEX "ModelCheck_aiModelId_checkedAt_idx" ON "ModelCheck"("aiModelId", "checkedAt");

-- CreateIndex
CREATE INDEX "ModelCheck_available_idx" ON "ModelCheck"("available");

-- AddForeignKey
ALTER TABLE "ModelCheck" ADD CONSTRAINT "ModelCheck_aiModelId_fkey" FOREIGN KEY ("aiModelId") REFERENCES "AIModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
