"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/auth";
import { generateAiText } from "@/lib/ai";
import { extractJson } from "@/lib/extract-json";
import {
  buildFitPrompt,
  buildFitReport,
  profileIsUsable,
  type FitReport,
} from "@/lib/fit";
import { getJobProfile } from "@/lib/job-profile";
import { calibrationPromptBlock } from "@/lib/outcome";
import { getClosedProcesses } from "@/lib/outcome-data";
import { getTrackStages } from "@/lib/stages";
import { defaultStageKeyOf } from "@/lib/tracks";

/** Avisos por tanda: cada uno es una llamada a la IA (cuenta para la cuota). */
const MAX_POSTINGS = 5;
const MIN_POSTING_CHARS = 80;
const MAX_POSTING_CHARS = 12000;

export type RankedPosting = {
  index: number;
  title: string;
  company: string;
  jobDescription: string;
  report: FitReport | null;
  error: string | null;
};

/**
 * "Rankear avisos" (Fase 5). Adaptado de /rank de ai-job-search (MIT): triage
 * barato de varios avisos con el MISMO marco de "Evaluar fit" (filtros que
 * vetan + 4 dimensiones ponderadas), en paralelo. Solo con el texto pegado:
 * sin investigación de la empresa (eso queda para la búsqueda individual).
 */
export async function rankJobPostings(
  postings: string[]
): Promise<{ ok: true; results: RankedPosting[] } | { ok: false; error: string }> {
  if (!Array.isArray(postings)) return { ok: false, error: "Datos inválidos." };
  const texts = postings
    .filter((p): p is string => typeof p === "string")
    .map((p) => p.trim())
    .filter(Boolean);
  if (texts.length === 0) return { ok: false, error: "Pegá al menos un aviso." };
  if (texts.length > MAX_POSTINGS) {
    return { ok: false, error: `Máximo ${MAX_POSTINGS} avisos por tanda.` };
  }

  const userId = await currentUserId();
  const profile = await getJobProfile();
  if (!profileIsUsable(profile)) {
    return {
      ok: false,
      error:
        "Completá tu perfil de candidato en Configuración (al menos skills fuertes y experiencia).",
    };
  }
  const calibration = calibrationPromptBlock(await getClosedProcesses(userId));

  const results = await Promise.all(
    texts.map(async (raw, index): Promise<RankedPosting> => {
      const jobDescription = raw.slice(0, MAX_POSTING_CHARS);
      const base = { index, title: "", company: "", jobDescription };
      if (jobDescription.length < MIN_POSTING_CHARS) {
        return { ...base, report: null, error: "Muy corto: pegá el aviso completo." };
      }
      const res = await generateAiText({
        surface: "fit",
        ...buildFitPrompt({
          title: "",
          company: null,
          location: null,
          jobDescription,
          profile,
          calibration,
        }),
      });
      if (!res.ok) return { ...base, report: null, error: res.error };
      const json = extractJson<unknown>(res.text);
      if (!json) return { ...base, report: null, error: "La IA no devolvió una evaluación legible." };
      const report = buildFitReport(json, new Date());
      return {
        ...base,
        title: report.title || `Aviso ${index + 1}`,
        company: report.company,
        report,
        error: null,
      };
    })
  );

  // Orden: puntaje desc; las bloqueadas y las fallidas al final.
  results.sort((a, b) => (b.report?.overall ?? -1) - (a.report?.overall ?? -1));
  return { ok: true, results };
}

/** Guarda un aviso rankeado como búsqueda en la 1ª etapa, con el fit ya evaluado. */
export async function saveRankedPosting(input: {
  title: string;
  company: string;
  jobDescription: string;
  report: unknown;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const title = typeof input?.title === "string" ? input.title.trim().slice(0, 200) : "";
  const companyName =
    typeof input?.company === "string" ? input.company.trim().slice(0, 200) : "";
  const jobDescription =
    typeof input?.jobDescription === "string"
      ? input.jobDescription.trim().slice(0, MAX_POSTING_CHARS)
      : "";
  if (!title || !jobDescription) return { ok: false, error: "Faltan datos del aviso." };

  const userId = await currentUserId();
  // El reporte viene del cliente: lo re-normalizamos (y recalculamos el puntaje).
  const report = input.report ? buildFitReport(input.report, new Date()) : null;

  let companyId: string | null = null;
  if (companyName) {
    const existing = await prisma.company.findFirst({
      where: { userId, track: "jobs", name: { equals: companyName, mode: "insensitive" } },
      select: { id: true },
    });
    companyId =
      existing?.id ??
      (
        await prisma.company.create({
          data: { userId, track: "jobs", name: companyName },
          select: { id: true },
        })
      ).id;
  }

  const opp = await prisma.opportunity.create({
    data: {
      userId,
      track: "jobs",
      title,
      stage: defaultStageKeyOf(await getTrackStages("jobs")),
      companyId,
      jobDescription,
      ...(report
        ? {
            fitScore: report.overall,
            fitVerdict: report.verdict,
            fitReport: JSON.stringify(report),
            fitEvaluatedAt: new Date(),
          }
        : {}),
    },
    select: { id: true },
  });
  revalidatePath("/oportunidades");
  revalidatePath("/dashboard");
  return { ok: true, id: opp.id };
}
