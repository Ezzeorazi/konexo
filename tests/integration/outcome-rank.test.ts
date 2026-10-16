import { describe, it, expect, vi } from "vitest";
import { db, USER_A, USER_B } from "./ctx";

type TextArgs = { system: string; prompt: string };
const ai = vi.hoisted(() => ({
  text: vi.fn<(args: TextArgs) => Promise<{ ok: true; text: string }>>(),
}));
vi.mock("@/lib/ai", () => ({ generateAiText: ai.text }));

import { recordOutcome } from "@/app/(app)/oportunidades/outcome-actions";
import { rankJobPostings, saveRankedPosting } from "@/app/(app)/oportunidades/rank-actions";
import { evaluateFit } from "@/app/(app)/oportunidades/fit-actions";

const pass = { verdict: "PASS" };
const fit = (score: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    gates: { eligibility: pass, language: pass, location: pass },
    scores: {
      technical: { score },
      experience: { score },
      culture: { score },
      career: { score },
    },
    strengths: ["React"],
    gaps: ["AWS"],
    recommendation: "ok",
    ...extra,
  });

async function seedProfile() {
  await db().setting.createMany({
    data: [
      { userId: USER_A, key: "jobSkillsStrong", value: "React" },
      { userId: USER_A, key: "jobExperience", value: "5 años" },
    ],
  });
}

const job = (userId = USER_A, title = "Frontend") =>
  db().opportunity.create({
    data: { userId, title, track: "jobs", stage: "INTERVIEW", jobDescription: "React" },
  });

describe("recordOutcome", () => {
  it("guarda el resultado, normaliza lo alcanzado y mueve a la etapa final", async () => {
    const o = await job();
    const res = await recordOutcome(o.id, {
      result: "rejected",
      reached: "interview",
      feedback: "  faltaba AWS  ",
      lesson: "",
      moveStage: true,
    });
    expect(res.ok && res.stage).toBe("CLOSED");
    const saved = await db().opportunity.findUnique({ where: { id: o.id } });
    expect(saved).toMatchObject({
      outcomeResult: "rejected",
      outcomeReached: "interview",
      outcomeFeedback: "faltaba AWS",
      outcomeLesson: null,
      stage: "CLOSED",
    });
  });

  it("contratado va a la etapa ganada", async () => {
    const o = await job();
    await recordOutcome(o.id, { result: "hired", reached: "applied", moveStage: true });
    const saved = await db().opportunity.findUnique({ where: { id: o.id } });
    expect(saved?.stage).toBe("OFFER");
    expect(saved?.outcomeReached).toBe("offer");
  });

  it("sin mover etapa, la deja donde estaba; valida y respeta dueños", async () => {
    const o = await job();
    await recordOutcome(o.id, { result: "withdrawn", reached: "interview", moveStage: false });
    expect((await db().opportunity.findUnique({ where: { id: o.id } }))?.stage).toBe("INTERVIEW");
    expect((await recordOutcome(o.id, { result: "x", reached: "interview" })).ok).toBe(false);
    const ajena = await job(USER_B);
    expect((await recordOutcome(ajena.id, { result: "hired", reached: "offer" })).ok).toBe(false);
  });
});

describe("calibración en Evaluar fit", () => {
  it("con 3 procesos cerrados, el prompt del fit incluye el historial", async () => {
    await seedProfile();
    for (const t of ["A", "B", "C"]) {
      const o = await job(USER_A, t);
      await recordOutcome(o.id, { result: "no_response", reached: "applied", feedback: `fb ${t}` });
    }
    const target = await db().opportunity.create({
      data: { userId: USER_A, title: "Nueva", track: "jobs", jobDescription: "React" },
    });
    ai.text.mockResolvedValueOnce({ ok: true, text: fit(70) });
    await evaluateFit(target.id);
    const prompt = ai.text.mock.calls[0][0].prompt;
    expect(prompt).toContain("CALIBRACIÓN");
    expect(prompt).toContain("fb C");
  });
});

describe("rankJobPostings + saveRankedPosting", () => {
  it("puntúa en paralelo, ordena y deja las vetadas al final", async () => {
    await seedProfile();
    const long = (s: string) => `${s} `.repeat(30);
    ai.text
      .mockResolvedValueOnce({ ok: true, text: fit(50, { title: "Medio", company: "M" }) })
      .mockResolvedValueOnce({
        ok: true,
        text: fit(95, {
          title: "Vetado",
          gates: { eligibility: pass, language: { verdict: "FAIL" }, location: pass },
        }),
      })
      .mockResolvedValueOnce({ ok: true, text: fit(85, { title: "Top", company: "T" }) });
    const res = await rankJobPostings([long("uno"), long("dos"), long("tres"), "corto"]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(ai.text).toHaveBeenCalledTimes(3); // el corto no gasta IA
    expect(res.results.map((r) => r.title || r.error)).toEqual([
      "Top",
      "Medio",
      "Vetado",
      "Muy corto: pegá el aviso completo.",
    ]);
    expect(res.results[2].report?.verdict).toBe("blocked");
  });

  it("rechaza más de 5 avisos y exige perfil", async () => {
    expect((await rankJobPostings(["a"])).ok).toBe(false); // sin perfil
    await seedProfile();
    expect((await rankJobPostings(Array(6).fill("x".repeat(100)))).ok).toBe(false);
  });

  it("guardar crea la búsqueda con el fit y reusa la empresa existente", async () => {
    await db().company.create({ data: { userId: USER_A, track: "jobs", name: "Acme" } });
    const res = await saveRankedPosting({
      title: "Frontend",
      company: "acme",
      jobDescription: "React remoto",
      report: JSON.parse(fit(80)),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const o = await db().opportunity.findUnique({
      where: { id: res.id },
      include: { company: true },
    });
    expect(o?.company?.name).toBe("Acme");
    expect(o?.stage).toBe("SAVED");
    expect(o?.fitScore).toBe(80);
    expect(o?.fitVerdict).toBe("strong");
    expect(await db().company.count()).toBe(1);
  });
});
