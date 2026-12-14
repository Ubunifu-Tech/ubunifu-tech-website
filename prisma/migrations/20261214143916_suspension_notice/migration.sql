-- AlterTable
ALTER TABLE "OrgSettings" ADD COLUMN     "suspendNoticeDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "suspendNoticesNeeded" INTEGER NOT NULL DEFAULT 1;
