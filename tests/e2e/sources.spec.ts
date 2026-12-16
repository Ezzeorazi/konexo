import { test, expect, type Page } from "@playwright/test";
import { query, resetDb } from "./db";

// Auditoría P1 #6: el origen se detecta del link del aviso, el mismo aviso no
// se carga dos veces y el tablero filtra por origen.

test.beforeEach(async () => {
  await resetDb();
});

const INDEED = "https://mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80&from=myjobs";

async function openNewOpportunity(page: Page) {
  const trigger = page.getByRole("button", { name: /Nueva oportunidad/i }).first();
  const dialog = page.getByRole("dialog").filter({ visible: true });
  await expect(async () => {
    if ((await dialog.count()) === 0) await trigger.click();
    await expect(dialog).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 30_000 });
  return dialog;
}

test("pegar un link de Indeed detecta el origen y no deja duplicar", async ({ page }) => {
  await page.goto("/oportunidades");

  let dialog = await openNewOpportunity(page);
  await dialog.getByLabel(/Título/).fill("Indeed · Marketing en Humanitas");
  await dialog.getByLabel("Link del aviso").fill(INDEED);
  await expect(dialog.getByTestId("opp-source-detected")).toHaveText(
    "Detectado: Indeed · aviso 3f2a1b4c5d6e7f80"
  );
  // El select "Origen" tiene nombre accesible y quedó en Indeed.
  await expect(dialog.getByLabel("Origen")).toHaveText(/Indeed/);
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Indeed · Marketing en Humanitas")).toBeVisible();

  const r = await query(`SELECT source, "externalId" FROM "Opportunity"`);
  expect(r.rows).toEqual([{ source: "indeed", externalId: "3f2a1b4c5d6e7f80" }]);

  // Mismo aviso, otro tracking: avisa y no crea nada.
  dialog = await openNewOpportunity(page);
  await dialog.getByLabel(/Título/).fill("Repetida");
  await dialog
    .getByLabel("Link del aviso")
    .fill("mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80&from=serp");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(
    page.getByText('Ya cargaste este aviso: "Indeed · Marketing en Humanitas".')
  ).toBeVisible();
  expect((await query(`SELECT count(*)::int AS n FROM "Opportunity"`)).rows[0].n).toBe(1);
});

test("el tablero filtra por origen", async ({ page }) => {
  for (const [id, title, source] of [
    ["o1", "Aviso de Indeed", "indeed"],
    ["o2", "Propuesta de Upwork", "upwork"],
    ["o3", "Sin origen", null],
  ] as const) {
    await query(
      `INSERT INTO "Opportunity" (id, "userId", title, stage, source, "updatedAt")
       VALUES ($1, 'dev-user', $2, 'SAVED', $3, now())`,
      [id, title, source]
    );
  }
  await page.goto("/oportunidades");
  const filters = page.getByRole("group", { name: "Filtrar por origen" });
  await expect(filters.getByRole("button")).toHaveText([
    "TODOS (3)",
    "UPWORK (1)",
    "INDEED (1)",
    "SIN ORIGEN (1)",
  ]);

  await filters.getByRole("button", { name: "INDEED (1)" }).click();
  await expect(page.getByText("Aviso de Indeed")).toBeVisible();
  await expect(page.getByText("Propuesta de Upwork")).toBeHidden();
  await expect(page.getByText("Sin origen", { exact: true })).toBeHidden();

  await filters.getByRole("button", { name: "TODOS (3)" }).click();
  await expect(page.getByText("Propuesta de Upwork")).toBeVisible();
});
