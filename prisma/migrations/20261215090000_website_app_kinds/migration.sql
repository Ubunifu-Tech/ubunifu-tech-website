-- A website or an app is a service (plan 12.4). These values are added in a
-- migration of their own: Postgres cannot use a value in the same
-- transaction that adds it, and the next migration writes 'website' rows.

-- AlterEnum
ALTER TYPE "ManagedServiceKind" ADD VALUE 'website';
ALTER TYPE "ManagedServiceKind" ADD VALUE 'app';
