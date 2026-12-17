"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { generateAiChat, type ChatMessage } from "@/lib/ai";
import { clampText } from "@/lib/prompt-safety";
import { currentUserId } from "@/lib/auth";
import { readTools } from "@/lib/assistant-tools";
import {
  DELETABLE,
  MAX_DELETE_ITEMS,
  writeTools,
  type AssistantChange,
  type Deletable,
  type DeletionProposal,
} from "@/lib/assistant-write-tools";
import { moveToTrash, restoreFromTrash, type TrashEntity } from "@/lib/trash";
import { gatherPipeline, buildChatSystemPrompt } from "./pipeline";

// Tope de caracteres por mensaje del chat (Tarea 4): evita que un paste enorme
// (ej. un mail largo) infle el contexto o se use para diluir las instrucciones.
const MAX_CHARS_PER_MESSAGE = 8000;

export type ChatReply =
  | {
      ok: true;
      text: string;
      /** Cambios que la IA ya hizo (crear/editar), para mostrarlos con link. */
      changes?: AssistantChange[];
      /** Borrados propuestos: se ejecutan solo si el usuario confirma la tarjeta. */
      proposals?: DeletionProposal[];
    }
  | { ok: false; error: string };

export async function sendChatMessage(messages: ChatMessage[]): Promise<ChatReply> {
  if (!messages.length) {
    return { ok: false as const, error: "No hay mensaje para enviar." };
  }
  const data = await gatherPipeline();
  const userId = await currentUserId();
  const scope = { userId, track: data.track, timeZone: data.timeZone };
  const res = await generateAiChat({
    system: (toolsEnabled) => buildChatSystemPrompt(data, toolsEnabled),
    // Consultar toda la base + crear/editar + PROPONER borrados, todo scopeado
    // al usuario de la sesión.
    tools: { ...readTools(scope), ...writeTools(scope) },
    surface: "chat",
    // Limitamos el historial para no exceder el contexto del modelo, y truncamos
    // cada mensaje a un largo máximo.
    messages: messages.slice(-20).map((m) => ({
      role: m.role,
      content: clampText(m.content, MAX_CHARS_PER_MESSAGE),
    })),
  });
  if (!res.ok) return res;

  const changes: AssistantChange[] = [];
  const proposals: DeletionProposal[] = [];
  for (const { output } of res.toolOutputs ?? []) {
    if (typeof output !== "object" || output === null) continue;
    if ("cambio" in output) changes.push(output.cambio as AssistantChange);
    if ("propuesta" in output) proposals.push(output.propuesta as DeletionProposal);
  }
  // Si el loop cortó sin texto final pero hubo cambios, que el usuario lo vea.
  const text =
    res.text ||
    (proposals.length
      ? "Revisá la lista y confirmá si querés borrarlos."
      : changes.length
        ? "Listo, hice estos cambios."
        : res.text);
  return {
    ok: true,
    text,
    ...(changes.length ? { changes } : {}),
    ...(proposals.length ? { proposals } : {}),
  };
}

const ENTITY: Record<Deletable, TrashEntity> = {
  empresa: "company",
  oportunidad: "opportunity",
  contacto: "contact",
};

const DeletionSchema = z.object({
  entidad: z.enum(DELETABLE),
  ids: z.array(z.string().min(1).max(64)).min(1).max(MAX_DELETE_ITEMS),
});

/**
 * El usuario confirmó la tarjeta de borrado del asistente: todo va a la
 * Papelera. Los ids vienen del cliente, pero moveToTrash solo toca filas del
 * usuario de la sesión (un id ajeno da "no encontré" y se cuenta como fallido).
 */
export async function confirmAssistantDeletion(input: { entidad: Deletable; ids: string[] }) {
  const parsed = DeletionSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Pedido de borrado inválido." };
  const userId = await currentUserId();
  const trashIds: string[] = [];
  let failed = 0;
  for (const id of new Set(parsed.data.ids)) {
    const res = await moveToTrash(userId, ENTITY[parsed.data.entidad], id);
    if (res.ok) trashIds.push(res.trashId);
    else failed++;
  }
  revalidatePath("/", "layout");
  return { ok: true as const, deleted: trashIds.length, failed, trashIds };
}

/** "Deshacer" de la tarjeta: restaura todo lo que se borró con esa confirmación. */
export async function undoAssistantDeletion(trashIds: string[]) {
  const ids = z.array(z.string().min(1).max(64)).max(MAX_DELETE_ITEMS).safeParse(trashIds);
  if (!ids.success) return { ok: false as const, error: "Pedido inválido." };
  const userId = await currentUserId();
  let restored = 0;
  const errors: string[] = [];
  for (const id of ids.data) {
    const res = await restoreFromTrash(userId, id);
    if (res.ok) restored++;
    else errors.push(res.error);
  }
  revalidatePath("/", "layout");
  return { ok: true as const, restored, errors };
}
