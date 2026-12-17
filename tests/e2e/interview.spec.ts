import { test, expect } from "@playwright/test";
import { query, resetDb, seedOpportunity } from "./db";

// Fase 4: la card de entrevista abre el simulacro como un MODO del chat. En E2E
// la IA es un Groq simulado (tests/e2e/ai-mock.mjs): verificamos el cableado de
// la UI y que el entrevistador responda dentro del modo.
test.beforeEach(async () => {
  await resetDb();
});

test("el simulacro abre el chat en modo entrevista y al salir vuelve al chat normal", async ({ page }) => {
  await seedOpportunity("op1", "Frontend en Acme", { stage: "INTERVIEW" });
  await query(`UPDATE "Opportunity" SET "jobDescription" = $1 WHERE id = 'op1'`, [
    "Buscamos React + TypeScript.",
  ]);

  await page.goto("/oportunidades/op1");
  const card = page.locator("#entrevista");
  await expect(card).toBeVisible();

  await card.getByRole("radio", { name: "Técnica" }).click();
  await expect(async () => {
    await card.getByRole("button", { name: /Simulacro \(Técnica\)/ }).click();
    await expect(page.getByText("Simulacro · Técnica")).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 30_000 });

  await expect(page.getByText("Frontend en Acme").last()).toBeVisible();
  await expect(page.getByPlaceholder("Tu respuesta...")).toBeVisible();

  // El entrevistador (Groq simulado) arranca el simulacro.
  await expect(page.getByText("Hola, soy el asistente de prueba.")).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page.getByText("Simulacro · Técnica")).toHaveCount(0);
  await expect(page.getByPlaceholder("Escribí tu consulta...")).toBeVisible();
});

test("cerrar el proceso guarda el resultado y mueve la búsqueda a la etapa final", async ({ page }) => {
  await seedOpportunity("op2", "Backend en Beta", { stage: "INTERVIEW" });
  await page.goto("/oportunidades/op2");
  const card = page.locator("#cierre");
  await expect(card).toBeVisible();

  await expect(async () => {
    await card.getByRole("radio", { name: "Me rechazaron" }).click();
    await expect(card.getByRole("radio", { name: "Me rechazaron" })).toHaveAttribute(
      "aria-checked",
      "true",
      { timeout: 1500 }
    );
  }).toPass({ timeout: 30_000 });
  await card.getByRole("radio", { name: "Entrevista", exact: true }).click();
  await card.getByLabel(/Feedback que te dieron/).fill("Buscaban más AWS");
  await card.getByRole("button", { name: "Cerrar el proceso" }).click();

  await expect(page.getByText(/Proceso cerrado/)).toBeVisible();
  await expect(card.getByText("Buscaban más AWS")).toBeVisible();
  const { rows } = await query(`SELECT stage, "outcomeResult" FROM "Opportunity" WHERE id = 'op2'`);
  expect(rows[0]).toEqual({ stage: "CLOSED", outcomeResult: "rejected" });
});
