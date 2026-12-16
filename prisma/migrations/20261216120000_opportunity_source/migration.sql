-- Origen + id externo de la oportunidad (auditoría P1 #6). Aditiva: columnas
-- nullables. La unique evita duplicados al sincronizar desde Upwork/LinkedIn/
-- Indeed; las filas con source o externalId NULL no chocan entre sí (Postgres).
-- Reversión manual: ver down.sql en esta carpeta.
ALTER TABLE "Opportunity" ADD COLUMN     "externalId" TEXT,
ADD COLUMN     "source" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Opportunity_userId_source_externalId_key" ON "Opportunity"("userId", "source", "externalId");
