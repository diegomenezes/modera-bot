-- AlterTable
ALTER TABLE "ModerationSettings" ADD COLUMN     "blacklistAuto" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "BlacklistEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "phone" TEXT,
    "lid" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "origin" TEXT NOT NULL DEFAULT 'manual',
    "groupName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlacklistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlacklistKick" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entryId" TEXT,
    "groupJid" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "who" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlacklistKick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlacklistEntry_workspaceId_phone_key" ON "BlacklistEntry"("workspaceId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "BlacklistEntry_workspaceId_lid_key" ON "BlacklistEntry"("workspaceId", "lid");

-- CreateIndex
CREATE INDEX "BlacklistKick_workspaceId_createdAt_idx" ON "BlacklistKick"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "BlacklistEntry" ADD CONSTRAINT "BlacklistEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlacklistKick" ADD CONSTRAINT "BlacklistKick_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlacklistKick" ADD CONSTRAINT "BlacklistKick_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BlacklistEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

