import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { DEFAULT_TIME_ZONE, isValidTimeZone } from "@/lib/dates";

// Zona horaria del usuario (auditoría P0 #1). Fuente de verdad: Setting
// `timeZone` (IANA, ej. "America/Cancun"). Se detecta del navegador la primera
// vez (components/time-zone-provider.tsx) y se puede cambiar en Configuración.
// Mientras no exista, usamos la cookie que deja el navegador y, si tampoco hay,
// la zona por defecto. Recibe el userId explícito para poder usarse también sin
// sesión (feed .ics, API con token).

export const TIME_ZONE_SETTING = "timeZone";
export const TIME_ZONE_COOKIE = "konexo-tz";

export async function getUserTimeZone(userId: string): Promise<string> {
  const row = await prisma.setting.findUnique({
    where: { userId_key: { userId, key: TIME_ZONE_SETTING } },
    select: { value: true },
  });
  if (isValidTimeZone(row?.value)) return row.value;
  try {
    const fromCookie = (await cookies()).get(TIME_ZONE_COOKIE)?.value;
    if (isValidTimeZone(fromCookie)) return fromCookie;
  } catch {
    // fuera de un request (feed, scripts): no hay cookies
  }
  return DEFAULT_TIME_ZONE;
}

/** ¿El usuario ya tiene una zona guardada? (para no pisarla con la detectada). */
export async function hasSavedTimeZone(userId: string): Promise<boolean> {
  const row = await prisma.setting.findUnique({
    where: { userId_key: { userId, key: TIME_ZONE_SETTING } },
    select: { value: true },
  });
  return isValidTimeZone(row?.value);
}
