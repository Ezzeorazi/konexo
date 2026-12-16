"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/auth";
import { track as trackEvent } from "@/lib/analytics";
import { maybeTrackActivation } from "@/lib/activation";
import { generateAiText } from "@/lib/ai";
import { INJECTION_GUARD, userData } from "@/lib/prompt-safety";
import { parseDateInput, parseDateTimeInput, toIsoDay } from "@/lib/dates";
import { getUserTimeZone } from "@/lib/timezone";
import { normalizeUrl, parseMoney } from "@/lib/utils";
import { isTrack, DEFAULT_TRACK, getVocab, type Track } from "@/lib/tracks";
import { getTrackStages } from "@/lib/stages";
import { completeMission } from "@/lib/onboarding";
import {
  projectKindLabels,
  touchpointTypeLabels,
  INTERNAL_TOUCHPOINT_TYPES,
  type ProjectKind,
} from "@/lib/labels";
import { OpportunitySchema, firstZodError } from "@/lib/validation";
import { resolveSource } from "@/lib/sources";
import type { Priority } from "@/lib/generated/prisma/client";

export type OpportunityInput = {
  title: string;
  track?: string;
  companyId?: string;
  stage: string;
  kind?: string; // client | own (solo aplica a tracks con entrega)
  source?: string; // lib/sources.ts; si el url es de Upwork/LinkedIn/Indeed, manda el url
  url?: string;
  location?: string;
  salaryRange?: string;
  value?: string;
  jobDescription?: string;
  priority: Priority;
  appliedAt?: string; // yyyy-MM-dd
  nextFollowUpAt?: string; // yyyy-MM-ddTHH:mm (hora de pared en la zona del usuario)
  cvVersionId?: string;
  notes?: string;
};

function clean(input: OpportunityInput, timeZone: string) {
  const url = normalizeUrl(input.url);
  return {
    ...resolveSource(input.source, url),
    title: input.title.trim(),
    companyId: input.companyId || null,
    stage: input.stage,
    kind: input.kind === "own" ? "own" : "client",
    url,
    location: input.location?.trim() || null,
    salaryRange: input.salaryRange?.trim() || null,
    value: parseMoney(input.value),
    jobDescription: input.jobDescription?.trim() || null,
    priority: input.priority,
    appliedAt: parseDateInput(input.appliedAt),
    nextFollowUpAt: parseDateTimeInput(input.nextFollowUpAt, timeZone),
    cvVersionId: input.cvVersionId || null,
    notes: input.notes?.trim() || null,
  };
}

// --- Dedupe por origen + id externo (auditoría P1 #6) -------------------------
// Un mismo aviso (mismo id de Upwork/LinkedIn/Indeed) no se carga dos veces. La
// unique (userId, source, externalId) lo garantiza en la base; este chequeo
// previo da un mensaje claro que nombra la oportunidad existente.

async function findDuplicate(
  userId: string,
  data: { source: string | null; externalId: string | null },
  exceptId?: string
) {
  if (!data.source || !data.externalId) return null;
  return prisma.opportunity.findFirst({
    where: {
      userId,
      source: data.source,
      externalId: data.externalId,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true, title: true },
  });
}

function duplicateResult(dup: { id: string; title: string }) {
  return {
    ok: false as const,
    error: `Ya cargaste este aviso: "${dup.title}".`,
    duplicateId: dup.id,
  };
}

/** Choque con la unique por una carrera entre el chequeo y el insert. */
function isUniqueViolation(e: unknown) {
  return (e as { code?: string } | null)?.code === "P2002";
}

const RACE_DUPLICATE = {
  ok: false as const,
  error: "Ya cargaste este aviso.",
};

export async function createOpportunity(input: OpportunityInput) {
  const parsed = OpportunitySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const track = isTrack(input.track) ? input.track : DEFAULT_TRACK;
  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const data = clean(input, timeZone);
  const dup = await findDuplicate(userId, data);
  if (dup) return duplicateResult(dup);
  let opportunity;
  try {
    opportunity = await prisma.opportunity.create({
      data: { ...data, track, userId },
    });
  } catch (e) {
    if (isUniqueViolation(e)) return RACE_DUPLICATE;
    throw e;
  }
  await trackEvent(userId, "opportunity_created", { track });
  // Si la oportunidad ya nace con follow-up agendado, dispara "Fijar Radar".
  if (opportunity.nextFollowUpAt) await completeMission(userId, "setRadar");
  await maybeTrackActivation(userId);
  revalidatePath("/oportunidades");
  return { ok: true as const, id: opportunity.id };
}

export async function updateOpportunity(id: string, input: OpportunityInput) {
  const parsed = OpportunitySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const data = clean(input, timeZone);
  const dup = await findDuplicate(userId, data, id);
  if (dup) return duplicateResult(dup);
  let count: number;
  try {
    ({ count } = await prisma.opportunity.updateMany({
      where: { id, userId },
      data,
    }));
  } catch (e) {
    if (isUniqueViolation(e)) return RACE_DUPLICATE;
    throw e;
  }
  if (count === 0) {
    return { ok: false as const, error: "No encontré la oportunidad." };
  }
  revalidatePath("/oportunidades");
  revalidatePath(`/oportunidades/${id}`);
  return { ok: true as const, id };
}

// --- Edición in-context (un campo a la vez) ---------------------------------
// Los componentes <Editable*> guardan un solo campo. Validamos contra el mismo
// OpportunitySchema (mensajes consistentes) y normalizamos igual que clean().

const OPPORTUNITY_FIELDS = [
  "title",
  "companyId",
  "stage",
  "kind",
  "accentColor",
  "accentEmoji",
  "source",
  "url",
  "location",
  "salaryRange",
  "value",
  "jobDescription",
  "priority",
  "appliedAt",
  "nextFollowUpAt",
  "cvVersionId",
  "notes",
] as const;

export type OpportunityField = (typeof OPPORTUNITY_FIELDS)[number];

function cleanOpportunityField(
  field: OpportunityField,
  value: string,
  timeZone: string
): Record<string, unknown> {
  switch (field) {
    case "title":
      return { title: value.trim() };
    case "companyId":
      return { companyId: value || null };
    case "stage":
      return { stage: value };
    case "kind":
      return { kind: value === "own" ? "own" : "client" };
    case "accentColor":
      return { accentColor: value.trim() || null };
    case "accentEmoji":
      return { accentEmoji: value.trim() || null };
    case "source":
      // El origen se resuelve junto con el url en patchOpportunityField.
      return {};
    case "url":
      return { url: normalizeUrl(value) };
    case "location":
      return { location: value.trim() || null };
    case "salaryRange":
      return { salaryRange: value.trim() || null };
    case "value":
      return { value: parseMoney(value) };
    case "jobDescription":
      return { jobDescription: value.trim() || null };
    case "priority":
      return { priority: value as Priority };
    case "appliedAt":
      return { appliedAt: parseDateInput(value) };
    case "nextFollowUpAt":
      return { nextFollowUpAt: parseDateTimeInput(value, timeZone) };
    case "cvVersionId":
      return { cvVersionId: value || null };
    case "notes":
      return { notes: value.trim() || null };
  }
}

export async function patchOpportunityField(
  id: string,
  field: OpportunityField,
  value: string
) {
  if (!OPPORTUNITY_FIELDS.includes(field)) {
    return { ok: false as const, error: "Campo no editable." };
  }
  const mask = { [field]: true } as { [K in OpportunityField]?: true };
  const parsed = OpportunitySchema.pick(mask).safeParse({ [field]: value });
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }

  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const data = cleanOpportunityField(field, value, timeZone);

  // Reglas al cambiar de etapa desde la edición in-context (espejo de
  // updateOpportunityStage):
  if (field === "stage") {
    const current = await prisma.opportunity.findFirst({
      where: { id, userId },
      select: { appliedAt: true, track: true },
    });
    if (!current) {
      return { ok: false as const, error: "No encontré la oportunidad." };
    }
    const t = (isTrack(current.track) ? current.track : DEFAULT_TRACK) as Track;
    const stages = await getTrackStages(t);
    // La etapa tiene que existir en el embudo del track: si no, la card quedaría
    // invisible en el kanban y en los stat tiles del dashboard.
    if (!stages.some((s) => s.key === value)) {
      return { ok: false as const, error: "Esa etapa no existe en el embudo." };
    }
    // Al pasar a "Aplicada" sin fecha, la fijamos ahora (búsqueda laboral).
    if (value === "APPLIED" && !current.appliedAt) {
      data.appliedAt = new Date();
    }
    // Al llegar a la ÚLTIMA etapa (card finalizada), cerramos el follow-up.
    if (stages[stages.length - 1]?.key === value) {
      data.nextFollowUpAt = null;
    }
  }

  // Origen y link van juntos: si el link es de Upwork/LinkedIn/Indeed, de ahí
  // salen el origen y el id externo (y se chequea que no esté duplicado).
  if (field === "source" || field === "url") {
    const current = await prisma.opportunity.findFirst({
      where: { id, userId },
      select: { source: true, url: true },
    });
    if (!current) {
      return { ok: false as const, error: "No encontré la oportunidad." };
    }
    const resolved = resolveSource(
      field === "source" ? value : current.source,
      field === "url" ? normalizeUrl(value) : current.url
    );
    const dup = await findDuplicate(userId, resolved, id);
    if (dup) return duplicateResult(dup);
    Object.assign(data, resolved);
  }

  let count: number;
  try {
    ({ count } = await prisma.opportunity.updateMany({
      where: { id, userId },
      data,
    }));
  } catch (e) {
    if (isUniqueViolation(e)) return RACE_DUPLICATE;
    throw e;
  }
  if (count === 0) {
    return { ok: false as const, error: "No encontré la oportunidad." };
  }
  // Configurar un follow-up desde la edición in-context cuenta como "Fijar Radar".
  if (field === "nextFollowUpAt" && data.nextFollowUpAt) {
    await completeMission(userId, "setRadar");
  }
  revalidatePath("/oportunidades");
  revalidatePath(`/oportunidades/${id}`);
  return { ok: true as const };
}

export async function deleteOpportunity(id: string) {
  const userId = await currentUserId();
  // La bitácora (Actividad interna IDEA/AVANCE) muere con la oportunidad: no hay
  // contacto que la sostenga, así que la borramos explícitamente ANTES de que el
  // SetNull de la FK de Touchpoint la deje huérfana. Las interacciones (ligadas
  // a un contacto) sobreviven con opportunityId = null, como hasta ahora.
  await prisma.$transaction([
    prisma.touchpoint.deleteMany({
      where: { userId, opportunityId: id, type: { in: INTERNAL_TOUCHPOINT_TYPES } },
    }),
    prisma.opportunity.deleteMany({ where: { id, userId } }),
  ]);
  revalidatePath("/oportunidades");
  return { ok: true as const };
}

/**
 * "Ponme al día": en vez de redactar un mensaje, la IA resume el estado real de
 * UN proyecto (tareas, bitácora, timeline) y te da una guía para retomarlo.
 * Pensado para el modo freelance, donde un proyecto puede ser propio o de cliente.
 */
export async function catchMeUp(opportunityId: string): Promise<
  { ok: true; text: string } | { ok: false; error: string }
> {
  const userId = await currentUserId();
  const o = await prisma.opportunity.findFirst({
    where: { id: opportunityId, userId },
    include: {
      company: true,
      projectTasks: { orderBy: [{ done: "asc" }, { order: "asc" }] },
      // Actividad (Fase 3): un solo stream. La bitácora son los touchpoints
      // internos IDEA/AVANCE; las interacciones, el resto. Los separamos abajo.
      touchpoints: { orderBy: { occurredAt: "desc" }, take: 20 },
    },
  });
  if (!o) return { ok: false as const, error: "No encontré el proyecto." };

  const track = (isTrack(o.track) ? o.track : DEFAULT_TRACK) as Track;
  const vocab = getVocab(track);
  const timeZone = await getUserTimeZone(userId);
  const iso = (d: Date) => toIsoDay(d, timeZone);
  const isOwn = o.kind === "own";

  const pending = o.projectTasks.filter((t) => !t.done);
  const done = o.projectTasks.filter((t) => t.done);
  const bitacora = o.touchpoints.filter((t) =>
    INTERNAL_TOUCHPOINT_TYPES.includes(t.type)
  );
  const interactions = o.touchpoints.filter(
    (t) => !INTERNAL_TOUCHPOINT_TYPES.includes(t.type)
  );

  const ctx = [
    `Proyecto: ${o.title}${o.company ? ` (${o.company.name})` : ""}`,
    vocab.hasDelivery
      ? `Tipo: ${projectKindLabels[(o.kind as ProjectKind) ?? "client"]}`
      : "",
    `Etapa: ${o.stage}`,
    o.value != null ? `Monto: ${o.value.toLocaleString("es-AR")}` : "",
    o.nextFollowUpAt
      ? `Próximo follow-up: ${iso(o.nextFollowUpAt)}${o.nextFollowUpAt < new Date() ? " (VENCIDO)" : ""}`
      : "Sin follow-up agendado.",
    o.jobDescription ? `Alcance/contexto: ${userData(o.jobDescription, 800)}` : "",
    o.notes ? `Notas: ${userData(o.notes, 800)}` : "",
    "",
    `Tareas hechas (${done.length}): ${done.map((t) => t.title).join("; ") || "—"}`,
    `Tareas pendientes (${pending.length}): ${pending.map((t) => t.title).join("; ") || "—"}`,
    "",
    "Bitácora (más reciente primero):",
    bitacora.length
      ? bitacora
          .slice(0, 10)
          .map(
            (n) =>
              `- [${touchpointTypeLabels[n.type]}] ${iso(n.occurredAt)}: ${userData(n.note ?? "", 300)}`
          )
          .join("\n")
      : "(sin entradas)",
    "",
    "Timeline reciente:",
    interactions.length
      ? interactions
          .slice(0, 5)
          .map(
            (t) =>
              `- ${touchpointTypeLabels[t.type]} (${iso(t.occurredAt)})${t.note ? `: ${userData(t.note, 200)}` : ""}`
          )
          .join("\n")
      : "(sin interacciones)",
  ]
    .filter(Boolean)
    .join("\n");

  const system = [
    "Sos el asistente de Konexo, un CRM personal local-first. Tu tarea ahora NO es redactar un mensaje: es poner al usuario al día con UN proyecto leyendo su estado real, para que pueda retomarlo en minutos.",
    "Respondé en español, en texto plano sin Markdown (la interfaz no lo renderiza). Sé concreto y breve. No inventes datos que no estén en el contexto.",
    isOwn
      ? "Este es un proyecto PROPIO del usuario (lo trabaja él, usa Konexo para registrar avances). No hay un cliente a quien escribirle: no propongas mensajes de outreach, enfocate en la ejecución."
      : "Este es un proyecto DE CLIENTE. No redactes un mensaje para el cliente salvo que el usuario lo pida después; ahora solo ponelo al día.",
    "Estructurá la respuesta así: 1) Estado en 2-3 líneas. 2) Último avance. 3) Qué falta (pendientes). 4) Próximos 2-3 pasos concretos. 5) Riesgos o cosas trabadas (si hay).",
    INJECTION_GUARD,
  ].join("\n");

  return generateAiText({ system, prompt: ctx, surface: "catchup" });
}

export async function updateOpportunityStage(id: string, stage: string) {
  const userId = await currentUserId();
  const current = await prisma.opportunity.findFirst({
    where: { id, userId },
    select: { appliedAt: true, track: true },
  });
  if (!current) {
    return { ok: false as const, error: "No encontré la oportunidad." };
  }

  const t = (isTrack(current.track) ? current.track : DEFAULT_TRACK) as Track;
  const stages = await getTrackStages(t);
  // La etapa tiene que existir en el embudo del track: una etapa fantasma dejaría
  // la card invisible en el kanban y en los stat tiles del dashboard.
  if (!stages.some((s) => s.key === stage)) {
    return { ok: false as const, error: "Esa etapa no existe en el embudo." };
  }

  const data: { stage: string; appliedAt?: Date; nextFollowUpAt?: null } = {
    stage,
  };
  // Si pasa a Aplicada y no tenía fecha, la marcamos ahora (solo búsqueda laboral).
  if (stage === "APPLIED" && !current.appliedAt) {
    data.appliedAt = new Date();
  }
  // Al llegar a la ÚLTIMA etapa del embudo (card "finalizada"), cerramos el
  // follow-up pendiente: una oportunidad terminada no debe seguir apareciendo en
  // la agenda ni entre los vencidos del Dashboard/Calendario.
  if (stages[stages.length - 1]?.key === stage) {
    data.nextFollowUpAt = null;
  }

  await prisma.opportunity.updateMany({ where: { id, userId }, data });
  revalidatePath("/oportunidades");
  revalidatePath(`/oportunidades/${id}`);
  return { ok: true as const };
}
