"use server";

import { revalidatePath } from "next/cache";
import { currentUserId } from "@/lib/auth";
import { deleteTrashItem, emptyTrash, restoreFromTrash } from "@/lib/trash";

export async function restoreTrashItem(trashId: string) {
  const userId = await currentUserId();
  const res = await restoreFromTrash(userId, trashId);
  // Lo restaurado puede reaparecer en cualquier lista (tablero, empresas,
  // timeline de un contacto, CVs): revalidamos todo el layout.
  if (res.ok) revalidatePath("/", "layout");
  return res;
}

export async function deleteTrashItemForever(trashId: string) {
  const userId = await currentUserId();
  const deleted = await deleteTrashItem(userId, trashId);
  revalidatePath("/papelera");
  return deleted
    ? { ok: true as const }
    : { ok: false as const, error: "Ese elemento ya no está en la papelera." };
}

export async function emptyTrashAction() {
  const userId = await currentUserId();
  const count = await emptyTrash(userId);
  revalidatePath("/papelera");
  return { ok: true as const, count };
}
