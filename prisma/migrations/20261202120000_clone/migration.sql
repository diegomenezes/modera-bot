-- CreateTable
CREATE TABLE "CloneRule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceJid" TEXT NOT NULL,
    "senderPhone" TEXT NOT NULL,
    "senderLid" TEXT,
    "targetJids" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CloneRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CloneJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "waMessageId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "raw" JSONB NOT NULL,
    "messageAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloneJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CloneDelivery" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "targetJid" TEXT NOT NULL,
    "targetName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CloneDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CloneRule_workspaceId_idx" ON "CloneRule"("workspaceId");

-- CreateIndex
CREATE INDEX "CloneJob_workspaceId_createdAt_idx" ON "CloneJob"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CloneJob_ruleId_waMessageId_key" ON "CloneJob"("ruleId", "waMessageId");

-- CreateIndex
CREATE INDEX "CloneDelivery_status_nextAttemptAt_idx" ON "CloneDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "CloneDelivery_jobId_targetJid_key" ON "CloneDelivery"("jobId", "targetJid");

-- AddForeignKey
ALTER TABLE "CloneRule" ADD CONSTRAINT "CloneRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloneJob" ADD CONSTRAINT "CloneJob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloneJob" ADD CONSTRAINT "CloneJob_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "CloneRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloneDelivery" ADD CONSTRAINT "CloneDelivery_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "CloneJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
