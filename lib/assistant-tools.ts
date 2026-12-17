// Herramientas que el asistente IA puede invocar para consultar el CRM. Son
// envoltorios finos de lib/crm-read.ts: el userId, el modo y la zona horaria
// los fija el servidor al armar el set (desde la sesión), nunca el modelo.

import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  getCompany,
  getContact,
  getOpportunity,
  recentActivity,
  searchCompanies,
  searchContacts,
  searchOpportunities,
  compact,
  MAX_LIMIT,
  type ReadScope,
} from "@/lib/crm-read";
import type { Track } from "@/lib/tracks";

const modo = z
  .enum(["actual", "todos"])
  .optional()
  .describe('"actual" (por defecto) = solo el modo activo; "todos" = todos los modos del usuario.');

const limit = z
  .number()
  .int()
  .min(1)
  .max(MAX_LIMIT)
  .optional()
  .describe(`Máximo de resultados (por defecto 30, hasta ${MAX_LIMIT}).`);

const id = z.string().min(1).max(64).describe("Id devuelto por una búsqueda.");

/** Set de herramientas de lectura para el usuario y modo de esta request. */
export function readTools(base: { userId: string; track: Track; timeZone: string }): ToolSet {
  const scopeFor = (m?: "actual" | "todos"): ReadScope => ({
    userId: base.userId,
    timeZone: base.timeZone,
    track: m === "todos" ? null : base.track,
  });
  const detail: ReadScope = { ...base };

  return compactResults({
    buscar_empresas: tool({
      description:
        "Lista las empresas/cuentas del usuario con industria, ubicación y cuántas oportunidades y contactos tiene cada una. Sin filtros devuelve todas (hasta el límite); `total` dice cuántas hay en total.",
      inputSchema: z.object({
        texto: z.string().max(200).optional().describe("Parte del nombre."),
        industria: z.string().max(200).optional(),
        sinOportunidades: z
          .boolean()
          .optional()
          .describe("true = solo las que no tienen ninguna oportunidad."),
        modo,
        limite: limit,
      }),
      execute: (a) =>
        searchCompanies(scopeFor(a.modo), {
          query: a.texto,
          industry: a.industria,
          withoutOpportunities: a.sinOportunidades,
          limit: a.limite,
        }),
    }),

    ver_empresa: tool({
      description: "Detalle de una empresa: datos, notas, todas sus oportunidades y contactos.",
      inputSchema: z.object({ id }),
      execute: (a) => getCompany(detail, a.id),
    }),

    buscar_oportunidades: tool({
      description:
        "Lista oportunidades (en freelance: proyectos) con empresa, etapa, estado, prioridad, monto, origen y follow-up. Por defecto incluye abiertas, ganadas y perdidas.",
      inputSchema: z.object({
        texto: z.string().max(200).optional().describe("Parte del título o del nombre de la empresa."),
        estado: z
          .enum(["open", "won", "lost", "all"])
          .optional()
          .describe("open = abiertas, won = ganadas, lost = perdidas, all = todas (por defecto)."),
        etapa: z.string().max(60).optional().describe("Key exacta de la etapa."),
        origen: z
          .enum(["upwork", "linkedin", "indeed", "referral", "direct", "own", "other"])
          .optional(),
        empresaId: z.string().max(64).optional(),
        followUpVencido: z.boolean().optional().describe("true = solo con follow-up vencido."),
        modo,
        limite: limit,
      }),
      execute: (a) =>
        searchOpportunities(scopeFor(a.modo), {
          query: a.texto,
          status: a.estado,
          stage: a.etapa,
          source: a.origen,
          companyId: a.empresaId,
          overdueFollowUp: a.followUpVencido,
          limit: a.limite,
        }),
    }),

    ver_oportunidad: tool({
      description:
        "Detalle completo de una oportunidad: descripción del aviso, notas, contactos de la empresa, tareas, fit, resultado y su historial de actividad.",
      inputSchema: z.object({ id }),
      execute: (a) => getOpportunity(detail, a.id),
    }),

    buscar_contactos: tool({
      description: "Lista contactos con rol, email, empresa, fuerza del vínculo y follow-up.",
      inputSchema: z.object({
        texto: z
          .string()
          .max(200)
          .optional()
          .describe("Parte del nombre, rol, email o empresa."),
        empresaId: z.string().max(64).optional(),
        vinculo: z.enum(["COLD", "WARM", "STRONG"]).optional(),
        followUpVencido: z.boolean().optional(),
        modo,
        limite: limit,
      }),
      execute: (a) =>
        searchContacts(scopeFor(a.modo), {
          query: a.texto,
          companyId: a.empresaId,
          strength: a.vinculo,
          overdueFollowUp: a.followUpVencido,
          limit: a.limite,
        }),
    }),

    ver_contacto: tool({
      description: "Detalle de un contacto: datos, notas y su historial de interacciones.",
      inputSchema: z.object({ id }),
      execute: (a) => getContact(detail, a.id),
    }),

    actividad_reciente: tool({
      description:
        "Interacciones y notas registradas en los últimos N días (emails, llamadas, reuniones, ideas, avances).",
      inputSchema: z.object({
        dias: z.number().int().min(1).max(365).optional().describe("Por defecto 14."),
        modo,
        limite: limit,
      }),
      execute: (a) => recentActivity(scopeFor(a.modo), { days: a.dias, limit: a.limite }),
    }),
  });
}

/** Envuelve cada execute para quitar campos vacíos del resultado (ver compact). */
function compactResults(tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      t.execute
        ? { ...t, execute: async (...args: Parameters<NonNullable<typeof t.execute>>) => compact(await t.execute!(...args)) }
        : t,
    ])
  );
}
