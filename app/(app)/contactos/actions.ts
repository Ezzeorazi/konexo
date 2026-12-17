"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { moveToTrash } from "@/lib/trash";
import { currentUserId } from "@/lib/auth";
import { track as trackEvent } from "@/lib/analytics";
import { maybeTrackActivation } from "@/lib/activation";
import { parseDateInput, parseDateTimeInput } from "@/lib/dates";
import { getUserTimeZone } from "@/lib/timezone";
import { normalizeUrl } from "@/lib/utils";
import { isTrack, DEFAULT_TRACK } from "@/lib/tracks";
import { completeMission } from "@/lib/onboarding";
import {
  ContactSchema,
  TouchpointSchema,
  TouchpointUpdateSchema,
  firstZodError,
} from "@/lib/validation";
import type {
  RelationshipStrength,
  TouchpointType,
} from "@/lib/generated/prisma/client";

export type ContactInput = {
  name: string;
  track?: string;
  role?: string;
  companyId?: string;
  email?: string;
  linkedinUrl?: string;
  phone?: string;
  relationshipStrength: RelationshipStrength;
  nextFollowUpAt?: string; // yyyy-MM-ddTHH:mm (hora de pared en la zona del usuario)
  notes?: string;
};

function clean(input: ContactInput, timeZone: string) {
  return {
    name: input.name.trim(),
    role: input.role?.trim() || null,
    companyId: input.companyId || null,
    email: input.email?.trim() || null,
    linkedinUrl: normalizeUrl(input.linkedinUrl),
    phone: input.phone?.trim() || null,
    relationshipStrength: input.relationshipStrength,
    nextFollowUpAt: parseDateTimeInput(input.nextFollowUpAt, timeZone),
    notes: input.notes?.trim() || null,
  };
}

export async function createContact(input: ContactInput) {
  const parsed = ContactSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const track = isTrack(input.track) ? input.track : DEFAULT_TRACK;
  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const contact = await prisma.contact.create({
    data: { ...clean(input, timeZone), track, userId },
  });
  // Misión "Establecer Contacto": cargar el 1er contacto. Idempotente.
  await completeMission(userId, "establishContact");
  // Si ya viene con follow-up agendado, también dispara "Fijar Radar".
  if (contact.nextFollowUpAt) await completeMission(userId, "setRadar");
  revalidatePath("/contactos");
  return { ok: true as const, id: contact.id };
}

export async function updateContact(id: string, input: ContactInput) {
  const parsed = ContactSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const { count } = await prisma.contact.updateMany({
    where: { id, userId },
    data: clean(input, timeZone),
  });
  if (count === 0) {
    return { ok: false as const, error: "No encontré el contacto." };
  }
  revalidatePath("/contactos");
  revalidatePath(`/contactos/${id}`);
  return { ok: true as const, id };
}

// --- Edición in-context (un campo a la vez) ---------------------------------

const CONTACT_FIELDS = [
  "name",
  "role",
  "companyId",
  "email",
  "linkedinUrl",
  "phone",
  "relationshipStrength",
  "nextFollowUpAt",
  "notes",
] as const;

export type ContactField = (typeof CONTACT_FIELDS)[number];

function cleanContactField(
  field: ContactField,
  value: string,
  timeZone: string
): Record<string, unknown> {
  switch (field) {
    case "name":
      return { name: value.trim() };
    case "role":
      return { role: value.trim() || null };
    case "companyId":
      return { companyId: value || null };
    case "email":
      return { email: value.trim() || null };
    case "linkedinUrl":
      return { linkedinUrl: normalizeUrl(value) };
    case "phone":
      return { phone: value.trim() || null };
    case "relationshipStrength":
      return { relationshipStrength: value as RelationshipStrength };
    case "nextFollowUpAt":
      return { nextFollowUpAt: parseDateTimeInput(value, timeZone) };
    case "notes":
      return { notes: value.trim() || null };
  }
}

export async function patchContactField(
  id: string,
  field: ContactField,
  value: string
) {
  if (!CONTACT_FIELDS.includes(field)) {
    return { ok: false as const, error: "Campo no editable." };
  }
  const mask = { [field]: true } as { [K in ContactField]?: true };
  const parsed = ContactSchema.pick(mask).safeParse({ [field]: value });
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }

  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const data = cleanContactField(field, value, timeZone);
  const { count } = await prisma.contact.updateMany({
    where: { id, userId },
    data,
  });
  if (count === 0) {
    return { ok: false as const, error: "No encontré el contacto." };
  }
  // Configurar un follow-up desde la edición in-context cuenta como "Fijar Radar".
  if (field === "nextFollowUpAt" && data.nextFollowUpAt) {
    await completeMission(userId, "setRadar");
  }
  revalidatePath("/contactos");
  revalidatePath(`/contactos/${id}`);
  return { ok: true as const };
}

export async function deleteContact(id: string) {
  const userId = await currentUserId();
  const res = await moveToTrash(userId, "contact", id);
  revalidatePath("/contactos");
  revalidatePath("/papelera");
  return res;
}

export type TouchpointInput = {
  type: TouchpointType;
  note?: string;
  occurredAt?: string; // yyyy-MM-dd
  contactId?: string;
  opportunityId?: string;
};

export async function createTouchpoint(input: TouchpointInput) {
  const parsed = TouchpointSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  if (!input.contactId && !input.opportunityId) {
    return {
      ok: false as const,
      error: "El touchpoint tiene que estar ligado a un contacto o a una oportunidad.",
    };
  }
  const userId = await currentUserId();
  // Solo se puede ligar a entidades propias.
  if (input.contactId) {
    const owned = await prisma.contact.count({
      where: { id: input.contactId, userId },
    });
    if (owned === 0)
      return { ok: false as const, error: "No encontré ese contacto." };
  }
  if (input.opportunityId) {
    const owned = await prisma.opportunity.count({
      where: { id: input.opportunityId, userId },
    });
    if (owned === 0)
      return { ok: false as const, error: "No encontré esa oportunidad." };
  }
  await prisma.touchpoint.create({
    data: {
      userId,
      type: input.type,
      note: input.note?.trim() || null,
      occurredAt: parseDateInput(input.occurredAt) ?? new Date(),
      contactId: input.contactId || null,
      opportunityId: input.opportunityId || null,
    },
  });
  await trackEvent(userId, "followup_completed", { type: input.type });
  // Misión "Lanzar Ataque": registrar el 1er touchpoint/petición. Idempotente.
  await completeMission(userId, "launchAttack");
  await maybeTrackActivation(userId);
  if (input.contactId) revalidatePath(`/contactos/${input.contactId}`);
  if (input.opportunityId)
    revalidatePath(`/oportunidades/${input.opportunityId}`);
  return { ok: true as const };
}

// Revalida las páginas donde puede aparecer el touchpoint (contacto y/o
// oportunidad ligados), para reflejar la edición/borrado in-context.
async function revalidateTouchpointPaths(tp: {
  contactId: string | null;
  opportunityId: string | null;
}) {
  if (tp.contactId) revalidatePath(`/contactos/${tp.contactId}`);
  if (tp.opportunityId) revalidatePath(`/oportunidades/${tp.opportunityId}`);
}

export async function updateTouchpoint(
  id: string,
  input: { type?: TouchpointType; note?: string; occurredAt?: string }
) {
  const parsed = TouchpointUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  const tp = await prisma.touchpoint.findFirst({
    where: { id, userId },
    select: { contactId: true, opportunityId: true },
  });
  if (!tp) return { ok: false as const, error: "No encontré el touchpoint." };

  // Solo tocamos los campos que efectivamente vinieron en el patch.
  const data: {
    type?: TouchpointType;
    note?: string | null;
    occurredAt?: Date;
  } = {};
  if (input.type !== undefined) data.type = parsed.data.type;
  if (input.note !== undefined) data.note = input.note.trim() || null;
  if (input.occurredAt !== undefined) {
    data.occurredAt = parseDateInput(input.occurredAt) ?? new Date();
  }

  await prisma.touchpoint.updateMany({ where: { id, userId }, data });
  await revalidateTouchpointPaths(tp);
  return { ok: true as const };
}

export async function deleteTouchpoint(id: string) {
  const userId = await currentUserId();
  const tp = await prisma.touchpoint.findFirst({
    where: { id, userId },
    select: { contactId: true, opportunityId: true },
  });
  if (!tp) return { ok: false as const, error: "No encontré el touchpoint." };
  const res = await moveToTrash(userId, "touchpoint", id);
  await revalidateTouchpointPaths(tp);
  revalidatePath("/papelera");
  return res;
}
