// Groq simulado para los E2E del asistente (puerto 5436). Habla el formato de
// Chat Completions que usa el AI SDK y se comporta como el modelo real en un
// pedido de borrado: 1) busca la empresa nombrada, 2) propone eliminarla con
// los ids que le devolvió la búsqueda, 3) responde con texto.
import http from "node:http";

const PORT = 5436;

function reply(res, message, finish) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      id: "chatcmpl-e2e",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "openai/gpt-oss-120b",
      choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })
  );
}

const toolCall = (name, args) => ({
  content: null,
  tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

http
  .createServer((req, res) => {
    if (req.method === "GET") {
      res.end("ok");
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const messages = body.messages ?? [];
      const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      // Los resultados de pasos anteriores llegan resumidos como texto (no JSON).
      const tools = messages
        .filter((m) => m.role === "tool")
        .map((m) => {
          try {
            return JSON.parse(m.content);
          } catch {
            return {};
          }
        });
      const search = tools.find((t) => t.empresas);
      // La propuesta le llega al modelo resumida (toModelOutput): { ok, propuestos }.
      const proposal = tools.find((t) => t.propuestos != null);

      const target = lastUser.match(/borr[aá]\s+(.+)$/i)?.[1]?.trim();
      if (!target) return reply(res, { content: "Hola, soy el asistente de prueba." }, "stop");
      if (proposal) {
        return reply(res, { content: "Revisá la tarjeta y confirmá si querés borrarla." }, "stop");
      }
      if (search) {
        return reply(
          res,
          toolCall("proponer_eliminacion", {
            entidad: "empresa",
            ids: search.empresas.map((e) => e.id),
          }),
          "tool_calls"
        );
      }
      return reply(res, toolCall("buscar_empresas", { texto: target }), "tool_calls");
    });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`ai-mock en ${PORT}`));
