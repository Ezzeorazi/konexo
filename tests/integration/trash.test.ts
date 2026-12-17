import { describe, it, expect } from "vitest";
import { db, setUser, USER_A, USER_B } from "./ctx";
import { deleteCompany } from "@/app/(app)/empresas/actions";
import { deleteContact, deleteTouchpoint } from "@/app/(app)/contactos/actions";
import { deleteOpportunity } from "@/app/(app)/oportunidades/actions";
import { deleteProjectTask } from "@/app/(app)/oportunidades/project-actions";
import { deleteCVVersion } from "@/app/(app)/configuracion/actions";
import {
  deleteTrashItemForever,
  emptyTrashAction,
  restoreTrashItem,
} from "@/app/(app)/papelera/actions";
import { listTrash, TRASH_DAYS } from "@/lib/trash";

// Papelera: borrar manda la entidad (con sus dependientes) a TrashItem durante
// 30 días; restaurar la re-crea con su id y re-engancha lo que quedó suelto.

const DAY = 24 * 60 * 60 * 1000;

function trashIdOf(res: { ok: boolean; trashId?: string }) {
  expect(res.ok).toBe(true);
  return res.trashId!;
}

async function seed(userId = USER_A) {
  const p = db();
  const company = await p.company.create({ data: { userId, name: "Acme SA" } });
  const opp = await p.opportunity.create({
    data: {
      userId,
      title: "Backend en Acme",
      companyId: company.id,
      source: "indeed",
      externalId: "3f2a1b4c5d6e7f80",
      appliedAt: new Date("2026-12-01T12:00:00Z"),
      nextFollowUpAt: new Date("2026-12-20T14:00:00Z"),
    },
  });
  const contact = await p.contact.create({
    data: { userId, name: "Ana Recruiter", companyId: company.id },
  });
  const interaction = await p.touchpoint.create({
    data: { userId, type: "EMAIL", note: "Le escribí", contactId: contact.id, opportunityId: opp.id },
  });
  const idea = await p.touchpoint.create({
    data: { userId, type: "IDEA", note: "Mandar portfolio", opportunityId: opp.id },
  });
  const task = await p.projectTask.create({
    data: { userId, opportunityId: opp.id, title: "Preparar entrevista", done: true, completedAt: new Date() },
  });
  return { company, opp, contact, interaction, idea, task };
}

describe("papelera", () => {
  it("borrar una empresa la manda a la papelera y desengancha sin borrar lo vinculado", async () => {
    const { company, opp, contact } = await seed();
    const trashId = trashIdOf(await deleteCompany(company.id));

    expect(await db().company.count()).toBe(0);
    expect((await db().opportunity.findUnique({ where: { id: opp.id } }))?.companyId).toBeNull();
    expect((await db().contact.findUnique({ where: { id: contact.id } }))?.companyId).toBeNull();

    const item = await db().trashItem.findUnique({ where: { id: trashId } });
    expect(item).toMatchObject({ entity: "company", entityId: company.id, label: "Acme SA", track: "jobs" });
    const ttl = item!.expiresAt.getTime() - item!.deletedAt.getTime();
    expect(ttl).toBe(TRASH_DAYS * DAY);

    // Restaurar la re-crea con el mismo id y re-engancha oportunidad y contacto.
    expect(await restoreTrashItem(trashId)).toMatchObject({ ok: true, entityId: company.id });
    expect((await db().company.findUnique({ where: { id: company.id } }))?.name).toBe("Acme SA");
    expect((await db().opportunity.findUnique({ where: { id: opp.id } }))?.companyId).toBe(company.id);
    expect((await db().contact.findUnique({ where: { id: contact.id } }))?.companyId).toBe(company.id);
    expect(await db().trashItem.count()).toBe(0);
  });

  it("al restaurar una empresa no pisa la empresa que se le asignó mientras tanto", async () => {
    const { company, opp } = await seed();
    const trashId = trashIdOf(await deleteCompany(company.id));
    const other = await db().company.create({ data: { userId: USER_A, name: "Otra" } });
    await db().opportunity.update({ where: { id: opp.id }, data: { companyId: other.id } });

    await restoreTrashItem(trashId);
    expect((await db().opportunity.findUnique({ where: { id: opp.id } }))?.companyId).toBe(other.id);
  });

  it("una oportunidad vuelve con su bitácora, tareas, fechas y la interacción re-enganchada", async () => {
    const { opp, interaction, idea, task } = await seed();
    const trashId = trashIdOf(await deleteOpportunity(opp.id));

    expect(await db().opportunity.count()).toBe(0);
    expect(await db().touchpoint.findUnique({ where: { id: idea.id } })).toBeNull();
    expect(await db().projectTask.count()).toBe(0);
    // La interacción con el contacto sobrevive suelta.
    expect((await db().touchpoint.findUnique({ where: { id: interaction.id } }))?.opportunityId).toBeNull();

    expect((await restoreTrashItem(trashId)).ok).toBe(true);
    const back = await db().opportunity.findUnique({ where: { id: opp.id } });
    expect(back).toMatchObject({
      title: "Backend en Acme",
      source: "indeed",
      externalId: "3f2a1b4c5d6e7f80",
      companyId: opp.companyId,
    });
    expect(back?.appliedAt?.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(back?.nextFollowUpAt?.toISOString()).toBe("2026-12-20T14:00:00.000Z");
    expect((await db().touchpoint.findUnique({ where: { id: idea.id } }))?.note).toBe("Mandar portfolio");
    expect((await db().projectTask.findUnique({ where: { id: task.id } }))?.done).toBe(true);
    expect((await db().touchpoint.findUnique({ where: { id: interaction.id } }))?.opportunityId).toBe(opp.id);
  });

  it("no restaura una oportunidad si mientras tanto se cargó el mismo aviso", async () => {
    const { opp } = await seed();
    const trashId = trashIdOf(await deleteOpportunity(opp.id));
    await db().opportunity.create({
      data: { userId: USER_A, title: "La cargué de nuevo", source: "indeed", externalId: "3f2a1b4c5d6e7f80" },
    });

    const res = await restoreTrashItem(trashId);
    expect(res).toEqual({
      ok: false,
      error: 'No se puede restaurar: ya cargaste ese mismo aviso en "La cargué de nuevo".',
    });
    // Sigue en la papelera para que el usuario decida.
    expect(await db().trashItem.count()).toBe(1);
  });

  it("un contacto vuelve con sus touchpoints", async () => {
    const { contact, interaction, opp } = await seed();
    const trashId = trashIdOf(await deleteContact(contact.id));
    expect(await db().touchpoint.findUnique({ where: { id: interaction.id } })).toBeNull();

    expect((await restoreTrashItem(trashId)).ok).toBe(true);
    const tp = await db().touchpoint.findUnique({ where: { id: interaction.id } });
    expect(tp).toMatchObject({ contactId: contact.id, opportunityId: opp.id, note: "Le escribí" });
  });

  it("un touchpoint cuyo contacto y oportunidad ya no existen no se puede restaurar", async () => {
    const { interaction, contact, opp } = await seed();
    const trashId = trashIdOf(await deleteTouchpoint(interaction.id));
    await deleteContact(contact.id);
    await deleteOpportunity(opp.id);

    const res = await restoreTrashItem(trashId);
    expect(res.ok).toBe(false);
  });

  it("tareas y versiones de CV también van a la papelera", async () => {
    const { task, opp } = await seed();
    const cv = await db().cVVersion.create({ data: { userId: USER_A, label: "CV marketing" } });
    await db().opportunity.update({ where: { id: opp.id }, data: { cvVersionId: cv.id } });

    const taskTrash = trashIdOf(await deleteProjectTask(task.id, opp.id));
    const cvTrash = trashIdOf(await deleteCVVersion(cv.id));
    expect((await db().opportunity.findUnique({ where: { id: opp.id } }))?.cvVersionId).toBeNull();

    expect((await restoreTrashItem(taskTrash)).ok).toBe(true);
    expect((await restoreTrashItem(cvTrash)).ok).toBe(true);
    expect(await db().projectTask.count()).toBe(1);
    expect((await db().opportunity.findUnique({ where: { id: opp.id } }))?.cvVersionId).toBe(cv.id);
  });

  it("lo vencido se purga y ya no se puede restaurar", async () => {
    const { company } = await seed();
    const trashId = trashIdOf(await deleteCompany(company.id));
    await db().trashItem.update({
      where: { id: trashId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect((await restoreTrashItem(trashId)).ok).toBe(false);
    expect(await listTrash(USER_A)).toEqual([]);
    expect(await db().trashItem.count()).toBe(0);
  });

  it("eliminar para siempre y vaciar", async () => {
    const { company, contact } = await seed();
    const a = trashIdOf(await deleteCompany(company.id));
    trashIdOf(await deleteContact(contact.id));

    expect((await deleteTrashItemForever(a)).ok).toBe(true);
    expect(await db().trashItem.count()).toBe(1);
    expect(await emptyTrashAction()).toEqual({ ok: true, count: 1 });
    expect(await db().trashItem.count()).toBe(0);
  });

  it("es por usuario: otro no ve, restaura ni borra mi papelera", async () => {
    setUser(USER_A);
    const { company } = await seed(USER_A);
    const trashId = trashIdOf(await deleteCompany(company.id));

    setUser(USER_B);
    expect(await listTrash(USER_B)).toEqual([]);
    expect((await restoreTrashItem(trashId)).ok).toBe(false);
    expect((await deleteTrashItemForever(trashId)).ok).toBe(false);
    expect(await emptyTrashAction()).toEqual({ ok: true, count: 0 });
    // Tampoco puede mandar a la papelera algo mío.
    const mine = await db().company.create({ data: { userId: USER_A, name: "Mía" } });
    expect((await deleteCompany(mine.id)).ok).toBe(false);
    expect(await db().company.count({ where: { id: mine.id } })).toBe(1);

    setUser(USER_A);
    expect(await db().trashItem.count({ where: { userId: USER_A } })).toBe(1);
    expect((await restoreTrashItem(trashId)).ok).toBe(true);
  });
});
