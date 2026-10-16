import { prisma } from "@/lib/prisma";
import type { ClosedProcess } from "@/lib/outcome";

/** Procesos de empleo ya cerrados del usuario, del más reciente al más viejo. */
export async function getClosedProcesses(userId: string): Promise<ClosedProcess[]> {
  const rows = await prisma.opportunity.findMany({
    where: { userId, track: "jobs", outcomeResult: { not: null } },
    orderBy: { outcomeAt: "desc" },
    take: 50,
    select: {
      title: true,
      fitScore: true,
      fitVerdict: true,
      outcomeResult: true,
      outcomeReached: true,
      outcomeFeedback: true,
      outcomeLesson: true,
      company: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    title: r.title,
    company: r.company?.name ?? null,
    fitScore: r.fitScore,
    fitVerdict: r.fitVerdict,
    result: r.outcomeResult!,
    reached: r.outcomeReached ?? "applied",
    feedback: r.outcomeFeedback,
    lesson: r.outcomeLesson,
  }));
}
