import { test, expect } from "@playwright/test";
import { query, resetDb, DEV_USER } from "./db";
import { formatDateTime, parseDateTimeInput } from "../../lib/dates";

// Auditoría P0 #1 — criterio de aceptación: el usuario está en Cancún (UTC-5),
// el server de Next corre en UTC (como Vercel; ver TZ en playwright.config.ts).
// Carga el follow-up a las 09:00 y lo ve a las 09:00 en la card, el detalle, el
// dashboard y el calendario; en la base queda 14:00Z.

const CANCUN = "America/Cancun";
test.use({ timezoneId: CANCUN });

test.beforeEach(async () => {
  await resetDb();
});

/** "yyyy-MM-dd" del día dentro de `days` días, en Cancún. */
function dayInCancun(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: CANCUN }).format(d);
}

test("un follow-up cargado a las 09:00 en Cancún se ve 09:00 en toda la app", async ({ page }) => {
  const day = dayInCancun(3); // dentro de los 14 días del dashboard
  const wall = `${day}T09:00`;
  const expected = formatDateTime(parseDateTimeInput(wall, CANCUN)!, CANCUN);
  expect(expected).toMatch(/, 09:00$/);

  // 1) La primera visita detecta y guarda la zona del navegador.
  await page.goto("/oportunidades");
  await expect
    .poll(async () => {
      const r = await query(
        `SELECT value FROM "Setting" WHERE "userId"=$1 AND key='timeZone'`,
        [DEV_USER]
      );
      return r.rows[0]?.value;
    }, { timeout: 30_000 })
    .toBe(CANCUN);

  // 2) Alta desde el diálogo, tipeando la hora en el datetime-local.
  await page.reload();
  const trigger = page.getByRole("button", { name: /Nueva oportunidad/i }).first();
  const dialog = page.getByRole("dialog").filter({ visible: true });
  await expect(async () => {
    if ((await dialog.count()) === 0) await trigger.click();
    await expect(dialog).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 30_000 });
  await dialog.getByLabel(/Título/).fill("Upwork · Estudio de usabilidad");
  await dialog.getByLabel("Próximo follow-up").fill(wall);
  await dialog.getByRole("button", { name: "Guardar" }).click();

  // 3) En la base: 09:00 de Cancún = 14:00Z.
  // Leemos el valor CRUDO como texto: la columna es `timestamp` sin zona y el
  // driver `pg` la interpretaría en la zona de la máquina que corre el test.
  await expect
    .poll(async () => {
      const r = await query(
        `SELECT to_char("nextFollowUpAt", 'YYYY-MM-DD"T"HH24:MI') AS raw FROM "Opportunity"`
      );
      return r.rows[0]?.raw;
    })
    .toBe(`${day}T14:00`);

  // 4) Card del kanban (componente cliente).
  const card = page.getByText("Upwork · Estudio de usabilidad");
  await expect(card).toBeVisible();
  await expect(page.getByText(expected)).toBeVisible();

  // 5) Detalle (Server Component).
  await card.click();
  await expect(page).toHaveURL(/\/oportunidades\/.+/);
  await expect(page.getByText(expected).first()).toBeVisible();

  // 6) Dashboard: la fecha exacta va en el title del chip relativo.
  await page.goto("/dashboard");
  await expect(page.locator(`[title="${expected}"]`)).toBeVisible();

  // 7) Calendario.
  await page.goto("/calendario");
  await expect(page.getByText(expected)).toBeVisible();
});
