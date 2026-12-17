import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));

import { db, setUser, USER_A, USER_B } from "./ctx";
import { setSettings } from "@/lib/settings";
import {
  confirmAssistantDeletion,
  sendChatMessage,
  undoAssistantDeletion,
} from "@/app/(app)/asistente/actions";
import { MAX_WRITES_PER_MESSAGE } from "@/lib/assistant-write-tools";

// Fase 4 del asistente: crear/editar directo (con las mismas Server Actions
// que la app) y borrar SOLO vía tarjeta que el usuario confirma.

type Call = { body: Record<string, unknown> };

function completion(message: Record<string, unknown>, finish: string) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 1765900000,
      model: "openai/gpt-oss-120b",
      choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

/** El modelo pide estas herramientas en un paso y después responde `text`. */
function modelCalls(calls: { name: string; args: Record<string, unknown> }[], text: string) {
  return [
    completion(
      {
        content: null,
        tool_calls: calls.map((c, i) => ({
          id: `call_${i}`,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      },
      "tool_calls"
    ),
    completion({ content: text }, "stop"),
  ];
}

function scriptedGroq(replies: Response[]) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)) });
      return replies.shift() ?? completion({ content: "fin" }, "stop");
    })
  );
  return calls;
}

/** El resultado de la herramienta tal como volvió al modelo en el 2º pedido. */
function toolResults(call: Call) {
  return (call.body.messages as { role: string; content: string }[])
    .filter((m) => m.role === "tool")
    .map((m) => JSON.parse(m.content));
}

const ask = (content: string) => sendChatMessage([{ role: "user", content }]);

beforeEach(async () => {
  // Key propia: sin cuota compartida en el medio.
  await setSettings([
    { key: "aiProvider", value: "groq" },
    { key: "aiApiKey", value: "gsk_propia" },
    { key: "timeZone", value: "America/Cancun" },
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  jar.clear();
});

describe("crear y editar", () => {
  it("crea una empresa en el modo activo y lo informa con link", async () => {
    scriptedGroq(
      modelCalls(
        [{ name: "guardar_empresa", args: { nombre: "Humanitas", industria: "Marketing" } }],
        "Listo, creé Humanitas."
      )
    );
    const r = await ask("Creá la empresa Humanitas, de marketing");
    const company = await db().company.findFirstOrThrow({ where: { userId: USER_A } });
    expect(company).toMatchObject({ name: "Humanitas", industry: "Marketing", track: "jobs" });
    expect(r).toEqual({
      ok: true,
      text: "Listo, creé Humanitas.",
      changes: [
        {
          accion: "creó",
          entidad: "empresa",
          id: company.id,
          nombre: "Humanitas",
          href: `/empresas/${company.id}`,
        },
      ],
    });
  });

  it("mueve de etapa por nombre y agenda el follow-up en la hora local del usuario", async () => {
    const opp = await db().opportunity.create({
      data: { userId: USER_A, title: "Backend en Acme", stage: "APPLIED" },
    });
    scriptedGroq(
      modelCalls(
        [
          {
            name: "guardar_oportunidad",
            args: { id: opp.id, etapa: "Entrevista", followUp: "2026-12-20T09:00" },
          },
        ],
        "Movida a Entrevista."
      )
    );
    const r = await ask("Pasá Backend en Acme a entrevista y recordame el 20 a las 9");
    const after = await db().opportunity.findUniqueOrThrow({ where: { id: opp.id } });
    expect(after.stage).toBe("INTERVIEW");
    // 09:00 en Cancún (UTC-5) = 14:00 UTC.
    expect(after.nextFollowUpAt?.toISOString()).toBe("2026-12-20T14:00:00.000Z");
    expect(r.ok && r.changes?.[0]).toMatchObject({ accion: "editó", nombre: "Backend en Acme" });
  });

  it("una etapa inexistente vuelve como error al modelo y no cambia nada", async () => {
    const opp = await db().opportunity.create({
      data: { userId: USER_A, title: "X", stage: "APPLIED" },
    });
    const calls = scriptedGroq(
      modelCalls([{ name: "guardar_oportunidad", args: { id: opp.id, etapa: "Contratado" } }], "No existe esa etapa.")
    );
    const r = await ask("Pasala a contratado");
    expect(toolResults(calls[1])[0]).toEqual({
      ok: false,
      error: 'La etapa "Contratado" no existe en este modo.',
    });
    expect((await db().opportunity.findUniqueOrThrow({ where: { id: opp.id } })).stage).toBe("APPLIED");
    expect(r.ok && r.changes).toBeFalsy();
  });

  it("usa el dedupe de avisos de la app", async () => {
    const url = "https://mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80";
    await db().opportunity.create({
      data: { userId: USER_A, title: "Ya cargada", source: "indeed", externalId: "3f2a1b4c5d6e7f80" },
    });
    const calls = scriptedGroq(
      modelCalls([{ name: "guardar_oportunidad", args: { titulo: "Otra vez", link: url } }], "Ya estaba.")
    );
    await ask("Cargá este aviso " + url);
    expect(toolResults(calls[1])[0]).toMatchObject({
      ok: false,
      error: 'Ya cargaste este aviso: "Ya cargada".',
    });
    expect(await db().opportunity.count()).toBe(1);
  });

  it("no puede tocar ni enlazar datos de otro usuario", async () => {
    const theirs = await db().company.create({ data: { userId: USER_B, name: "Ajena" } });
    const calls = scriptedGroq(
      modelCalls(
        [
          { name: "guardar_empresa", args: { id: theirs.id, nombre: "Hackeada" } },
          { name: "guardar_contacto", args: { nombre: "Ana", empresaId: theirs.id } },
        ],
        "No pude."
      )
    );
    await ask("…");
    expect(toolResults(calls[1])).toEqual([
      { ok: false, error: "No encontré esa empresa." },
      { ok: false, error: "No encontré esa empresa." },
    ]);
    expect((await db().company.findUniqueOrThrow({ where: { id: theirs.id } })).name).toBe("Ajena");
    expect(await db().contact.count()).toBe(0);
  });

  it(`corta en ${MAX_WRITES_PER_MESSAGE} cambios por mensaje`, async () => {
    const calls = scriptedGroq(
      modelCalls(
        Array.from({ length: MAX_WRITES_PER_MESSAGE + 2 }, (_, i) => ({
          name: "guardar_empresa",
          args: { nombre: `Empresa ${i}` },
        })),
        "Hice las primeras."
      )
    );
    const r = await ask("Creá 12 empresas");
    expect(await db().company.count()).toBe(MAX_WRITES_PER_MESSAGE);
    expect(r.ok && r.changes).toHaveLength(MAX_WRITES_PER_MESSAGE);
    expect(toolResults(calls[1]).at(-1)).toMatchObject({ ok: false });
  });

  it("registra actividad en una oportunidad", async () => {
    const opp = await db().opportunity.create({ data: { userId: USER_A, title: "Proyecto X" } });
    scriptedGroq(
      modelCalls(
        [{ name: "registrar_actividad", args: { tipo: "CALL", nota: "Hablé con RRHH", oportunidadId: opp.id } }],
        "Anotado."
      )
    );
    await ask("Anotá que llamé a RRHH por Proyecto X");
    const tp = await db().touchpoint.findFirstOrThrow({ where: { opportunityId: opp.id } });
    expect(tp).toMatchObject({ type: "CALL", note: "Hablé con RRHH", userId: USER_A });
  });
});

describe("borrar: solo con la tarjeta confirmada", () => {
  async function seedCompanies() {
    const a = await db().company.create({ data: { userId: USER_A, name: "BUNKER Coworking" } });
    const b = await db().company.create({ data: { userId: USER_A, name: "BDB Agencia" } });
    const theirs = await db().company.create({ data: { userId: USER_B, name: "Ajena" } });
    return { a, b, theirs };
  }

  it("la IA propone, no borra; la tarjeta trae solo lo del usuario", async () => {
    const { a, b, theirs } = await seedCompanies();
    scriptedGroq(
      modelCalls(
        [{ name: "proponer_eliminacion", args: { entidad: "empresa", ids: [a.id, b.id, theirs.id] } }],
        "Confirmá la tarjeta."
      )
    );
    const r = await ask("Borrá BUNKER y BDB");
    // Nada se borró todavía.
    expect(await db().company.count()).toBe(3);
    expect(await db().trashItem.count()).toBe(0);
    expect(r).toEqual({
      ok: true,
      text: "Confirmá la tarjeta.",
      proposals: [
        {
          entidad: "empresa",
          items: [
            { id: b.id, nombre: "BDB Agencia" },
            { id: a.id, nombre: "BUNKER Coworking" },
          ],
        },
      ],
    });
  });

  it("confirmar manda todo a la Papelera y deshacer lo restaura", async () => {
    const { a, b } = await seedCompanies();
    const res = await confirmAssistantDeletion({ entidad: "empresa", ids: [a.id, b.id] });
    expect(res).toMatchObject({ ok: true, deleted: 2, failed: 0 });
    expect(await db().company.count({ where: { userId: USER_A } })).toBe(0);
    expect(await db().trashItem.count()).toBe(2);

    const undo = await undoAssistantDeletion(res.ok ? res.trashIds : []);
    expect(undo).toEqual({ ok: true, restored: 2, errors: [] });
    expect(await db().company.count({ where: { userId: USER_A } })).toBe(2);
  });

  it("confirmar con ids ajenos no borra nada de otro usuario", async () => {
    const { a } = await seedCompanies();
    setUser(USER_B);
    const res = await confirmAssistantDeletion({ entidad: "empresa", ids: [a.id] });
    expect(res).toMatchObject({ ok: true, deleted: 0, failed: 1 });
    expect(await db().company.count({ where: { id: a.id } })).toBe(1);
  });

  it("rechaza pedidos de borrado malformados", async () => {
    // @ts-expect-error entidad fuera de la lista
    expect(await confirmAssistantDeletion({ entidad: "usuario", ids: ["x"] })).toEqual({
      ok: false,
      error: "Pedido de borrado inválido.",
    });
    expect(await confirmAssistantDeletion({ entidad: "empresa", ids: [] })).toMatchObject({ ok: false });
  });
});

describe("presupuesto en un borrado masivo (413 de Groq)", () => {
  it('"Borralas" tras una lista larga: cada pedido entra en el tope y la propuesta no se repite al modelo', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const c = await db().company.create({
        data: { userId: USER_A, name: `Empresa sin oportunidad número ${i}`, industry: "Partner", location: "Playa del Carmen" },
      });
      ids.push(c.id);
    }
    const previousAnswer = Array.from({ length: 40 }, (_, i) => `• Empresa sin oportunidad número ${i} (1 contacto, 0 oportunidades)`).join("\n");

    const replies = [
      completion(
        { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "buscar_empresas", arguments: '{"sinOportunidades":true,"limite":40}' } }] },
        "tool_calls"
      ),
      completion(
        { content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "proponer_eliminacion", arguments: JSON.stringify({ entidad: "empresa", ids }) } }] },
        "tool_calls"
      ),
      completion({ content: "Confirmá la tarjeta." }, "stop"),
    ];
    const calls = scriptedGroq(replies);
    const r = await sendChatMessage([
      { role: "user", content: "¿Qué empresas no tienen oportunidades?" },
      { role: "assistant", content: previousAnswer },
      { role: "user", content: "Borralas" },
    ]);

    expect(r.ok && r.proposals?.[0].items).toHaveLength(40);
    expect(await db().company.count()).toBe(40); // nada borrado sin confirmar
    expect(calls).toHaveLength(3);
    // Estimación conservadora para JSON con ids (≈3 caracteres por token).
    for (const c of calls) expect(Math.ceil(JSON.stringify(c.body).length / 3)).toBeLessThan(8000);

    const last = calls[2].body.messages as { role: string; content: string }[];
    const tools = last.filter((m) => m.role === "tool").map((m) => m.content);
    // La búsqueda ya usada se resume; la propuesta llega al modelo solo como conteo.
    expect(tools[0]).toContain("resultado de un paso anterior");
    expect(JSON.parse(tools[1])).toMatchObject({ ok: true, propuestos: 40 });
    expect(tools[1]).not.toContain("Empresa sin oportunidad");
  });
});
