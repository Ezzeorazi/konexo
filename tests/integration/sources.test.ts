import { describe, it, expect } from "vitest";
import { db, setUser, USER_A, USER_B } from "./ctx";
import {
  createOpportunity,
  updateOpportunity,
  patchOpportunityField,
} from "@/app/(app)/oportunidades/actions";

// Auditoría P1 #6: origen + id externo para no duplicar al sincronizar.

const INDEED = "https://mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80&from=myjobs";
const base = { stage: "APPLIED", priority: "MEDIUM" as const };

async function create(extra: Record<string, string>) {
  return createOpportunity({ title: "Puesto", ...base, ...extra });
}

describe("origen y dedupe", () => {
  it("deriva origen e id del link de Indeed", async () => {
    const res = await create({ url: INDEED });
    expect(res.ok).toBe(true);
    const o = await db().opportunity.findUnique({ where: { id: (res as { id: string }).id } });
    expect(o?.source).toBe("indeed");
    expect(o?.externalId).toBe("3f2a1b4c5d6e7f80");
    expect(o?.url).toBe(INDEED);
  });

  it("el link manda sobre el origen elegido", async () => {
    const res = await create({ url: INDEED, source: "referral" });
    const o = await db().opportunity.findUnique({ where: { id: (res as { id: string }).id } });
    expect(o?.source).toBe("indeed");
  });

  it("sin link reconocible guarda el origen elegido, sin id", async () => {
    const res = await create({ url: "acme.com/careers", source: "referral" });
    const o = await db().opportunity.findUnique({ where: { id: (res as { id: string }).id } });
    expect(o?.source).toBe("referral");
    expect(o?.externalId).toBeNull();
  });

  it("rechaza el mismo aviso dos veces y nombra el existente", async () => {
    const first = await createOpportunity({ title: "Marketing en Humanitas", ...base, url: INDEED });
    const again = await create({
      // Mismo aviso con otros parámetros de tracking.
      url: "https://mx.indeed.com/viewjob?jk=3F2A1B4C5D6E7F80&from=serp",
    });
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.error).toBe('Ya cargaste este aviso: "Marketing en Humanitas".');
      expect((again as { duplicateId?: string }).duplicateId).toBe(
        (first as { id: string }).id
      );
    }
    expect(await db().opportunity.count()).toBe(1);
  });

  it("filas sin id externo no chocan entre sí", async () => {
    await create({ source: "referral" });
    await create({ source: "referral" });
    await create({});
    await create({});
    expect(await db().opportunity.count()).toBe(4);
  });

  it("updateOpportunity no deja apuntar a un aviso ya cargado", async () => {
    await create({ url: INDEED });
    const other = await create({ url: "https://www.linkedin.com/jobs/view/4012345678/" });
    const res = await updateOpportunity((other as { id: string }).id, {
      title: "Puesto",
      ...base,
      url: INDEED,
    });
    expect(res.ok).toBe(false);
  });

  it("updateOpportunity sobre sí misma no es duplicado", async () => {
    const r = await create({ url: INDEED });
    const res = await updateOpportunity((r as { id: string }).id, {
      title: "Otro título",
      ...base,
      url: INDEED,
    });
    expect(res.ok).toBe(true);
  });

  it("patch del link recalcula origen e id, y chequea duplicados", async () => {
    await create({ url: INDEED });
    const r = await create({});
    const id = (r as { id: string }).id;

    const ok = await patchOpportunityField(id, "url", "https://www.upwork.com/jobs/~021234567890abcdef");
    expect(ok.ok).toBe(true);
    let o = await db().opportunity.findUnique({ where: { id } });
    expect(o?.source).toBe("upwork");
    expect(o?.externalId).toBe("021234567890abcdef");

    const dup = await patchOpportunityField(id, "url", INDEED);
    expect(dup.ok).toBe(false);
    o = await db().opportunity.findUnique({ where: { id } });
    expect(o?.source).toBe("upwork"); // no se tocó
  });

  it("patch del origen sin link reconocible lo guarda tal cual", async () => {
    const r = await create({});
    const id = (r as { id: string }).id;
    expect((await patchOpportunityField(id, "source", "direct")).ok).toBe(true);
    expect((await db().opportunity.findUnique({ where: { id } }))?.source).toBe("direct");
  });

  it("rechaza un origen fuera de la lista", async () => {
    const res = await create({ source: "myspace" });
    expect(res.ok).toBe(false);
  });

  it("el dedupe es por usuario (multi-tenancy)", async () => {
    setUser(USER_A);
    expect((await create({ url: INDEED })).ok).toBe(true);
    setUser(USER_B);
    expect((await create({ url: INDEED })).ok).toBe(true);
  });

  it("la unique de la base frena el duplicado aunque se saltee el chequeo", async () => {
    const data = { userId: USER_A, title: "x", source: "indeed", externalId: "abc123ab" };
    await db().opportunity.create({ data });
    await expect(db().opportunity.create({ data })).rejects.toMatchObject({ code: "P2002" });
  });
});
