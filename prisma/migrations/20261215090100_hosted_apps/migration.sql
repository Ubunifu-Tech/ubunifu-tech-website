-- The parts of a client's website or app, on Vercel or Railway (plan 12.4),
-- and the move of every existing Vercel link from Project to a service.

-- CreateEnum
CREATE TYPE "AppPlatform" AS ENUM ('vercel', 'railway');

-- CreateEnum
CREATE TYPE "HostedAppStatus" AS ENUM ('provisioning', 'active', 'stopped', 'failed', 'removed');

-- CreateEnum
CREATE TYPE "AppPartRole" AS ENUM ('site', 'server', 'database');

-- CreateTable
CREATE TABLE "HostedApp" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "managedServiceId" TEXT NOT NULL,
    "platform" "AppPlatform" NOT NULL,
    "account" TEXT NOT NULL DEFAULT 'primary',
    "externalId" TEXT NOT NULL,
    "environmentId" TEXT,
    "name" TEXT NOT NULL,
    "role" "AppPartRole" NOT NULL DEFAULT 'site',
    "status" "HostedAppStatus" NOT NULL DEFAULT 'provisioning',
    "stoppedAt" TIMESTAMP(3),
    "stoppedReason" TEXT,
    "lastError" TEXT,
    "address" TEXT,
    "lastDeployState" TEXT,
    "lastDeployAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "HostedApp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HostedApp_clientId_idx" ON "HostedApp"("clientId");

-- CreateIndex
CREATE INDEX "HostedApp_managedServiceId_idx" ON "HostedApp"("managedServiceId");

-- CreateIndex
CREATE INDEX "HostedApp_status_idx" ON "HostedApp"("status");

-- CreateIndex
CREATE UNIQUE INDEX "HostedApp_platform_account_externalId_key" ON "HostedApp"("platform", "account", "externalId");

-- AddForeignKey
ALTER TABLE "HostedApp" ADD CONSTRAINT "HostedApp_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HostedApp" ADD CONSTRAINT "HostedApp_managedServiceId_fkey" FOREIGN KEY ("managedServiceId") REFERENCES "ManagedService"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Move every existing Vercel link. Each project that is not deleted and has
-- a vercelProjectId gets one website service (its name, client and project)
-- and one HostedApp behind it (the id, the name Vercel gave it or else the
-- id, and stopped since hostingPausedAt when it was paused, else active).
-- The reason a paused site was stopped is read from its last pause in
-- Activity, which named the invoice. Where two projects name the same Vercel
-- project (a link the old code would have refused), the one changed last
-- keeps it. The three columns on Project are left as they are.
--
-- The ids are derived from the project's id, so the second statement finds
-- the service the first one wrote, and a link that already has a HostedApp
-- is skipped.
CREATE TEMPORARY TABLE "_moving_vercel_links" AS
SELECT DISTINCT ON (p."vercelProjectId")
    p."id" AS "projectId",
    p."clientId",
    p."name" AS "projectName",
    p."vercelProjectId",
    COALESCE(NULLIF(p."vercelProjectName", ''), p."vercelProjectId") AS "vercelName",
    p."hostingPausedAt",
    'c' || substr(md5('website-service:' || p."id"), 1, 24) AS "serviceId",
    'c' || substr(md5('website-part:' || p."id"), 1, 24) AS "hostedAppId"
FROM "Project" p
WHERE p."vercelProjectId" IS NOT NULL
  AND p."vercelProjectId" <> ''
  AND p."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "HostedApp" h
    WHERE h."platform" = 'vercel' AND h."account" = 'primary' AND h."externalId" = p."vercelProjectId"
  )
ORDER BY p."vercelProjectId", p."updatedAt" DESC;

INSERT INTO "ManagedService" ("id", "clientId", "projectId", "kind", "label", "isActive", "createdAt", "updatedAt")
SELECT m."serviceId", m."clientId", m."projectId", 'website', m."projectName", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "_moving_vercel_links" m;

INSERT INTO "HostedApp" (
    "id", "clientId", "managedServiceId", "platform", "account", "externalId", "name", "role",
    "status", "stoppedAt", "stoppedReason", "createdAt", "updatedAt"
)
SELECT
    m."hostedAppId",
    m."clientId",
    m."serviceId",
    'vercel',
    'primary',
    m."vercelProjectId",
    m."vercelName",
    'site',
    CASE WHEN m."hostingPausedAt" IS NULL THEN 'active'::"HostedAppStatus" ELSE 'stopped'::"HostedAppStatus" END,
    m."hostingPausedAt",
    CASE
        WHEN m."hostingPausedAt" IS NULL THEN NULL
        ELSE COALESCE(
            (
                SELECT 'Unpaid invoice ' || (a."metadata" ->> 'invoice')
                FROM "AuditEvent" a
                WHERE a."entityType" = 'Project'
                  AND a."entityId" = m."projectId"
                  AND a."action" = 'project.hosting_paused'
                  AND a."metadata" ->> 'invoice' IS NOT NULL
                ORDER BY a."createdAt" DESC
                LIMIT 1
            ),
            'Paused from the console before websites became services'
        )
    END,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "_moving_vercel_links" m;

DROP TABLE "_moving_vercel_links";
