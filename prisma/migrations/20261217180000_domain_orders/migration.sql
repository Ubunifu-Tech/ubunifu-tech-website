-- A purchase at the registrar: a domain's registration or a renewal, from the
-- price held to the owner who agreed. Adds a table and two enums only.
-- CreateEnum
CREATE TYPE "DomainOrderKind" AS ENUM ('register', 'renew');

-- CreateEnum
CREATE TYPE "DomainOrderStatus" AS ENUM ('quoted', 'submitted', 'completed', 'failed');

-- CreateTable
CREATE TABLE "DomainOrder" (
    "id" TEXT NOT NULL,
    "kind" "DomainOrderKind" NOT NULL,
    "status" "DomainOrderStatus" NOT NULL DEFAULT 'quoted',
    "domain" TEXT NOT NULL,
    "period" INTEGER NOT NULL,
    "clientId" TEXT NOT NULL,
    "serviceId" TEXT,
    "priceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "renewalMinor" INTEGER,
    "registrant" TEXT,
    "agreements" JSONB NOT NULL DEFAULT '[]',
    "quoteToken" TEXT,
    "quoteExpiresAt" TIMESTAMP(3) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "externalId" TEXT,
    "expiresBefore" TIMESTAMP(3),
    "expiresAfter" TIMESTAMP(3),
    "quotedById" TEXT NOT NULL,
    "agreedAt" TIMESTAMP(3),
    "agreedById" TEXT,
    "failure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DomainOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DomainOrder_idempotencyKey_key" ON "DomainOrder"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DomainOrder_clientId_idx" ON "DomainOrder"("clientId");

-- CreateIndex
CREATE INDEX "DomainOrder_status_idx" ON "DomainOrder"("status");

-- CreateIndex
CREATE INDEX "DomainOrder_domain_idx" ON "DomainOrder"("domain");

-- AddForeignKey
ALTER TABLE "DomainOrder" ADD CONSTRAINT "DomainOrder_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DomainOrder" ADD CONSTRAINT "DomainOrder_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "ManagedService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

