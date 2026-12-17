import {
  APICallError,
  RetryError,
  generateText,
  isStepCount,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { z } from "zod";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { getSettingsMap } from "@/lib/settings";
import { currentUserId } from "@/lib/auth";
import { consumeAiQuota } from "@/lib/ai-usage";
import { track } from "@/lib/analytics";

/**
 * Superficie de IA que originó la llamada. Se emite como propiedad del evento
 * `ai_call` para poder medir uso superficie por superficie (hoy `AiUsage` solo
 * guarda un contador agregado por usuario/día, sin discriminar por superficie).
 * Instrumentación previa a la consolidación 6→3 del asistente.
 */
export type AiSurface =
  | "chat"
  | "agents"
  | "cv"
  | "fit"
  | "interview"
  | "catchup"
  | "daily_review"
  | "test_connection";

// Groq dio de baja llama-3.3-70b-versatile el 16/08/2026 (404 model_not_found);
// su reemplazo recomendado es gpt-oss-120b. Ver console.groq.com/docs/deprecations.
export const DEFAULT_MODELS: Record<string, string> = {
  groq: "openai/gpt-oss-120b",
  ollama: "llama3.2",
  anthropic: "claude-sonnet-4-6",
  openai: "gpt-4o-mini",
  google: "gemini-2.5-flash",
};

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";

export type AiConfig = {
  provider: string;
  apiKey: string;
  model: string;
  baseUrl: string;
  /** true si la config resolvió a la key compartida del dueño (no la del usuario). */
  usingServerKey: boolean;
};

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

// Default del lado del servidor: la app viene con IA lista para todos usando la
// key del dueño (env). Cada usuario puede overridearla en Configuración con su
// propio proveedor/key; si no toca nada, usa este default compartido.
const SERVER_DEFAULT_PROVIDER = process.env.AI_DEFAULT_PROVIDER || "groq";
const SERVER_DEFAULT_API_KEY = process.env.GROQ_API_KEY || process.env.AI_DEFAULT_API_KEY || "";
const SERVER_DEFAULT_MODEL = process.env.AI_DEFAULT_MODEL || "";

/** ¿Hay IA lista para usar sin que el usuario configure nada? */
export function hasServerDefaultAi(): boolean {
  return Boolean(SERVER_DEFAULT_API_KEY);
}

export async function getAiConfig(): Promise<AiConfig> {
  const map = await getSettingsMap([
    "aiProvider",
    "aiApiKey",
    "aiModel",
    "aiBaseUrl",
  ]);
  // Provider: el del usuario si lo eligió, si no el default del servidor.
  const provider = map.get("aiProvider") || SERVER_DEFAULT_PROVIDER;

  // Key: la del usuario si la cargó. Si no cargó ninguna y el provider quedó en
  // el default del servidor, usamos la key del dueño (Groq) para que la IA
  // funcione out-of-the-box para todos.
  let apiKey = map.get("aiApiKey") ?? "";
  let usingServerKey = false;
  if (!apiKey && provider === SERVER_DEFAULT_PROVIDER && SERVER_DEFAULT_API_KEY) {
    apiKey = SERVER_DEFAULT_API_KEY;
    usingServerKey = true;
  }

  return {
    provider,
    apiKey,
    usingServerKey,
    model:
      map.get("aiModel") ||
      (provider === SERVER_DEFAULT_PROVIDER ? SERVER_DEFAULT_MODEL : "") ||
      DEFAULT_MODELS[provider] ||
      "",
    baseUrl: map.get("aiBaseUrl") || DEFAULT_OLLAMA_URL,
  };
}

/** Resultado de una herramienta ejecutada durante el loop. */
export type ToolOutput = { toolName: string; output: unknown };

export type AiResult =
  | {
      ok: true;
      text: string;
      /** Solo con herramientas: lo que devolvió cada una (cambios hechos, propuestas). */
      toolOutputs?: ToolOutput[];
    }
  | { ok: false; error: string };

export async function generateAiText({
  system,
  prompt,
  surface,
}: {
  system: string;
  prompt: string;
  surface: AiSurface;
}): Promise<AiResult> {
  return generateAiChat({
    system,
    surface,
    messages: [{ role: "user", content: prompt }],
  });
}

/** Ollama corre modelos locales chicos que no manejan bien herramientas. */
export function supportsTools(provider: string) {
  return provider !== "ollama";
}

/**
 * Tope estimado de tokens por pedido. Groq gratis limita 8000 tokens/minuto y
 * rechaza (413) un pedido que solo ya los supere; dejamos margen porque la
 * estimación es aproximada. Otros proveedores tienen ventanas mucho mayores.
 */
const TOKEN_BUDGETS: Record<string, number> = { groq: 6800 };
/**
 * Lo que ocupan las definiciones de las herramientas en cada pedido: nombre,
 * descripción y JSON Schema de los parámetros (como los manda el SDK).
 */
export function estimateToolsTokens(tools: ToolSet) {
  let chars = 0;
  for (const [name, t] of Object.entries(tools)) {
    let schema = "";
    try {
      schema = JSON.stringify(z.toJSONSchema(t.inputSchema as z.ZodType));
    } catch {
      schema = "x".repeat(800); // schema que no es Zod: estimación holgada
    }
    chars += name.length + (typeof t.description === "string" ? t.description.length : 0) + schema.length + 60;
  }
  return approxTokens("x".repeat(chars));
}
/** Lugar reservado para los resultados de las herramientas del loop. */
const TOOL_RESULTS_RESERVE_TOKENS = 1800;
/** Un mensaje viejo largo (ej. una lista enorme) se recorta a esto. */
const MAX_OLD_MESSAGE_CHARS = 1500;

/**
 * Estimación conservadora de tokens: ≈3.5 caracteres por token en texto en
 * español; el JSON con ids (cuid) tokeniza peor, ≈3.
 */
export function approxTokens(text: string, kind: "text" | "json" = "text") {
  return Math.ceil(text.length / (kind === "json" ? 3 : 3.5));
}

const USED_RESULT = "[resultado de un paso anterior, ya usado]";

/**
 * Dentro del loop, solo el ÚLTIMO resultado de herramienta va completo: los de
 * pasos anteriores ya se usaron (ej. la búsqueda cuyos ids ya se propusieron
 * borrar) y reenviarlos en cada paso es lo que hacía pasar el tope de Groq.
 */
export function compactOldToolResults(messages: ModelMessage[]): ModelMessage[] {
  const lastTool = messages.findLastIndex((m) => m.role === "tool");
  let changed = false;
  const out = messages.map((m, i) => {
    if (m.role !== "tool" || i === lastTool) return m;
    const content = m.content.map((part) => {
      if (part.type !== "tool-result" || (part.output.type === "text" && part.output.value === USED_RESULT))
        return part;
      changed = true;
      return { ...part, output: { type: "text" as const, value: USED_RESULT } };
    });
    return { ...m, content };
  });
  return changed ? out : messages;
}

/**
 * Deja el historial más reciente que entre en el presupuesto. El último
 * mensaje (la pregunta actual) siempre va; los anteriores largos se recortan.
 */
export function fitHistory(messages: ChatMessage[], budgetTokens: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const isLast = i === messages.length - 1;
    const content =
      !isLast && m.content.length > MAX_OLD_MESSAGE_CHARS
        ? `${m.content.slice(0, MAX_OLD_MESSAGE_CHARS)}… [recortado]`
        : m.content;
    const cost = approxTokens(content);
    if (!isLast && used + cost > budgetTokens) break;
    out.unshift({ ...m, content });
    used += cost;
  }
  // Los proveedores esperan que la charla arranque con el usuario.
  while (out.length > 1 && out[0].role !== "user") out.shift();
  return out;
}

/**
 * Saca mensajes del principio (solo dentro de los primeros `droppable`, que
 * son la charla previa) hasta que el total entre en el presupuesto.
 */
function dropOldHistory(
  messages: ModelMessage[],
  droppable: number,
  budgetTokens: number
): ModelMessage[] {
  let start = 0;
  const size = (from: number) => approxTokens(JSON.stringify(messages.slice(from)), "json");
  while (start < droppable && size(start) > budgetTokens) start++;
  return start === 0 ? messages : messages.slice(start);
}

/** ¿El resultado de una herramienta es un cambio hecho o una propuesta? */
function isWriteOutput(output: unknown) {
  return (
    typeof output === "object" &&
    output !== null &&
    ("cambio" in output || "propuesta" in output)
  );
}

/** Reintentos ante límites por minuto o errores transitorios del proveedor. */
const MAX_RETRIES = 2;

/** Tope de pasos (llamadas al modelo) por pedido cuando hay herramientas. */
export const MAX_TOOL_STEPS = 8;

class QuotaExceeded extends Error {}

export async function generateAiChat({
  system,
  messages,
  surface,
  tools,
}: {
  /** Puede depender de si el proveedor tiene herramientas disponibles. */
  system: string | ((toolsEnabled: boolean) => string);
  messages: ChatMessage[];
  surface: AiSurface;
  /** Herramientas que la IA puede invocar (se ignoran si el proveedor no las soporta). */
  tools?: ToolSet;
}): Promise<AiResult> {
  const config = await getAiConfig();
  const userId = await currentUserId();

  // Instrumentación (analytics): una llamada real al proveedor, etiquetada por
  // superficie. Fire-and-forget a propósito: NO la esperamos para no sumar el
  // round-trip a PostHog a la latencia de cada respuesta de IA; el flush corre
  // holgado durante la llamada al proveedor (que tarda segundos). track() es
  // no-op sin POSTHOG_API_KEY y traga sus propios errores, así que nunca puede
  // tumbar el flujo ni dejar una promesa rechazada suelta.
  void track(userId, "ai_call", {
    surface,
    provider: config.provider,
    usingServerKey: config.usingServerKey,
  });

  // Rate limit (Tarea 3): solo cuando se usa la key compartida del dueño. Con la
  // key propia del usuario no hay tope. Se cuenta cada llamada al LLM (el equipo
  // de agentes hace varias por corrida, lo cual es uso real de la cuota).
  if (config.usingServerKey) {
    const quota = await consumeAiQuota(userId);
    if (!quota.ok) {
      return { ok: false, error: quota.error };
    }
  }

  const model = languageModelFor(config);
  if ("error" in model) return { ok: false, error: model.error };

  const activeTools = tools && supportsTools(config.provider) ? tools : undefined;
  const instructions = typeof system === "function" ? system(Boolean(activeTools)) : system;

  // Presupuesto por pedido (hoy solo Groq): instrucciones + herramientas +
  // historial + resultados tienen que entrar en un pedido, o el proveedor lo
  // rechaza con 413 sin importar cuánto se espere.
  const budget = TOKEN_BUDGETS[config.provider];
  const fixedTokens = approxTokens(instructions) + (activeTools ? estimateToolsTokens(activeTools) : 0);
  const history = budget
    ? fitHistory(messages, budget - fixedTokens - (activeTools ? TOOL_RESULTS_RESERVE_TOKENS : 0))
    : messages;

  try {
    const result = await generateText({
      model: model.model,
      instructions,
      messages: history,
      ...(activeTools
        ? {
            tools: activeTools,
            stopWhen: isStepCount(MAX_TOOL_STEPS),
            // Cada paso extra es otra llamada al proveedor: cuenta en la cuota
            // compartida igual que la primera (que ya se descontó arriba).
            prepareStep: async ({
              stepNumber,
              messages: stepMessages,
              initialMessages,
            }: {
              stepNumber: number;
              messages: ModelMessage[];
              initialMessages: ModelMessage[];
            }) => {
              if (stepNumber > 0 && config.usingServerKey) {
                const quota = await consumeAiQuota(userId);
                if (!quota.ok) throw new QuotaExceeded(quota.error);
              }
              // Si los resultados de herramientas acumulados pasan el
              // presupuesto, soltamos la charla más vieja (nunca los pares
              // llamada/resultado del loop, que el proveedor exige completos).
              if (budget && stepNumber > 0) {
                const compacted = compactOldToolResults(stepMessages);
                const trimmed = dropOldHistory(
                  compacted,
                  initialMessages.length - 1,
                  budget - fixedTokens
                );
                if (trimmed !== stepMessages) return { messages: trimmed };
              }
              return undefined;
            },
          }
        : {}),
      // El SDK solo reintenta 408/409/429/5xx (nunca una key inválida o un
      // modelo dado de baja) y respeta el retry-after del proveedor (hasta
      // 60 s). Clave con el plan gratis de Groq: 8000 tokens/minuto, que un
      // loop con herramientas puede pasar; esperar unos segundos lo resuelve.
      // Los reintentos no cuentan en la cuota diaria (es la misma llamada).
      maxRetries: MAX_RETRIES,
      // Anthropic exige un tope explícito; mantenemos el de antes.
      ...(config.provider === "anthropic" ? { maxOutputTokens: 4096 } : {}),
    });
    const text = result.text.trim();
    const toolOutputs: ToolOutput[] | undefined = activeTools
      ? result.steps.flatMap((st) =>
          st.toolResults.map((r) => ({ toolName: r.toolName, output: r.output }))
        )
      : undefined;
    // Si una herramienta ya escribió algo, no lo escondemos detrás de un error
    // aunque el modelo no haya llegado a redactar la respuesta final: el
    // caller decide cómo mostrarlo.
    if (!text && toolOutputs?.some((o) => isWriteOutput(o.output))) {
      return { ok: true, text, toolOutputs };
    }
    if (!text && activeTools && result.stoppedBy === "stop-condition") {
      return {
        ok: false,
        error: "Necesité demasiados pasos para responder. Probá con una pregunta más concreta.",
      };
    }
    if (!text) {
      return { ok: false, error: `${providerLabel(config.provider)} devolvió una respuesta vacía.` };
    }
    return toolOutputs ? { ok: true, text, toolOutputs } : { ok: true, text };
  } catch (err) {
    if (err instanceof QuotaExceeded) return { ok: false, error: err.message };
    return { ok: false, error: describeAiError(err, config) };
  }
}

const PROVIDER_LABELS: Record<string, string> = {
  groq: "Groq",
  ollama: "Ollama",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

function providerLabel(provider: string) {
  return PROVIDER_LABELS[provider] ?? provider;
}

/**
 * Modelo del AI SDK para la config del usuario. Ollama no tiene proveedor
 * oficial: usamos su API compatible con OpenAI (`/v1`). OpenAI va por
 * Chat Completions (`.chat`), igual que antes de migrar al SDK.
 */
export function languageModelFor(
  config: AiConfig
): { model: LanguageModel } | { error: string } {
  const { provider, apiKey, model } = config;
  if (!PROVIDER_LABELS[provider]) {
    return { error: `Proveedor de IA desconocido: ${provider}.` };
  }
  if (provider !== "ollama" && !apiKey) return { error: missingKeyError(providerLabel(provider)) };
  switch (provider) {
    case "groq":
      // AI_GROQ_BASE_URL solo existe en los E2E (Groq simulado, tests/e2e/ai-mock.mjs).
      return { model: createGroq({ apiKey, baseURL: process.env.AI_GROQ_BASE_URL || undefined })(model) };
    case "openai":
      return { model: createOpenAI({ apiKey }).chat(model) };
    case "anthropic":
      return { model: createAnthropic({ apiKey })(model) };
    case "google":
      return { model: createGoogle({ apiKey })(model) };
    default:
      return {
        model: createOpenAICompatible({
          name: "ollama",
          baseURL: `${config.baseUrl.replace(/\/$/, "")}/v1`,
        })(model),
      };
  }
}

/** Traduce un error del proveedor a un mensaje en español que diga qué hacer. */
export function describeAiError(err: unknown, config: AiConfig): string {
  const name = providerLabel(config.provider);
  // Agotados los reintentos, el SDK envuelve el último error.
  const cause = RetryError.isInstance(err) ? err.lastError : err;
  const apiError = APICallError.isInstance(cause) ? cause : null;
  const status = apiError?.statusCode;
  const body = apiError?.responseBody ?? "";

  if (config.provider === "ollama") {
    if (status === 404) {
      return `Ollama no encontró el modelo "${config.model}". Descargalo con \`ollama pull ${config.model}\` o cambiá el modelo en Configuración.`;
    }
    // Sin status = no hubo respuesta HTTP: Ollama no está corriendo.
    if ((apiError && status == null) || cause instanceof TypeError) {
      return `No pude conectar con Ollama en ${config.baseUrl}. ¿Está corriendo? Abrí la app de Ollama o ejecutá \`ollama serve\` en una terminal.`;
    }
  }
  // Modelo dado de baja o mal escrito: decir qué hacer, no el JSON crudo.
  if (status === 404 && body.includes("model_not_found")) {
    const suggestion = DEFAULT_MODELS[config.provider];
    return (
      `${name} ya no ofrece el modelo "${config.model}". ` +
      `Cambialo en Configuración → IA` +
      (suggestion && suggestion !== config.model ? ` (recomendado: ${suggestion}).` : ".")
    );
  }
  if (status === 413) {
    return (
      `La consulta quedó demasiado grande para el límite de ${name}. ` +
      `Probá con una pregunta más concreta o empezá una conversación nueva (botón ✎ arriba del chat).`
    );
  }
  // 2xx que no se pudo leer (formato inesperado del proveedor).
  if (status === 429) {
    return (
      `${name} está al límite de uso por minuto de tu plan y no alcanzó con esperar. ` +
      `Probá de nuevo en un minuto con una pregunta más concreta` +
      (config.provider === "groq"
        ? " (el plan gratis de Groq permite 8000 tokens por minuto; el plan Developer, por uso, lo sube mucho)."
        : ".")
    );
  }
  if (status != null && status < 300) {
    return `${name} devolvió una respuesta inesperada. Probá de nuevo o cambiá el modelo en Configuración → IA.`;
  }
  if (status != null) return `${name} respondió ${status}: ${body}`;
  const message = cause instanceof Error ? cause.message : String(cause);
  return `Error al llamar a la IA: ${message}`;
}

function missingKeyError(provider: string): string {
  return `Falta la API key de ${provider}. Cargala en Configuración (la de Groq es gratis en console.groq.com).`;
}
