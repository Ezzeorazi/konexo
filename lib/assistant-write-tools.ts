// Herramientas de ESCRITURA del asistente IA. Crear y editar se ejecutan
// directo, reusando las mismas Server Actions que la app (validación Zod,
// dedupe de avisos, misiones, revalidación): la IA no puede hacer nada que el
// usuario no pueda hacer desde la interfaz. Borrar NUNCA se ejecuta acá: la
// herramienta solo PROPONE y el chat muestra una tarjeta que el usuario tiene
// que confirmar (confirmAssistantDeletion). Así, ni un error del modelo ni un
// texto armado en un aviso (inyección) pueden borrar nada sin un clic.

import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getTrackStages } from "@/lib/stages";
import { isTrack, type Track } from "@/lib/tracks";
import { TOUCHPOINT_TYPES } from "@/lib/labels";
import { createCompany, patchCompanyField, type CompanyField } from "@/app/(app)/empresas/actions";
import {
  createContact,
  createTouchpoint,
  patchContactField,
  type ContactField,
} from "@/app/(app)/contactos/actions";
import {
  createOpportunity,
  patchOpportunityField,
  updateOpportunityStage,
  type OpportunityField,
} from "@/app/(app)/oportunidades/actions";

/** Tope de creaciones/ediciones por mensaje: un pedido masivo va por partes. */
export const MAX_WRITES_PER_MESSAGE = 10;
/** Tope de elementos en una propuesta de borrado. */
export const MAX_DELETE_ITEMS = 100;

export const DELETABLE = ["empresa", "oportunidad", "contacto"] as const;
export type Deletable = (typeof DELETABLE)[number];

/** Un cambio hecho por la IA, para mostrarlo en el chat con link. */
export type AssistantChange = {
  accion: "creó" | "editó";
  entidad: Deletable | "actividad";
  id: string;
  nombre: string;
  href: string | null;
};

/** Lo que la IA propone borrar; se ejecuta solo si el usuario confirma. */
export type DeletionProposal = {
  entidad: Deletable;
  items: { id: string; nombre: string }[];
};

const HREF: Record<Deletable, string> = {
  empresa: "/empresas",
  oportunidad: "/oportunidades",
  contacto: "/contactos",
};

/** Convención para vaciar un campo al editar (dicha una vez por herramienta). */
const CLEAR_HINT = 'Para vaciar un campo mandá "".';
const followUp = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?)?$/)
  .optional()
  .describe('Próximo recordatorio, hora local: "yyyy-MM-dd" o "yyyy-MM-ddTHH:mm".');

type Base = { userId: string; track: Track };

export function writeTools(base: Base): ToolSet {
  let writes = 0;
  // Cada creación/edición pasa por acá: tope por mensaje.
  const budget = () => {
    if (writes >= MAX_WRITES_PER_MESSAGE) {
      return {
        ok: false as const,
        error: `Llegaste al tope de ${MAX_WRITES_PER_MESSAGE} cambios por mensaje. Decile al usuario qué falta y que te pida seguir en otro mensaje.`,
      };
    }
    writes++;
    return null;
  };

  const ownCompany = async (id: string | undefined) =>
    !id || (await prisma.company.count({ where: { id, userId: base.userId } })) > 0;
  const ownContact = async (id: string | undefined) =>
    !id || (await prisma.contact.count({ where: { id, userId: base.userId } })) > 0;
  const ownOpportunity = async (id: string | undefined) =>
    !id || (await prisma.opportunity.count({ where: { id, userId: base.userId } })) > 0;

  /** Aplica campos de a uno con la patch action; corta en el primer error. */
  async function applyPatches<F extends string>(
    id: string,
    fields: [F, string | undefined][],
    patch: (id: string, field: F, value: string) => Promise<{ ok: boolean; error?: string }>
  ) {
    for (const [field, value] of fields) {
      if (value === undefined) continue;
      const res = await patch(id, field, value);
      if (!res.ok) return res.error ?? "No se pudo guardar.";
    }
    return null;
  }

  const missingName = { ok: false as const, error: "Para crear hace falta el nombre." };

  return {
    guardar_empresa: tool({
      description: `Sin id crea una empresa en el modo activo; con id edita solo los campos enviados. ${CLEAR_HINT}`,
      inputSchema: z.object({
        id: z.string().max(64).optional(),
        nombre: z.string().min(1).max(200).optional(),
        industria: z.string().max(200).optional(),
        ubicacion: z.string().max(200).optional(),
        web: z.string().max(2000).optional(),
        notas: z.string().max(5000).optional(),
      }),
      execute: async (a) => {
        if (a.id && !(await ownCompany(a.id))) return { ok: false, error: "No encontré esa empresa." };
        if (!a.id && !a.nombre) return missingName;
        const over = budget();
        if (over) return over;
        if (!a.id) {
          const res = await createCompany({
            name: a.nombre!,
            track: base.track,
            industry: a.industria,
            location: a.ubicacion,
            website: a.web,
            notes: a.notas,
          });
          if (!res.ok) return res;
          return change("creó", "empresa", res.id, a.nombre!);
        }
        const fields: [CompanyField, string | undefined][] = [
          ["name", a.nombre],
          ["industry", a.industria],
          ["location", a.ubicacion],
          ["website", a.web],
          ["notes", a.notas],
        ];
        const error = await applyPatches(a.id, fields, patchCompanyField);
        if (error) return { ok: false, error };
        return change("editó", "empresa", a.id, await nameOf("empresa", a.id));
      },
    }),

    guardar_oportunidad: tool({
      description: `Sin id crea una oportunidad (en freelance: proyecto) en el modo activo; con id edita solo los campos enviados, incluida la etapa (mover en el embudo). El link de Indeed/LinkedIn/Upwork detecta el origen y evita duplicados. ${CLEAR_HINT}`,
      inputSchema: z.object({
        id: z.string().max(64).optional(),
        titulo: z.string().min(1).max(200).optional(),
        empresaId: z.string().max(64).optional(),
        etapa: z.string().max(60).optional().describe("Key o nombre de la etapa."),
        prioridad: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
        link: z.string().max(2000).optional(),
        monto: z.string().max(40).optional(),
        ubicacion: z.string().max(200).optional(),
        salario: z.string().max(120).optional(),
        descripcion: z.string().max(20000).optional(),
        notas: z.string().max(5000).optional(),
        followUp,
      }),
      execute: async (a) => {
        if (a.empresaId && !(await ownCompany(a.empresaId)))
          return { ok: false, error: "No encontré esa empresa." };
        if (!a.id) {
          if (!a.titulo) return { ok: false, error: "Para crear hace falta el título." };
          const stage = await resolveStage(base.track, a.etapa);
          if (!stage) return { ok: false, error: `La etapa "${a.etapa}" no existe en este modo.` };
          const over = budget();
          if (over) return over;
          const res = await createOpportunity({
            title: a.titulo,
            track: base.track,
            companyId: a.empresaId,
            stage,
            priority: a.prioridad ?? "MEDIUM",
            url: a.link,
            value: a.monto,
            location: a.ubicacion,
            salaryRange: a.salario,
            jobDescription: a.descripcion,
            notes: a.notas,
            nextFollowUpAt: a.followUp,
          });
          if (!res.ok) return res;
          return change("creó", "oportunidad", res.id, a.titulo);
        }
        const opp = await prisma.opportunity.findFirst({
          where: { id: a.id, userId: base.userId },
          select: { track: true, title: true },
        });
        if (!opp) return { ok: false, error: "No encontré esa oportunidad." };
        const over = budget();
        if (over) return over;
        if (a.etapa) {
          const t = isTrack(opp.track) ? opp.track : base.track;
          const stage = await resolveStage(t, a.etapa);
          if (!stage) return { ok: false, error: `La etapa "${a.etapa}" no existe en este modo.` };
          const res = await updateOpportunityStage(a.id, stage);
          if (!res.ok) return res;
        }
        const fields: [OpportunityField, string | undefined][] = [
          ["title", a.titulo],
          ["priority", a.prioridad],
          ["companyId", a.empresaId],
          ["url", a.link],
          ["value", a.monto],
          ["location", a.ubicacion],
          ["salaryRange", a.salario],
          ["jobDescription", a.descripcion],
          ["notes", a.notas],
          ["nextFollowUpAt", a.followUp],
        ];
        const error = await applyPatches(a.id, fields, patchOpportunityField);
        if (error) return { ok: false, error };
        return change("editó", "oportunidad", a.id, a.titulo ?? opp.title);
      },
    }),

    guardar_contacto: tool({
      description: `Sin id crea un contacto (persona) en el modo activo; con id edita solo los campos enviados. ${CLEAR_HINT}`,
      inputSchema: z.object({
        id: z.string().max(64).optional(),
        nombre: z.string().min(1).max(200).optional(),
        rol: z.string().max(200).optional(),
        empresaId: z.string().max(64).optional(),
        email: z.string().max(320).optional(),
        telefono: z.string().max(60).optional(),
        linkedin: z.string().max(2000).optional(),
        vinculo: z.enum(["COLD", "WARM", "STRONG"]).optional(),
        notas: z.string().max(5000).optional(),
        followUp,
      }),
      execute: async (a) => {
        if (a.id && !(await ownContact(a.id))) return { ok: false, error: "No encontré ese contacto." };
        if (a.empresaId && !(await ownCompany(a.empresaId)))
          return { ok: false, error: "No encontré esa empresa." };
        if (!a.id && !a.nombre) return missingName;
        const over = budget();
        if (over) return over;
        if (!a.id) {
          const res = await createContact({
            name: a.nombre!,
            track: base.track,
            role: a.rol,
            companyId: a.empresaId,
            email: a.email,
            phone: a.telefono,
            linkedinUrl: a.linkedin,
            relationshipStrength: a.vinculo ?? "COLD",
            notes: a.notas,
            nextFollowUpAt: a.followUp,
          });
          if (!res.ok) return res;
          return change("creó", "contacto", res.id, a.nombre!);
        }
        const fields: [ContactField, string | undefined][] = [
          ["name", a.nombre],
          ["role", a.rol],
          ["companyId", a.empresaId],
          ["email", a.email],
          ["phone", a.telefono],
          ["linkedinUrl", a.linkedin],
          ["relationshipStrength", a.vinculo],
          ["notes", a.notas],
          ["nextFollowUpAt", a.followUp],
        ];
        const error = await applyPatches(a.id, fields, patchContactField);
        if (error) return { ok: false, error };
        return change("editó", "contacto", a.id, await nameOf("contacto", a.id));
      },
    }),

    registrar_actividad: tool({
      description:
        "Registra algo que pasó (email, llamada, reunión…) o una nota interna de proyecto (IDEA/AVANCE), en un contacto y/o una oportunidad.",
      inputSchema: z.object({
        tipo: z.enum(TOUCHPOINT_TYPES as [string, ...string[]]),
        nota: z.string().max(5000).optional(),
        fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        contactoId: z.string().max(64).optional(),
        oportunidadId: z.string().max(64).optional(),
      }),
      execute: async (a) => {
        if (!a.contactoId && !a.oportunidadId)
          return { ok: false, error: "Indicá un contacto o una oportunidad." };
        if (!(await ownContact(a.contactoId)) || !(await ownOpportunity(a.oportunidadId)))
          return { ok: false, error: "No encontré ese contacto u oportunidad." };
        const over = budget();
        if (over) return over;
        const res = await createTouchpoint({
          type: a.tipo as (typeof TOUCHPOINT_TYPES)[number],
          note: a.nota,
          occurredAt: a.fecha,
          contactId: a.contactoId,
          opportunityId: a.oportunidadId,
        });
        if (!res.ok) return res;
        const owner = a.oportunidadId
          ? { entidad: "oportunidad" as const, id: a.oportunidadId }
          : { entidad: "contacto" as const, id: a.contactoId! };
        return {
          ok: true,
          cambio: {
            accion: "creó",
            entidad: "actividad",
            id: owner.id,
            nombre: `${a.tipo} en ${await nameOf(owner.entidad, owner.id)}`,
            href: `${HREF[owner.entidad]}/${owner.id}`,
          } satisfies AssistantChange,
        };
      },
    }),

    proponer_eliminacion: tool({
      description:
        "Propone ELIMINAR empresas, oportunidades o contactos (ids de una búsqueda). NO borra: el usuario confirma en una tarjeta y va a la Papelera 30 días.",
      inputSchema: z.object({
        entidad: z.enum(DELETABLE),
        ids: z.array(z.string().min(1).max(64)).min(1).max(MAX_DELETE_ITEMS),
      }),
      execute: async (a) => {
        const items = await namesFor(base.userId, a.entidad, [...new Set(a.ids)]);
        if (items.length === 0) return { ok: false, error: "No encontré ninguno de esos elementos." };
        const proposal: DeletionProposal = { entidad: a.entidad, items };
        return {
          ok: true,
          propuesta: proposal,
          pendiente: "El usuario tiene que confirmar en la tarjeta del chat. Todavía NO se borró nada.",
          noEncontrados: a.ids.length - items.length || undefined,
        };
      },
      // La lista completa va a la tarjeta del chat (toolOutputs); al modelo le
      // basta saber cuántos quedaron propuestos. Repetirle ids y nombres solo
      // gasta tokens (Groq gratis: 8000/minuto).
      toModelOutput: ({ output }) => {
        const o = output as { propuesta?: DeletionProposal; pendiente?: string; noEncontrados?: number };
        return {
          type: "json",
          value: o.propuesta
            ? {
                ok: true,
                propuestos: o.propuesta.items.length,
                pendiente: o.pendiente ?? null,
                noEncontrados: o.noEncontrados ?? 0,
              }
            : (output as never),
        };
      },
    }),
  };

  async function nameOf(entidad: Deletable, id: string) {
    return (await namesFor(base.userId, entidad, [id]))[0]?.nombre ?? "";
  }
}

function change(accion: AssistantChange["accion"], entidad: Deletable, id: string, nombre: string) {
  return {
    ok: true,
    cambio: { accion, entidad, id, nombre, href: `${HREF[entidad]}/${id}` } satisfies AssistantChange,
  };
}

/** Acepta la key ("APPLIED") o el nombre visible ("Aplicada") de la etapa. */
async function resolveStage(track: Track, value: string | undefined) {
  const stages = await getTrackStages(track);
  if (!value) return stages[0]?.key ?? null;
  const v = value.trim().toLowerCase();
  return stages.find((s) => s.key.toLowerCase() === v || s.label.toLowerCase() === v)?.key ?? null;
}

/** Nombres de las entidades del usuario (ignora ids ajenos o inexistentes). */
export async function namesFor(userId: string, entidad: Deletable, ids: string[]) {
  const where = { userId, id: { in: ids } };
  switch (entidad) {
    case "empresa":
      return (await prisma.company.findMany({ where, select: { id: true, name: true }, orderBy: { name: "asc" } }))
        .map((r) => ({ id: r.id, nombre: r.name }));
    case "oportunidad":
      return (await prisma.opportunity.findMany({ where, select: { id: true, title: true }, orderBy: { title: "asc" } }))
        .map((r) => ({ id: r.id, nombre: r.title }));
    case "contacto":
      return (await prisma.contact.findMany({ where, select: { id: true, name: true }, orderBy: { name: "asc" } }))
        .map((r) => ({ id: r.id, nombre: r.name }));
  }
}
