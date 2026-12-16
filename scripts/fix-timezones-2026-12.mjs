// Corrección de datos de la auditoría P0 #1 (zona horaria).
//
// Antes, las server actions parseaban la hora del <input datetime-local> en la
// zona del PROCESO (Vercel = UTC): "09:00" en Cancún se guardaba como 09:00 UTC
// en vez de 14:00 UTC. Este script:
//   1. Follow-ups (Opportunity/Contact.nextFollowUpAt) de UN usuario: interpreta
//      el valor guardado como hora de pared en su zona y lo pasa a UTC real.
//   2. Fechas sin hora (Opportunity.appliedAt, Touchpoint.occurredAt) que quedaron
//      a medianoche (00:00, o 05:00 si se cargaron desde un dev local en Cancún):
//      las mueve al MEDIODÍA UTC del mismo día (nueva convención, lib/dates.ts).
//   3. Guarda el Setting `timeZone` y una marca `tzMigratedAt` (idempotencia: el
//      paso 1 no es repetible, así que si la marca existe, el script no hace nada).
//
// Uso:
//   node --env-file=.env scripts/fix-timezones-2026-12.mjs --user <userId> --tz America/Cancun
//   (dry-run por defecto: muestra antes/después y hace ROLLBACK)
//   ... --apply      → ejecuta dentro de una transacción y hace COMMIT
import pg from "pg";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const userId = arg("--user");
const tz = arg("--tz");
const apply = args.includes("--apply");

if (!userId || !tz) {
  console.error("Faltan --user <userId> y --tz <IANA>.");
  process.exit(1);
}
try {
  new Intl.DateTimeFormat("en-US", { timeZone: tz });
} catch {
  console.error(`Zona inválida: ${tz}`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

// Leemos/mostramos las columnas `timestamp` como TEXTO crudo: el driver las
// interpretaría en la zona de la máquina que corre el script.
const show = async (label, sql, params) => {
  const { rows } = await client.query(sql, params);
  console.log(`\n=== ${label} (${rows.length})`);
  if (rows.length) console.table(rows);
  return rows.length;
};

const FOLLOWUP_PREVIEW = (table, name) => `
  SELECT id, left(${name}, 40) AS nombre,
         "nextFollowUpAt"::text AS antes,
         (("nextFollowUpAt" AT TIME ZONE $2) AT TIME ZONE 'UTC')::text AS despues
  FROM "${table}" WHERE "userId" = $1 AND "nextFollowUpAt" IS NOT NULL
  ORDER BY "nextFollowUpAt"`;

const MIDNIGHT_APPLIED = `to_char("appliedAt", 'HH24:MI:SS.MS') IN ('00:00:00.000', '05:00:00.000')`;
const MIDNIGHT_OCCURRED = `to_char("occurredAt", 'HH24:MI:SS.MS') = '00:00:00.000'`;

try {
  await client.query("BEGIN");

  const done = await client.query(
    `SELECT value FROM "Setting" WHERE "userId" = $1 AND key = 'tzMigratedAt'`,
    [userId]
  );
  if (done.rowCount) {
    console.log(`Ya migrado el ${done.rows[0].value}. No hago nada.`);
    await client.query("ROLLBACK");
    process.exit(0);
  }

  console.log(`Usuario: ${userId} · zona: ${tz} · modo: ${apply ? "APPLY" : "DRY-RUN"}`);

  await show("Follow-ups de oportunidades", FOLLOWUP_PREVIEW("Opportunity", "title"), [userId, tz]);
  await show("Follow-ups de contactos", FOLLOWUP_PREVIEW("Contact", "name"), [userId, tz]);
  await show(
    "appliedAt a medianoche → mediodía UTC",
    `SELECT id, left(title, 40) AS nombre, "appliedAt"::text AS antes,
            (date_trunc('day', "appliedAt") + interval '12 hours')::text AS despues
     FROM "Opportunity" WHERE "userId" = $1 AND ${MIDNIGHT_APPLIED} ORDER BY "appliedAt"`,
    [userId]
  );
  await show(
    "occurredAt a medianoche → mediodía UTC",
    `SELECT id, type, "occurredAt"::text AS antes,
            ("occurredAt" + interval '12 hours')::text AS despues
     FROM "Touchpoint" WHERE "userId" = $1 AND ${MIDNIGHT_OCCURRED} ORDER BY "occurredAt"`,
    [userId]
  );

  const counts = {};
  for (const table of ["Opportunity", "Contact"]) {
    const r = await client.query(
      `UPDATE "${table}"
       SET "nextFollowUpAt" = ("nextFollowUpAt" AT TIME ZONE $2) AT TIME ZONE 'UTC'
       WHERE "userId" = $1 AND "nextFollowUpAt" IS NOT NULL`,
      [userId, tz]
    );
    counts[`${table}.nextFollowUpAt`] = r.rowCount;
  }
  counts["Opportunity.appliedAt"] = (
    await client.query(
      `UPDATE "Opportunity" SET "appliedAt" = date_trunc('day', "appliedAt") + interval '12 hours'
       WHERE "userId" = $1 AND ${MIDNIGHT_APPLIED}`,
      [userId]
    )
  ).rowCount;
  counts["Touchpoint.occurredAt"] = (
    await client.query(
      `UPDATE "Touchpoint" SET "occurredAt" = "occurredAt" + interval '12 hours'
       WHERE "userId" = $1 AND ${MIDNIGHT_OCCURRED}`,
      [userId]
    )
  ).rowCount;

  for (const [key, value] of [
    ["timeZone", tz],
    ["tzMigratedAt", new Date().toISOString()],
  ]) {
    await client.query(
      `INSERT INTO "Setting" (id, "userId", key, value)
       VALUES ('tzfix_' || md5(random()::text), $1, $2, $3)
       ON CONFLICT ("userId", key) DO UPDATE SET value = EXCLUDED.value`,
      [userId, key, value]
    );
  }

  console.log("\nFilas afectadas:", counts);
  if (apply) {
    await client.query("COMMIT");
    console.log("COMMIT hecho.");
  } else {
    await client.query("ROLLBACK");
    console.log("DRY-RUN: ROLLBACK, no se guardó nada. Repetí con --apply para aplicar.");
  }
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Error, ROLLBACK:", err);
  process.exitCode = 1;
} finally {
  await client.end();
}
