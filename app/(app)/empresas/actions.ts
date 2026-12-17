"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { moveToTrash } from "@/lib/trash";
import { currentUserId } from "@/lib/auth";
import { normalizeUrl } from "@/lib/utils";
import { isTrack, DEFAULT_TRACK } from "@/lib/tracks";
import { completeMission } from "@/lib/onboarding";
import { CompanySchema, firstZodError } from "@/lib/validation";

export type CompanyInput = {
  name: string;
  track?: string;
  website?: string;
  location?: string;
  industry?: string;
  source?: string;
  notes?: string;
};

function clean(input: CompanyInput) {
  return {
    name: input.name.trim(),
    website: normalizeUrl(input.website),
    location: input.location?.trim() || null,
    industry: input.industry?.trim() || null,
    source: input.source?.trim() || null,
    notes: input.notes?.trim() || null,
  };
}

export async function createCompany(input: CompanyInput) {
  const parsed = CompanySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const track = isTrack(input.track) ? input.track : DEFAULT_TRACK;
  const userId = await currentUserId();
  const company = await prisma.company.create({
    data: { ...clean(input), track, userId },
  });
  // Misión "Primer Avistamiento": cargar la 1ª empresa. Idempotente.
  await completeMission(userId, "firstSighting");
  revalidatePath("/empresas");
  return { ok: true as const, id: company.id };
}

export async function updateCompany(id: string, input: CompanyInput) {
  const parsed = CompanySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }
  const userId = await currentUserId();
  const { count } = await prisma.company.updateMany({
    where: { id, userId },
    data: clean(input),
  });
  if (count === 0) {
    return { ok: false as const, error: "No encontré la empresa." };
  }
  revalidatePath("/empresas");
  revalidatePath(`/empresas/${id}`);
  return { ok: true as const, id };
}

// --- Edición in-context (un campo a la vez) ---------------------------------

const COMPANY_FIELDS = [
  "name",
  "website",
  "location",
  "industry",
  "source",
  "notes",
] as const;

export type CompanyField = (typeof COMPANY_FIELDS)[number];

function cleanCompanyField(
  field: CompanyField,
  value: string
): Record<string, unknown> {
  switch (field) {
    case "name":
      return { name: value.trim() };
    case "website":
      return { website: normalizeUrl(value) };
    case "location":
      return { location: value.trim() || null };
    case "industry":
      return { industry: value.trim() || null };
    case "source":
      return { source: value.trim() || null };
    case "notes":
      return { notes: value.trim() || null };
  }
}

export async function patchCompanyField(
  id: string,
  field: CompanyField,
  value: string
) {
  if (!COMPANY_FIELDS.includes(field)) {
    return { ok: false as const, error: "Campo no editable." };
  }
  const mask = { [field]: true } as { [K in CompanyField]?: true };
  const parsed = CompanySchema.pick(mask).safeParse({ [field]: value });
  if (!parsed.success) {
    return { ok: false as const, error: firstZodError(parsed.error) };
  }

  const userId = await currentUserId();
  const { count } = await prisma.company.updateMany({
    where: { id, userId },
    data: cleanCompanyField(field, value),
  });
  if (count === 0) {
    return { ok: false as const, error: "No encontré la empresa." };
  }
  revalidatePath("/empresas");
  revalidatePath(`/empresas/${id}`);
  return { ok: true as const };
}

export async function deleteCompany(id: string) {
  const userId = await currentUserId();
  const res = await moveToTrash(userId, "company", id);
  revalidatePath("/empresas");
  revalidatePath("/papelera");
  return res;
}
