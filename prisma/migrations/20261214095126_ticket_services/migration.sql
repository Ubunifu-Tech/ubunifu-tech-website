-- AlterEnum
-- Adding values only, which Postgres 12 and later allow together. Nothing
-- in this migration uses them, so it can run in one transaction.

ALTER TYPE "TicketKind" ADD VALUE 'email';
ALTER TYPE "TicketKind" ADD VALUE 'hosting';
ALTER TYPE "TicketKind" ADD VALUE 'domain';

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "managedServiceId" TEXT;

-- CreateIndex
CREATE INDEX "Ticket_managedServiceId_idx" ON "Ticket"("managedServiceId");

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_managedServiceId_fkey" FOREIGN KEY ("managedServiceId") REFERENCES "ManagedService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
