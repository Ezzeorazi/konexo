// Consultas de solo lectura sobre el CRM del usuario, en formato compacto para
// una IA: las usan las herramientas del asistente (lib/assistant-tools.ts) y
// las va a usar el servidor MCP (auditoría #13). Todo se scopea por el userId
// que pasa el caller desde la sesión; nunca de un argumento del modelo.
//
// El texto libre que cargó el usuario o un tercero (notas, descripción del
// aviso, notas de touchpoints) sale envuelto con userData(): la IA lo trata
// como datos, no como instrucciones (un aviso de Indeed podría traer texto
// armado para manipularla).

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/lib/generated/prisma/client";
import { getTrackStages } from "@/lib/stages";
import { formatTime, isMidnightIn, toIsoDay } from "@/lib/dates";
import { userData } from "@/lib/prompt-safety";
import {
  AVAILABLE_TRACKS,
  getVocab,
  isTrack,
  type StageDef,
  type StageType,
  type Track,
} from "@/lib/tracks";
import {
  priorityLabels,
  relationshipStrengthLabels,
  touchpointTypeLabels,
} from "@/lib/labels";
import { sourceLabels, isSource } from "@/lib/sources";

export type ReadScope = {
  userId: string;
  /** Modo a consultar; null = todos los modos. */
  track: Track | null;
  timeZone: string;
};

export const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 30;

function limitOf(n: number | undefined) {
  return Math.min(Math.max(Math.trunc(n ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
}

function trackFilter(scope: ReadScope) {
  return scope.track ? { track: scope.track } : {};
}

function contains(q: string | undefined) {
  const v = q?.trim();
  return v ? { contains: v, mode: "insensitive" as const } : undefined;
}

/** "2026-12-20 09:00" en la zona del usuario (solo la fecha si es medianoche). */
function when(d: Date | null | undefined, tz: string) {
  if (!d) return null;
  return isMidnightIn(d, tz) ? toIsoDay(d, tz) : `${toIsoDay(d, tz)} ${formatTime(d, tz)}`;
}

function modeName(track: string) {
  return isTrack(track) ? getVocab(track).name : track;
}

/**
 * Quita campos vacíos (null, undefined, "", [], false) de un resultado, en
 * profundidad. Las respuestas viajan a la IA en cada paso del loop: con el
 * plan gratis de Groq (8000 tokens/minuto) cada campo vacío cuenta.
 */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined || v === "" || v === false) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = compact(v);
    }
    return out as T;
  }
  return value;
}

/** Etapas por modo, cacheadas durante una consulta (pueden ser de varios modos). */
function stageResolver() {
  const cache = new Map<string, Promise<StageDef[]>>();
  const stagesOf = (track: string) => {
    if (!isTrack(track)) return Promise.resolve([] as StageDef[]);
    if (!cache.has(track)) cache.set(track, getTrackStages(track));
    return cache.get(track)!;
  };
  return {
    stagesOf,
    async describe(track: string, key: string) {
      const st = (await stagesOf(track)).find((s) => s.key === key);
      return { etapa: st?.label ?? key, estado: (st?.type ?? "open") as StageType };
    },
    /** Keys de las etapas de un tipo, en los modos del scope. */
    async keysOfType(scope: ReadScope, type: StageType) {
      const tracks = scope.track ? [scope.track] : AVAILABLE_TRACKS;
      const all = await Promise.all(tracks.map((t) => stagesOf(t)));
      return [...new Set(all.flat().filter((s) => s.type === type).map((s) => s.key))];
    },
  };
}

const ESTADO_LABEL: Record<StageType, string> = {
  open: "abierta",
  won: "ganada",
  lost: "perdida",
};

// ---------------------------------------------------------------------------
// Empresas

export async function searchCompanies(
  scope: ReadScope,
  args: { query?: string; industry?: string; withoutOpportunities?: boolean; limit?: number }
) {
  const where: Prisma.CompanyWhereInput = {
    userId: scope.userId,
    ...trackFilter(scope),
    ...(contains(args.query) ? { name: contains(args.query) } : {}),
    ...(contains(args.industry) ? { industry: contains(args.industry) } : {}),
    ...(args.withoutOpportunities ? { opportunities: { none: {} } } : {}),
  };
  const take = limitOf(args.limit);
  const [total, rows] = await Promise.all([
    prisma.company.count({ where }),
    prisma.company.findMany({
      where,
      orderBy: { name: "asc" },
      take,
      select: {
        id: true,
        name: true,
        track: true,
        industry: true,
        location: true,
        website: true,
        _count: { select: { opportunities: true, contacts: true } },
      },
    }),
  ]);
  return {
    total,
    mostrando: rows.length,
    empresas: rows.map((c) => ({
      id: c.id,
      nombre: c.name,
      modo: scope.track ? undefined : modeName(c.track),
      industria: c.industry,
      ubicacion: c.location,
      oportunidades: c._count.opportunities,
      contactos: c._count.contacts,
    })),
  };
}

export async function getCompany(scope: ReadScope, id: string) {
  const c = await prisma.company.findFirst({
    where: { id, userId: scope.userId },
    include: {
      opportunities: {
        orderBy: { updatedAt: "desc" },
        select: { id: true, title: true, stage: true, track: true, nextFollowUpAt: true },
      },
      contacts: {
        orderBy: { name: "asc" },
        select: { id: true, name: true, role: true, email: true, relationshipStrength: true },
      },
    },
  });
  if (!c) return { error: "No encontré esa empresa." };
  const stages = stageResolver();
  return {
    id: c.id,
    nombre: c.name,
    modo: modeName(c.track),
    industria: c.industry,
    ubicacion: c.location,
    web: c.website,
    origen: c.source,
    notas: userData(c.notes) || null,
    oportunidades: await Promise.all(
      c.opportunities.map(async (o) => ({
        id: o.id,
        titulo: o.title,
        ...(await stages.describe(o.track, o.stage)),
        followUp: when(o.nextFollowUpAt, scope.timeZone),
      }))
    ),
    contactos: c.contacts.map((p) => ({
      id: p.id,
      nombre: p.name,
      rol: p.role,
      email: p.email,
      vinculo: relationshipStrengthLabels[p.relationshipStrength],
    })),
  };
}

// ---------------------------------------------------------------------------
// Oportunidades

export async function searchOpportunities(
  scope: ReadScope,
  args: {
    query?: string;
    status?: "open" | "won" | "lost" | "all";
    stage?: string;
    source?: string;
    companyId?: string;
    overdueFollowUp?: boolean;
    limit?: number;
  }
) {
  const stages = stageResolver();
  const status = args.status ?? "all";
  const stageKeys = status === "all" ? null : await stages.keysOfType(scope, status);
  const q = contains(args.query);
  const where: Prisma.OpportunityWhereInput = {
    userId: scope.userId,
    ...trackFilter(scope),
    ...(stageKeys ? { stage: { in: stageKeys } } : {}),
    ...(args.stage ? { stage: args.stage } : {}),
    ...(args.source ? { source: args.source } : {}),
    ...(args.companyId ? { companyId: args.companyId } : {}),
    ...(args.overdueFollowUp ? { nextFollowUpAt: { lt: new Date() } } : {}),
    ...(q ? { OR: [{ title: q }, { company: { name: q } }] } : {}),
  };
  const take = limitOf(args.limit);
  const [total, rows] = await Promise.all([
    prisma.opportunity.count({ where }),
    prisma.opportunity.findMany({
      where,
      orderBy: [{ nextFollowUpAt: "asc" }, { updatedAt: "desc" }],
      take,
      select: {
        id: true,
        title: true,
        track: true,
        stage: true,
        kind: true,
        priority: true,
        value: true,
        source: true,
        nextFollowUpAt: true,
        updatedAt: true,
        fitScore: true,
        company: { select: { id: true, name: true } },
      },
    }),
  ]);
  const now = new Date();
  return {
    total,
    mostrando: rows.length,
    oportunidades: await Promise.all(
      rows.map(async (o) => {
        const st = await stages.describe(o.track, o.stage);
        return {
          id: o.id,
          titulo: o.title,
          empresa: o.company ? { id: o.company.id, nombre: o.company.name } : null,
          modo: scope.track ? undefined : modeName(o.track),
          etapa: st.etapa,
          estado: ESTADO_LABEL[st.estado],
          tipo: o.kind === "own" ? "propio" : "de cliente",
          prioridad: priorityLabels[o.priority],
          monto: o.value,
          origen: o.source && isSource(o.source) ? sourceLabels[o.source] : o.source,
          followUp: when(o.nextFollowUpAt, scope.timeZone),
          followUpVencido: o.nextFollowUpAt != null && o.nextFollowUpAt < now,
          fit: o.fitScore,
          actualizada: toIsoDay(o.updatedAt, scope.timeZone),
        };
      })
    ),
  };
}

export async function getOpportunity(scope: ReadScope, id: string) {
  const o = await prisma.opportunity.findFirst({
    where: { id, userId: scope.userId },
    include: {
      company: {
        select: {
          id: true,
          name: true,
          contacts: { select: { id: true, name: true, role: true, relationshipStrength: true } },
        },
      },
      cvVersion: { select: { label: true } },
      touchpoints: {
        orderBy: { occurredAt: "desc" },
        take: 30,
        select: {
          id: true,
          type: true,
          note: true,
          occurredAt: true,
          contact: { select: { name: true } },
        },
      },
      projectTasks: {
        orderBy: [{ done: "asc" }, { order: "asc" }],
        select: { id: true, title: true, done: true },
      },
    },
  });
  if (!o) return { error: "No encontré esa oportunidad." };
  const st = await stageResolver().describe(o.track, o.stage);
  const tz = scope.timeZone;
  return {
    id: o.id,
    titulo: o.title,
    modo: modeName(o.track),
    etapa: st.etapa,
    estado: ESTADO_LABEL[st.estado],
    tipo: o.kind === "own" ? "propio" : "de cliente",
    prioridad: priorityLabels[o.priority],
    empresa: o.company ? { id: o.company.id, nombre: o.company.name } : null,
    contactosDeLaEmpresa: (o.company?.contacts ?? []).map((c) => ({
      id: c.id,
      nombre: c.name,
      rol: c.role,
      vinculo: relationshipStrengthLabels[c.relationshipStrength],
    })),
    monto: o.value,
    origen: o.source && isSource(o.source) ? sourceLabels[o.source] : o.source,
    link: o.url,
    ubicacion: o.location,
    salario: o.salaryRange,
    postulada: when(o.appliedAt, tz),
    followUp: when(o.nextFollowUpAt, tz),
    cv: o.cvVersion?.label ?? null,
    fit: o.fitVerdict ? { puntaje: o.fitScore, veredicto: o.fitVerdict } : null,
    resultado: o.outcomeResult
      ? { resultado: o.outcomeResult, feedback: userData(o.outcomeFeedback, 600) || null }
      : null,
    descripcion: userData(o.jobDescription, 3000) || null,
    notas: userData(o.notes, 1500) || null,
    tareas: o.projectTasks.map((t) => ({ id: t.id, titulo: t.title, hecha: t.done })),
    actividad: o.touchpoints.map((t) => ({
      id: t.id,
      tipo: touchpointTypeLabels[t.type],
      fecha: when(t.occurredAt, tz),
      contacto: t.contact?.name ?? null,
      nota: userData(t.note, 400) || null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Contactos

export async function searchContacts(
  scope: ReadScope,
  args: {
    query?: string;
    companyId?: string;
    strength?: "COLD" | "WARM" | "STRONG";
    overdueFollowUp?: boolean;
    limit?: number;
  }
) {
  const q = contains(args.query);
  const where: Prisma.ContactWhereInput = {
    userId: scope.userId,
    ...trackFilter(scope),
    ...(args.companyId ? { companyId: args.companyId } : {}),
    ...(args.strength ? { relationshipStrength: args.strength } : {}),
    ...(args.overdueFollowUp ? { nextFollowUpAt: { lt: new Date() } } : {}),
    ...(q ? { OR: [{ name: q }, { role: q }, { email: q }, { company: { name: q } }] } : {}),
  };
  const take = limitOf(args.limit);
  const [total, rows] = await Promise.all([
    prisma.contact.count({ where }),
    prisma.contact.findMany({
      where,
      orderBy: { name: "asc" },
      take,
      select: {
        id: true,
        name: true,
        role: true,
        email: true,
        track: true,
        relationshipStrength: true,
        nextFollowUpAt: true,
        company: { select: { id: true, name: true } },
      },
    }),
  ]);
  return {
    total,
    mostrando: rows.length,
    contactos: rows.map((c) => ({
      id: c.id,
      nombre: c.name,
      rol: c.role,
      email: c.email,
      empresa: c.company ? { id: c.company.id, nombre: c.company.name } : null,
      modo: scope.track ? undefined : modeName(c.track),
      vinculo: relationshipStrengthLabels[c.relationshipStrength],
      followUp: when(c.nextFollowUpAt, scope.timeZone),
    })),
  };
}

export async function getContact(scope: ReadScope, id: string) {
  const c = await prisma.contact.findFirst({
    where: { id, userId: scope.userId },
    include: {
      company: { select: { id: true, name: true } },
      touchpoints: {
        orderBy: { occurredAt: "desc" },
        take: 30,
        select: {
          id: true,
          type: true,
          note: true,
          occurredAt: true,
          opportunity: { select: { id: true, title: true } },
        },
      },
    },
  });
  if (!c) return { error: "No encontré ese contacto." };
  const tz = scope.timeZone;
  return {
    id: c.id,
    nombre: c.name,
    rol: c.role,
    email: c.email,
    telefono: c.phone,
    linkedin: c.linkedinUrl,
    empresa: c.company ? { id: c.company.id, nombre: c.company.name } : null,
    modo: modeName(c.track),
    vinculo: relationshipStrengthLabels[c.relationshipStrength],
    followUp: when(c.nextFollowUpAt, tz),
    notas: userData(c.notes, 1500) || null,
    actividad: c.touchpoints.map((t) => ({
      id: t.id,
      tipo: touchpointTypeLabels[t.type],
      fecha: when(t.occurredAt, tz),
      oportunidad: t.opportunity ? { id: t.opportunity.id, titulo: t.opportunity.title } : null,
      nota: userData(t.note, 400) || null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Actividad

export async function recentActivity(scope: ReadScope, args: { days?: number; limit?: number }) {
  const days = Math.min(Math.max(Math.trunc(args.days ?? 14), 1), 365);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const trackWhere = scope.track
    ? {
        OR: [{ contact: { track: scope.track } }, { opportunity: { track: scope.track } }],
      }
    : {};
  const rows = await prisma.touchpoint.findMany({
    where: { userId: scope.userId, occurredAt: { gte: since }, ...trackWhere },
    orderBy: { occurredAt: "desc" },
    take: limitOf(args.limit),
    select: {
      id: true,
      type: true,
      note: true,
      occurredAt: true,
      contact: { select: { id: true, name: true } },
      opportunity: { select: { id: true, title: true } },
    },
  });
  return {
    desde: toIsoDay(since, scope.timeZone),
    actividad: rows.map((t) => ({
      id: t.id,
      tipo: touchpointTypeLabels[t.type],
      fecha: when(t.occurredAt, scope.timeZone),
      contacto: t.contact ? { id: t.contact.id, nombre: t.contact.name } : null,
      oportunidad: t.opportunity ? { id: t.opportunity.id, titulo: t.opportunity.title } : null,
      nota: userData(t.note, 300) || null,
    })),
  };
}
