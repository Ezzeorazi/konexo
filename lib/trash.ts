// Papelera (30 días). Borrar = copiar la fila y sus dependientes a TrashItem y
// recién ahí borrarla, todo en una transacción. Restaurar = re-crear las filas
// con sus ids originales y re-enganchar lo que había quedado suelto (las FKs
// con SetNull). Así el resto de la app no tiene que filtrar "borrados".
//
// Lo usan las Server Actions de borrado de cada entidad y la página Papelera.
// El userId SIEMPRE lo pasa el caller desde la sesión: acá nunca se confía en
// un id de usuario que venga de afuera.

import { prisma } from "@/lib/prisma";
import type {
  Company,
  Contact,
  CookieVictory,
  CVVersion,
  Opportunity,
  Prisma,
  ProjectTask,
  Touchpoint,
} from "@/lib/generated/prisma/client";
import { INTERNAL_TOUCHPOINT_TYPES, touchpointTypeLabels } from "@/lib/labels";

export const TRASH_DAYS = 30;

export const TRASH_ENTITIES = [
  "company",
  "opportunity",
  "contact",
  "touchpoint",
  "projectTask",
  "cvVersion",
] as const;
export type TrashEntity = (typeof TRASH_ENTITIES)[number];

export const trashEntityLabels: Record<TrashEntity, string> = {
  company: "Empresa",
  opportunity: "Oportunidad",
  contact: "Contacto",
  touchpoint: "Touchpoint",
  projectTask: "Tarea",
  cvVersion: "Versión de CV",
};

// Lo que se guarda en `payload`. `v` versiona el formato por si cambia.
type CompanyPayload = { v: 1; row: Company; opportunityIds: string[]; contactIds: string[] };
type ContactPayload = { v: 1; row: Contact; touchpoints: Touchpoint[] };
type OpportunityPayload = {
  v: 1;
  row: Opportunity;
  /** Bitácora interna (IDEA/AVANCE): se borra con la oportunidad. */
  touchpoints: Touchpoint[];
  projectTasks: ProjectTask[];
  cookieVictories: CookieVictory[];
  /** Interacciones con contacto: sobreviven con opportunityId = null. */
  linkedTouchpointIds: string[];
};
type TouchpointPayload = { v: 1; row: Touchpoint };
type ProjectTaskPayload = { v: 1; row: ProjectTask };
type CvVersionPayload = { v: 1; row: CVVersion; opportunityIds: string[] };

// Campos DateTime de los modelos que viajan en el payload: JSON los guarda como
// string ISO y al restaurar hay que volverlos Date.
const DATE_KEYS = new Set([
  "createdAt",
  "updatedAt",
  "appliedAt",
  "nextFollowUpAt",
  "fitEvaluatedAt",
  "interviewPrepAt",
  "outcomeAt",
  "occurredAt",
  "completedAt",
]);

export function parsePayload<T>(json: string): T {
  return JSON.parse(json, (key, value) =>
    DATE_KEYS.has(key) && typeof value === "string" ? new Date(value) : value
  ) as T;
}

type Tx = Prisma.TransactionClient;

export type TrashResult =
  | { ok: true; trashId: string; label: string }
  | { ok: false; error: string };

const NOT_FOUND: Record<TrashEntity, string> = {
  company: "No encontré la empresa.",
  opportunity: "No encontré la oportunidad.",
  contact: "No encontré el contacto.",
  touchpoint: "No encontré el touchpoint.",
  projectTask: "No encontré la tarea.",
  cvVersion: "No encontré esa versión de CV.",
};

function expiry(from: Date) {
  return new Date(from.getTime() + TRASH_DAYS * 24 * 60 * 60 * 1000);
}

function touchpointLabel(t: Touchpoint) {
  const note = t.note?.trim().replace(/\s+/g, " ");
  return `${touchpointTypeLabels[t.type]}${note ? `: ${note.slice(0, 80)}` : ""}`;
}

/** Copia la entidad (y lo que depende de ella) a la papelera y la borra. */
export async function moveToTrash(
  userId: string,
  entity: TrashEntity,
  id: string
): Promise<TrashResult> {
  const result = await prisma.$transaction(async (tx) => {
    const snap = await snapshotAndDelete(tx, userId, entity, id);
    if (!snap) return null;
    const now = new Date();
    const item = await tx.trashItem.create({
      data: {
        userId,
        entity,
        entityId: id,
        label: snap.label.slice(0, 300),
        track: snap.track,
        payload: JSON.stringify(snap.payload),
        deletedAt: now,
        expiresAt: expiry(now),
      },
      select: { id: true, label: true },
    });
    return item;
  });
  if (!result) return { ok: false, error: NOT_FOUND[entity] };
  await purgeExpired(userId);
  return { ok: true, trashId: result.id, label: result.label };
}

async function snapshotAndDelete(
  tx: Tx,
  userId: string,
  entity: TrashEntity,
  id: string
): Promise<{ label: string; track: string | null; payload: unknown } | null> {
  switch (entity) {
    case "company": {
      const row = await tx.company.findFirst({ where: { id, userId } });
      if (!row) return null;
      const [opps, contacts] = await Promise.all([
        tx.opportunity.findMany({ where: { userId, companyId: id }, select: { id: true } }),
        tx.contact.findMany({ where: { userId, companyId: id }, select: { id: true } }),
      ]);
      await tx.company.delete({ where: { id } });
      const payload: CompanyPayload = {
        v: 1,
        row,
        opportunityIds: opps.map((o) => o.id),
        contactIds: contacts.map((c) => c.id),
      };
      return { label: row.name, track: row.track, payload };
    }
    case "contact": {
      const row = await tx.contact.findFirst({ where: { id, userId } });
      if (!row) return null;
      const touchpoints = await tx.touchpoint.findMany({ where: { userId, contactId: id } });
      // La FK de Touchpoint.contactId es Cascade: se van con el contacto.
      await tx.contact.delete({ where: { id } });
      const payload: ContactPayload = { v: 1, row, touchpoints };
      return { label: row.name, track: row.track, payload };
    }
    case "opportunity": {
      const row = await tx.opportunity.findFirst({ where: { id, userId } });
      if (!row) return null;
      const [touchpoints, linked, projectTasks, cookieVictories] = await Promise.all([
        tx.touchpoint.findMany({
          where: { userId, opportunityId: id, type: { in: INTERNAL_TOUCHPOINT_TYPES } },
        }),
        tx.touchpoint.findMany({
          where: { userId, opportunityId: id, type: { notIn: INTERNAL_TOUCHPOINT_TYPES } },
          select: { id: true },
        }),
        tx.projectTask.findMany({ where: { opportunityId: id } }),
        tx.cookieVictory.findMany({ where: { opportunityId: id } }),
      ]);
      // La bitácora interna muere con la oportunidad (no hay contacto que la
      // sostenga); las tareas y galletas caen por Cascade; las interacciones
      // quedan con opportunityId = null (SetNull).
      await tx.touchpoint.deleteMany({
        where: { userId, opportunityId: id, type: { in: INTERNAL_TOUCHPOINT_TYPES } },
      });
      await tx.opportunity.delete({ where: { id } });
      const payload: OpportunityPayload = {
        v: 1,
        row,
        touchpoints,
        projectTasks,
        cookieVictories,
        linkedTouchpointIds: linked.map((t) => t.id),
      };
      return { label: row.title, track: row.track, payload };
    }
    case "touchpoint": {
      const row = await tx.touchpoint.findFirst({ where: { id, userId } });
      if (!row) return null;
      await tx.touchpoint.delete({ where: { id } });
      const payload: TouchpointPayload = { v: 1, row };
      return { label: touchpointLabel(row), track: null, payload };
    }
    case "projectTask": {
      const row = await tx.projectTask.findFirst({ where: { id, userId } });
      if (!row) return null;
      await tx.projectTask.delete({ where: { id } });
      const payload: ProjectTaskPayload = { v: 1, row };
      return { label: row.title, track: null, payload };
    }
    case "cvVersion": {
      const row = await tx.cVVersion.findFirst({ where: { id, userId } });
      if (!row) return null;
      const opps = await tx.opportunity.findMany({
        where: { userId, cvVersionId: id },
        select: { id: true },
      });
      await tx.cVVersion.delete({ where: { id } });
      const payload: CvVersionPayload = { v: 1, row, opportunityIds: opps.map((o) => o.id) };
      return { label: row.label, track: null, payload };
    }
  }
}

export type RestoreResult =
  | { ok: true; entity: TrashEntity; entityId: string; label: string }
  | { ok: false; error: string };

class RestoreError extends Error {}

/** Re-crea lo que estaba en la papelera y saca el ítem de ahí. */
export async function restoreFromTrash(userId: string, trashId: string): Promise<RestoreResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const item = await tx.trashItem.findFirst({
        where: { id: trashId, userId, expiresAt: { gt: new Date() } },
      });
      if (!item) throw new RestoreError("Ese elemento ya no está en la papelera.");
      const entity = item.entity as TrashEntity;
      await restorePayload(tx, userId, entity, item.payload);
      await tx.trashItem.delete({ where: { id: item.id } });
      return { ok: true as const, entity, entityId: item.entityId, label: item.label };
    });
  } catch (err) {
    if (err instanceof RestoreError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Devuelve el id si existe y es del usuario; si no, null (la FK quedaría rota). */
async function ownCompany(tx: Tx, userId: string, id: string | null) {
  if (!id) return null;
  return (await tx.company.count({ where: { id, userId } })) ? id : null;
}
async function ownContact(tx: Tx, userId: string, id: string | null) {
  if (!id) return null;
  return (await tx.contact.count({ where: { id, userId } })) ? id : null;
}
async function ownOpportunity(tx: Tx, userId: string, id: string | null) {
  if (!id) return null;
  return (await tx.opportunity.count({ where: { id, userId } })) ? id : null;
}
async function ownCv(tx: Tx, userId: string, id: string | null) {
  if (!id) return null;
  return (await tx.cVVersion.count({ where: { id, userId } })) ? id : null;
}

async function restorePayload(tx: Tx, userId: string, entity: TrashEntity, json: string) {
  switch (entity) {
    case "company": {
      const p = parsePayload<CompanyPayload>(json);
      await tx.company.create({ data: { ...p.row, userId } });
      // Re-engancha solo lo que sigue suelto: si mientras tanto el usuario le
      // asignó otra empresa, no se la pisamos.
      await tx.opportunity.updateMany({
        where: { userId, id: { in: p.opportunityIds }, companyId: null },
        data: { companyId: p.row.id },
      });
      await tx.contact.updateMany({
        where: { userId, id: { in: p.contactIds }, companyId: null },
        data: { companyId: p.row.id },
      });
      return;
    }
    case "contact": {
      const p = parsePayload<ContactPayload>(json);
      await tx.contact.create({
        data: { ...p.row, userId, companyId: await ownCompany(tx, userId, p.row.companyId) },
      });
      for (const t of p.touchpoints) {
        await tx.touchpoint.create({
          data: { ...t, userId, opportunityId: await ownOpportunity(tx, userId, t.opportunityId) },
        });
      }
      return;
    }
    case "opportunity": {
      const p = parsePayload<OpportunityPayload>(json);
      const { row } = p;
      if (row.source && row.externalId) {
        const clash = await tx.opportunity.findFirst({
          where: { userId, source: row.source, externalId: row.externalId },
          select: { title: true },
        });
        if (clash) {
          throw new RestoreError(
            `No se puede restaurar: ya cargaste ese mismo aviso en "${clash.title}".`
          );
        }
      }
      await tx.opportunity.create({
        data: {
          ...row,
          userId,
          companyId: await ownCompany(tx, userId, row.companyId),
          cvVersionId: await ownCv(tx, userId, row.cvVersionId),
        },
      });
      if (p.touchpoints.length)
        await tx.touchpoint.createMany({
          data: p.touchpoints.map((t) => ({ ...t, userId, contactId: null })),
        });
      if (p.projectTasks.length)
        await tx.projectTask.createMany({ data: p.projectTasks.map((t) => ({ ...t, userId })) });
      if (p.cookieVictories.length)
        await tx.cookieVictory.createMany({
          data: p.cookieVictories.map((c) => ({ ...c, userId })),
        });
      await tx.touchpoint.updateMany({
        where: { userId, id: { in: p.linkedTouchpointIds }, opportunityId: null },
        data: { opportunityId: row.id },
      });
      return;
    }
    case "touchpoint": {
      const { row } = parsePayload<TouchpointPayload>(json);
      const contactId = await ownContact(tx, userId, row.contactId);
      const opportunityId = await ownOpportunity(tx, userId, row.opportunityId);
      if (!contactId && !opportunityId) {
        throw new RestoreError(
          "No se puede restaurar: su contacto u oportunidad ya no existe. Restaurá eso primero."
        );
      }
      await tx.touchpoint.create({ data: { ...row, userId, contactId, opportunityId } });
      return;
    }
    case "projectTask": {
      const { row } = parsePayload<ProjectTaskPayload>(json);
      if (!(await ownOpportunity(tx, userId, row.opportunityId))) {
        throw new RestoreError(
          "No se puede restaurar: su proyecto ya no existe. Restauralo primero."
        );
      }
      await tx.projectTask.create({ data: { ...row, userId } });
      return;
    }
    case "cvVersion": {
      const p = parsePayload<CvVersionPayload>(json);
      await tx.cVVersion.create({ data: { ...p.row, userId } });
      await tx.opportunity.updateMany({
        where: { userId, id: { in: p.opportunityIds }, cvVersionId: null },
        data: { cvVersionId: p.row.id },
      });
      return;
    }
    default:
      throw new RestoreError("Tipo de elemento desconocido.");
  }
}

/** Borra para siempre lo vencido del usuario. Se llama al borrar y al listar. */
export async function purgeExpired(userId: string, now: Date = new Date()) {
  await prisma.trashItem.deleteMany({ where: { userId, expiresAt: { lte: now } } });
}

export type TrashListItem = {
  id: string;
  entity: TrashEntity;
  label: string;
  track: string | null;
  deletedAt: Date;
  expiresAt: Date;
};

export async function listTrash(userId: string): Promise<TrashListItem[]> {
  await purgeExpired(userId);
  const rows = await prisma.trashItem.findMany({
    where: { userId },
    orderBy: { deletedAt: "desc" },
    select: { id: true, entity: true, label: true, track: true, deletedAt: true, expiresAt: true },
  });
  return rows.map((r) => ({ ...r, entity: r.entity as TrashEntity }));
}

export async function deleteTrashItem(userId: string, trashId: string) {
  const { count } = await prisma.trashItem.deleteMany({ where: { id: trashId, userId } });
  return count > 0;
}

export async function emptyTrash(userId: string) {
  const { count } = await prisma.trashItem.deleteMany({ where: { userId } });
  return count;
}
