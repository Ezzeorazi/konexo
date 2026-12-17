import { describe, it, expect, vi, afterEach } from "vitest";
import { setSettings } from "@/lib/settings";
import { generateAiText } from "@/lib/ai";

// Groq dio de baja llama-3.3-70b-versatile (16/08/2026): el default pasa a
// openai/gpt-oss-120b y un 404 model_not_found se explica en español.

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: () => Response) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => response()
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Respuesta de Chat Completions con la forma real de Groq (el SDK la valida). */
export function groqReply(content: string) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 1765900000,
      model: "openai/gpt-oss-120b",
      choices: [
        { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

describe("modelo de Groq", () => {
  it("sin modelo elegido usa openai/gpt-oss-120b", async () => {
    await setSettings([
      { key: "aiProvider", value: "groq" },
      { key: "aiApiKey", value: "gsk_test" },
      { key: "aiModel", value: "" },
    ]);
    const fetchMock = stubFetch(() => groqReply("hola"));
    const r = await generateAiText({ system: "s", prompt: "p", surface: "chat" });
    expect(r).toEqual({ ok: true, text: "hola" });
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.model).toBe("openai/gpt-oss-120b");
  });

  it("un modelo dado de baja da un error accionable, no el JSON crudo", async () => {
    await setSettings([
      { key: "aiProvider", value: "groq" },
      { key: "aiApiKey", value: "gsk_test" },
      { key: "aiModel", value: "llama-3.3-70b-versatile" },
    ]);
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            error: {
              message: "The model `llama-3.3-70b-versatile` does not exist",
              type: "invalid_request_error",
              code: "model_not_found",
            },
          }),
          { status: 404 }
        )
    );
    const r = await generateAiText({ system: "s", prompt: "p", surface: "chat" });
    expect(r).toEqual({
      ok: false,
      error:
        'Groq ya no ofrece el modelo "llama-3.3-70b-versatile". Cambialo en Configuración → IA (recomendado: openai/gpt-oss-120b).',
    });
  });

  it("una respuesta 200 ilegible no muestra el JSON crudo", async () => {
    await setSettings([
      { key: "aiProvider", value: "groq" },
      { key: "aiApiKey", value: "gsk_test" },
    ]);
    stubFetch(() => new Response(JSON.stringify({ nada: true }), { status: 200 }));
    const r = await generateAiText({ system: "s", prompt: "p", surface: "chat" });
    expect(r).toEqual({
      ok: false,
      error:
        "Groq devolvió una respuesta inesperada. Probá de nuevo o cambiá el modelo en Configuración → IA.",
    });
  });

  it("habla con cada proveedor en su formato", async () => {
    // OpenAI por Chat Completions (no Responses), Ollama por su /v1 compatible.
    for (const [provider, url] of [
      ["openai", "https://api.openai.com/v1/chat/completions"],
      ["ollama", "http://localhost:11434/v1/chat/completions"],
    ] as const) {
      await setSettings([
        { key: "aiProvider", value: provider },
        { key: "aiApiKey", value: provider === "ollama" ? "" : "sk_test" },
        { key: "aiModel", value: "m" },
      ]);
      const fetchMock = stubFetch(() => groqReply(`hola ${provider}`));
      const r = await generateAiText({ system: "s", prompt: "p", surface: "chat" });
      expect(r).toEqual({ ok: true, text: `hola ${provider}` });
      expect(String(fetchMock.mock.calls[0][0])).toBe(url);
    }
  });

  it("sin API key no llama al proveedor", async () => {
    await setSettings([
      { key: "aiProvider", value: "anthropic" },
      { key: "aiApiKey", value: "" },
    ]);
    const fetchMock = stubFetch(() => groqReply("x"));
    const r = await generateAiText({ system: "s", prompt: "p", surface: "chat" });
    expect(r).toEqual({
      ok: false,
      error: "Falta la API key de Anthropic. Cargala en Configuración (la de Groq es gratis en console.groq.com).",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
