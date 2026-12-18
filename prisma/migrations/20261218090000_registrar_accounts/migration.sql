-- A client's own customer account at the registrar, and which account holds a domain or a purchase.
-- Adds columns only.
-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "registrarAccountAt" TIMESTAMP(3),
ADD COLUMN     "registrarAccountEmail" TEXT,
ADD COLUMN     "registrarShopperId" TEXT;

-- AlterTable
ALTER TABLE "DomainOrder" ADD COLUMN     "shopperId" TEXT;

-- AlterTable
ALTER TABLE "ManagedService" ADD COLUMN     "registrarShopperId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Client_registrarShopperId_key" ON "Client"("registrarShopperId");

