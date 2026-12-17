"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { moveToTrash } from "@/lib/trash";
import { currentUserId } from "@/lib/auth";
import {
  ProjectTaskSchema,
  ProjectTaskUpdateSchema,
  firstZodError,
} from "@/lib/validation";

// Ejecución del proyecto: checklist de tareas. Vive sobre el Opportunity del
// track "Tu negocio", separado del embudo comercial. La BITÁCORA (ideas/avances)
// se fusionó en el stream de Actividad (Fase 3): sus altas/ediciones pasan por
// los touchpoints tipo IDEA/AVANCE (ver contactos/actions.ts), no por acá.

/** Confirma que la oportunidad existe y es del usuario antes de colgarle cosas. */
async function assertOwnedOpportunity(userId: string, opportunityId: string) {
  const opp = await prisma.opportunity.findFirst({
    where: { id: opportunityId, userId },
    select: { id: true },
  });
  return Boolean(opp);
}

export type ProjectTaskInput = {
  opportunityId: string;
  title: string;
};

export async function createProjectTask(input: ProjectTaskInput) {
  const parsed = ProjectTaskSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  if (!(await assertOwnedOpportunity(userId, parsed.data.opportunityId))) {
    return { ok: false as const, error: "No encontré el proyecto." };
  }
  const order = await prisma.projectTask.count({
    where: { userId, opportunityId: parsed.data.opportunityId },
  });
  await prisma.projectTask.create({
    data: {
      userId,
      opportunityId: parsed.data.opportunityId,
      title: parsed.data.title,
      order,
    },
  });
  revalidatePath(`/oportunidades/${parsed.data.opportunityId}`);
  return { ok: true as const };
}

export async function updateProjectTask(
  id: string,
  opportunityId: string,
  title: string
) {
  const parsed = ProjectTaskUpdateSchema.safeParse({ title });
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  const { count } = await prisma.projectTask.updateMany({
    where: { id, userId },
    data: { title: parsed.data.title },
  });
  if (count === 0) {
    return { ok: false as const, error: "No encontré la tarea." };
  }
  revalidatePath(`/oportunidades/${opportunityId}`);
  return { ok: true as const };
}

export async function toggleProjectTask(
  id: string,
  opportunityId: string,
  done: boolean
) {
  const userId = await currentUserId();
  await prisma.projectTask.updateMany({
    where: { id, userId },
    // Registramos cuándo se completó (o lo limpiamos al destildar) para poder
    // contar lo cerrado en el día en el "Cierre del día".
    data: { done, completedAt: done ? new Date() : null },
  });
  revalidatePath(`/oportunidades/${opportunityId}`);
  return { ok: true as const };
}

export async function deleteProjectTask(id: string, opportunityId: string) {
  const userId = await currentUserId();
  const res = await moveToTrash(userId, "projectTask", id);
  revalidatePath(`/oportunidades/${opportunityId}`);
  revalidatePath("/papelera");
  return res;
}

/** Reasigna `order` según el nuevo orden de ids (drag & drop). Solo toca las
 * tareas del usuario que pertenecen a esta oportunidad. */
export async function reorderProjectTasks(
  opportunityId: string,
  orderedIds: string[]
) {
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return { ok: true as const };
  }
  const userId = await currentUserId();
  const ids = orderedIds.slice(0, 500);
  await prisma.$transaction(
    ids.map((id, index) =>
      prisma.projectTask.updateMany({
        where: { id, userId, opportunityId },
        data: { order: index },
      })
    )
  );
  revalidatePath(`/oportunidades/${opportunityId}`);
  return { ok: true as const };
}
