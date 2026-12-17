import { test, expect } from "@playwright/test";
import { query, resetDb, seedCompany, seedContact, seedOpportunity } from "./db";

// Papelera: borrar desde la UI no pierde nada. Se puede deshacer desde el toast
// o restaurar desde /papelera, y vuelve con lo que tenía vinculado.

test.beforeEach(async () => {
  await resetDb();
});

test("borrar una empresa va a la papelera y se restaura desde ahí", async ({ page }) => {
  await seedCompany("co1", "Acme SA");
  await seedOpportunity("op1", "Backend en Acme", { companyId: "co1", stage: "APPLIED" });

  await page.goto("/empresas/co1");
  await page.getByRole("button", { name: "Eliminar" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Va a la papelera");
  await dialog.getByRole("button", { name: "Eliminar" }).click();

  await expect(page).toHaveURL(/\/empresas$/);
  await expect(page.getByText("Podés recuperarlo desde la Papelera durante 30 días.")).toBeVisible();
  expect((await query(`SELECT count(*)::int AS n FROM "Company"`)).rows[0].n).toBe(0);
  expect((await query(`SELECT "companyId" FROM "Opportunity"`)).rows[0].companyId).toBeNull();

  await page.goto("/papelera");
  const item = page.getByTestId("trash-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("Acme SA");
  await expect(item).toContainText("Empresa · Búsqueda laboral");

  await page.getByRole("button", { name: "Restaurar Acme SA" }).click();
  await expect(page.getByTestId("trash-empty")).toBeVisible();
  expect((await query(`SELECT "companyId" FROM "Opportunity"`)).rows[0].companyId).toBe("co1");

  await page.goto("/empresas");
  await expect(page.getByText("Acme SA")).toBeVisible();
});

test("deshacer desde el toast restaura el contacto", async ({ page }) => {
  await seedContact("ct1", "Ana Pérez");

  await page.goto("/contactos/ct1");
  await page.getByRole("button", { name: "Eliminar" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar" }).click();
  await expect(page).toHaveURL(/\/contactos$/);
  await page.getByRole("button", { name: "Deshacer" }).click();

  await expect(page.getByText("Restaurado.")).toBeVisible();
  await expect(page.getByText("Ana Pérez")).toBeVisible();
  expect((await query(`SELECT count(*)::int AS n FROM "TrashItem"`)).rows[0].n).toBe(0);
});

test("eliminar para siempre pide confirmación", async ({ page }) => {
  await seedCompany("co1", "Acme SA");
  await page.goto("/empresas/co1");
  await page.getByRole("button", { name: "Eliminar" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar" }).click();
  await expect(page).toHaveURL(/\/empresas$/);

  await page.goto("/papelera");
  await page.getByRole("button", { name: "Eliminar para siempre Acme SA" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar" }).click();
  await expect(page.getByTestId("trash-empty")).toBeVisible();
  expect((await query(`SELECT count(*)::int AS n FROM "TrashItem"`)).rows[0].n).toBe(0);
});
