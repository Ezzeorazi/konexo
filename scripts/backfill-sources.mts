// Backfill de origen + id externo (auditoría P1 #6) para las oportunidades que
// ya existían: los deriva del `url` con el MISMO parser que la app
// (lib/sources.ts). Solo completa filas con `source` NULL. Si dos filas del
// mismo usuario apuntan al mismo aviso, NO toca la segunda y la reporta (para
// decidir a mano cuál borrar): la unique (userId, source, externalId) no lo
// permitiría.
//
// Uso:
//   npx tsx --env-file=.env scripts/backfill-sources.mts            (dry-run)
//   npx tsx --env-file=.env scripts/backfill-sources.mts --apply
import pg from "pg";
import { parseJobUrl } from "../lib/sources";

const apply = process.argv.includes("--apply");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

try {
  await client.query("BEGIN");
  const { rows } = await client.query<{
    id: string;
    userId: string;
    title: string;
    url: string;
  }>(
    `SELECT id, "userId", left(title, 50) AS title, url FROM "Opportunity"
     WHERE source IS NULL AND url IS NOT NULL ORDER BY "createdAt"`
  );
  const taken = new Set<string>();
  const { rows: existing } = await client.query<{ k: string }>(
    `SELECT "userId" || '|' || source || '|' || "externalId" AS k FROM "Opportunity"
     WHERE source IS NOT NULL AND "externalId" IS NOT NULL`
  );
  for (const r of existing) taken.add(r.k);

  const updates: { id: string; title: string; source: string; externalId: string | null }[] = [];
  const duplicates: { id: string; title: string; url: string }[] = [];
  for (const r of rows) {
    const parsed = parseJobUrl(r.url);
    if (!parsed) continue;
    if (parsed.externalId) {
      const k = `${r.userId}|${parsed.source}|${parsed.externalId}`;
      if (taken.has(k)) {
        duplicates.push({ id: r.id, title: r.title, url: r.url });
        continue;
      }
      taken.add(k);
    }
    updates.push({ id: r.id, title: r.title, ...parsed });
  }

  console.log(`Modo: ${apply ? "APPLY" : "DRY-RUN"}`);
  console.log(`\n=== A completar (${updates.length})`);
  if (updates.length) console.table(updates);
  console.log(`\n=== Duplicadas, sin tocar (${duplicates.length})`);
  if (duplicates.length) console.table(duplicates);

  for (const u of updates) {
    await client.query(
      `UPDATE "Opportunity" SET source = $2, "externalId" = $3 WHERE id = $1 AND source IS NULL`,
      [u.id, u.source, u.externalId]
    );
  }
  if (apply) {
    await client.query("COMMIT");
    console.log("\nCOMMIT hecho.");
  } else {
    await client.query("ROLLBACK");
    console.log("\nDRY-RUN: ROLLBACK, no se guardó nada. Repetí con --apply para aplicar.");
  }
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Error, ROLLBACK:", err);
  process.exitCode = 1;
} finally {
  await client.end();
}
