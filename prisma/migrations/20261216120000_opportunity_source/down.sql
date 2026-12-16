-- Reversión manual de 20261216120000_opportunity_source (Prisma no ejecuta este
-- archivo). Correr a mano y luego borrar la fila de _prisma_migrations.
DROP INDEX IF EXISTS "Opportunity_userId_source_externalId_key";
ALTER TABLE "Opportunity" DROP COLUMN IF EXISTS "source",
DROP COLUMN IF EXISTS "externalId";
