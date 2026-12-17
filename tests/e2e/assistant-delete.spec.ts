import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { query, resetDb, seedCompany } from "./db";

// Fase 4 del asistente, de punta a punta contra un Groq simulado
// (tests/e2e/ai-mock.mjs): pedir un borrado muestra una tarjeta; nada se borra
// hasta confirmar; confirmar manda a la Papelera y "Deshacer" lo restaura.

test.beforeEach(async () => {
  await resetDb();
});

async function companies() {
  return (await query(`SELECT name FROM "Company" ORDER BY name`)).rows.map((r) => r.name);
}

test("borrar desde el chat: tarjeta, confirmar y deshacer", async ({ page }) => {
  await seedCompany("co1", "BUNKER Coworking");
  await seedCompany("co2", "Acme SA");

  await page.goto("/empresas");
  await page.getByRole("button", { name: "Abrir asistente" }).click();
  await page.getByPlaceholder("Escribí tu consulta...").fill("Borrá BUNKER");
  await page.getByRole("button", { name: "Enviar" }).click();

  const card = page.getByTestId("deletion-card");
  await expect(card).toContainText("¿Borrar 1 empresa?");
  await expect(card).toContainText("BUNKER Coworking");
  await expect(page.getByText("Revisá la tarjeta y confirmá si querés borrarla.")).toBeVisible();
  // Proponer no borra nada.
  expect(await companies()).toEqual(["Acme SA", "BUNKER Coworking"]);

  // La tarjeta abierta no agrega problemas de accesibilidad.
  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="deletion-card"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(violations.filter((v) => v.id !== "color-contrast")).toEqual([]);

  await card.getByRole("button", { name: "Confirmar" }).click();
  await expect(card).toContainText("1 empresa en la Papelera");
  expect(await companies()).toEqual(["Acme SA"]);
  expect((await query(`SELECT label FROM "TrashItem"`)).rows).toEqual([{ label: "BUNKER Coworking" }]);
  // La lista de atrás se refresca sola.
  await expect(page.getByRole("cell", { name: "BUNKER Coworking" })).toBeHidden();

  await card.getByRole("button", { name: "Deshacer" }).click();
  await expect(card).toContainText("Borrado deshecho");
  expect(await companies()).toEqual(["Acme SA", "BUNKER Coworking"]);
  expect((await query(`SELECT count(*)::int AS n FROM "TrashItem"`)).rows[0].n).toBe(0);
});

test("cancelar la tarjeta no borra nada", async ({ page }) => {
  await seedCompany("co1", "BUNKER Coworking");
  await page.goto("/empresas");
  await page.getByRole("button", { name: "Abrir asistente" }).click();
  await page.getByPlaceholder("Escribí tu consulta...").fill("Borrá BUNKER");
  await page.getByRole("button", { name: "Enviar" }).click();

  const card = page.getByTestId("deletion-card");
  await card.getByRole("button", { name: "Cancelar" }).click();
  await expect(card).toContainText("Cancelado: no se borró nada");
  await expect(card.getByRole("button", { name: "Confirmar" })).toBeHidden();
  expect(await companies()).toEqual(["BUNKER Coworking"]);

  // "Nueva conversación" limpia la charla (y sobrevive a recargar).
  await page.getByRole("button", { name: "Nueva conversación" }).click();
  await expect(card).toBeHidden();
  await expect(page.getByText("Borrá BUNKER")).toBeHidden();
  await page.reload();
  // El chat recuerda que estaba abierto: vuelve abierto y vacío.
  await expect(page.getByPlaceholder("Escribí tu consulta...")).toBeVisible();
  await expect(page.getByText("Borrá BUNKER")).toBeHidden();
});
