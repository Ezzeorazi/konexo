"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/auth";
import { getTrackStages } from "@/lib/stages";
import {
  closingStageKey,
  isOutcomeReached,
  isOutcomeResult,
  normalizeReached,
} from "@/lib/outcome";

export type OutcomeInput = {
  result: string;
  reached: string;
  feedback?: string;
  lesson?: string;
  /** Mover la búsqueda a la etapa ganada/perdida del tablero. */
  moveStage?: boolean;
};

/**
 * Cierra (o re-registra) el resultado de una búsqueda de empleo. Se guarda tal
 * cual lo cuenta el usuario —nada se interpreta acá—; la calibración lo lee
 * después (lib/outcome.ts). Re-registrar pisa el resultado anterior.
 */
export async function recordOutcome(
  opportunityId: string,
  input: OutcomeInput
): Promise<{ ok: true; stage: string | null } | { ok: false; error: string }> {
  if (
    typeof opportunityId !== "string" ||
    !input ||
    !isOutcomeResult(input.result) ||
    !isOutcomeReached(input.reached)
  ) {
    return { ok: false, error: "Elegí el resultado y hasta dónde llegaste." };
  }
  const clip = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

  const userId = await currentUserId();
  const opp = await prisma.opportunity.findFirst({
    where: { id: opportunityId, userId, track: "jobs" },
    select: { id: true },
  });
  if (!opp) return { ok: false, error: "No encontré la búsqueda." };

  const stage = input.moveStage
    ? closingStageKey(input.result, await getTrackStages("jobs"))
    : null;

  await prisma.opportunity.update({
    where: { id: opp.id },
    data: {
      outcomeResult: input.result,
      outcomeReached: normalizeReached(input.result, input.reached),
      outcomeFeedback: clip(input.feedback, 4000),
      outcomeLesson: clip(input.lesson, 4000),
      outcomeAt: new Date(),
      ...(stage ? { stage } : {}),
      // Un proceso cerrado no necesita recordatorio de follow-up.
      ...(stage ? { nextFollowUpAt: null } : {}),
    },
  });
  revalidatePath(`/oportunidades/${opp.id}`);
  revalidatePath("/oportunidades");
  revalidatePath("/dashboard");
  revalidatePath("/configuracion");
  return { ok: true, stage };
}
