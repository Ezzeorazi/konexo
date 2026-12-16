import { describe, it, expect, vi, beforeEach } from "vitest";
import { db, USER_A } from "./ctx";
import {
  createOpportunity,
  patchOpportunityField,
} from "@/app/(app)/oportunidades/actions";
import { createContact } from "@/app/(app)/contactos/actions";
import { saveTimeZone } from "@/app/(app)/configuracion/actions";
import { getUserTimeZone } from "@/lib/timezone";
import { DEFAULT_TIME_ZONE, formatDateTime } from "@/lib/dates";

// Auditoría P0 #1: lo que el usuario tipea en el datetime-local es hora de
// pared en SU zona; el server (UTC en Vercel) tiene que convertirlo con esa
// zona, no con la del proceso.

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name)! } : undefined,
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));

const CANCUN = "America/Cancun";

beforeEach(() => {
  jar.clear();
});

async function setTz(tz: string) {
  await db().setting.create({ data: { userId: USER_A, key: "timeZone", value: tz } });
}

describe("follow-ups con la zona del usuario", () => {
  it("createOpportunity: 09:00 en Cancún queda 14:00Z y se ve 09:00", async () => {
    await setTz(CANCUN);
    const res = await createOpportunity({
      title: "Upwork · test",
      track: "freelance",
      stage: "FL_LEAD",
      priority: "MEDIUM",
      nextFollowUpAt: "2026-12-19T09:00",
    });
    expect(res.ok).toBe(true);
    const opp = await db().opportunity.findUnique({
      where: { id: (res as { id: string }).id },
    });
    expect(opp?.nextFollowUpAt?.toISOString()).toBe("2026-12-19T14:00:00.000Z");
    expect(formatDateTime(opp!.nextFollowUpAt!, CANCUN)).toBe("19 dic 2026, 09:00");
  });

  it("patchOpportunityField (edición in-context) usa la misma zona", async () => {
    await setTz(CANCUN);
    const res = await createOpportunity({ title: "X", stage: "SAVED", priority: "MEDIUM" });
    const id = (res as { id: string }).id;
    await patchOpportunityField(id, "nextFollowUpAt", "2026-12-20T18:45");
    const opp = await db().opportunity.findUnique({ where: { id } });
    expect(opp?.nextFollowUpAt?.toISOString()).toBe("2026-12-20T23:45:00.000Z");
  });

  it("createContact también convierte con la zona del usuario", async () => {
    await setTz(CANCUN);
    const res = await createContact({
      name: "Ana",
      relationshipStrength: "COLD",
      nextFollowUpAt: "2026-12-19T09:00",
    });
    const c = await db().contact.findUnique({ where: { id: (res as { id: string }).id } });
    expect(c?.nextFollowUpAt?.toISOString()).toBe("2026-12-19T14:00:00.000Z");
  });
});

describe("zona horaria del usuario", () => {
  it("sin Setting ni cookie usa la zona por defecto", async () => {
    expect(await getUserTimeZone(USER_A)).toBe(DEFAULT_TIME_ZONE);
  });

  it("la zona detectada se guarda si no había ninguna", async () => {
    const r = await saveTimeZone(CANCUN, { detected: true });
    expect(r).toEqual({ ok: true, saved: true });
    expect(await getUserTimeZone(USER_A)).toBe(CANCUN);
    expect(jar.get("konexo-tz")).toBe(CANCUN);
  });

  it("la detectada NO pisa una zona elegida a mano", async () => {
    await saveTimeZone("America/Argentina/Buenos_Aires");
    const r = await saveTimeZone(CANCUN, { detected: true });
    expect(r).toEqual({ ok: true, saved: false });
    expect(await getUserTimeZone(USER_A)).toBe("America/Argentina/Buenos_Aires");
  });

  it("rechaza una zona inválida", async () => {
    const r = await saveTimeZone("Marte/Olympus");
    expect(r.ok).toBe(false);
    expect(await db().setting.count()).toBe(0);
  });

  it("la zona es por usuario (multi-tenancy)", async () => {
    await setTz(CANCUN);
    expect(await getUserTimeZone("user-b")).toBe(DEFAULT_TIME_ZONE);
  });
});
