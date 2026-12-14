-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "remindersHeld" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "OrgSettings" ADD COLUMN     "overdueRemindersOn" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "OverdueNotice" ADD COLUMN     "automatic" BOOLEAN NOT NULL DEFAULT false;
