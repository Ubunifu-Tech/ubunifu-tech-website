-- CreateEnum
CREATE TYPE "HostingAccountStatus" AS ENUM ('provisioning', 'active', 'suspended', 'failed', 'removed');

-- AlterTable
ALTER TABLE "ClientContact" ADD COLUMN     "canManageServices" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ManagedService" ADD COLUMN     "notes" TEXT,
ADD COLUMN     "registrant" TEXT,
ADD COLUMN     "selfService" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "OrgSettings" ADD COLUMN     "hostingAccountLimit" INTEGER,
ADD COLUMN     "hostingDiskLimitMb" INTEGER;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "reauthAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "HostingAccount" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "managedServiceId" TEXT NOT NULL,
    "server" TEXT NOT NULL DEFAULT 'primary',
    "username" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "plan" TEXT,
    "status" "HostingAccountStatus" NOT NULL DEFAULT 'provisioning',
    "suspendedAt" TIMESTAMP(3),
    "suspendedReason" TEXT,
    "lastError" TEXT,
    "diskUsedMb" INTEGER,
    "diskLimitMb" INTEGER,
    "mailboxCount" INTEGER,
    "mailboxLimit" INTEGER,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "HostingAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HostingAccount_managedServiceId_key" ON "HostingAccount"("managedServiceId");

-- CreateIndex
CREATE INDEX "HostingAccount_clientId_idx" ON "HostingAccount"("clientId");

-- CreateIndex
CREATE INDEX "HostingAccount_status_idx" ON "HostingAccount"("status");

-- CreateIndex
CREATE UNIQUE INDEX "HostingAccount_server_username_key" ON "HostingAccount"("server", "username");

-- AddForeignKey
ALTER TABLE "HostingAccount" ADD CONSTRAINT "HostingAccount_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HostingAccount" ADD CONSTRAINT "HostingAccount_managedServiceId_fkey" FOREIGN KEY ("managedServiceId") REFERENCES "ManagedService"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
