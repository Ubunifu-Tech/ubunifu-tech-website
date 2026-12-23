-- Whether staff or the client's own contact asked for and agreed to a domain purchase.
-- Adds one column.
-- AlterTable
ALTER TABLE "DomainOrder" ADD COLUMN     "placedBy" TEXT NOT NULL DEFAULT 'staff';

