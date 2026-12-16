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

describe("modelo de Groq", () => {
  it("sin modelo elegido usa openai/gpt-oss-120b", async () => {
    await setSettings([
      { key: "aiProvider", value: "groq" },
      { key: "aiApiKey", value: "gsk_test" },
      { key: "aiModel", value: "" },
    ]);
    const fetchMock = stubFetch(
      () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "hola" } }] }), {
          status: 200,
        })
    );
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
});
