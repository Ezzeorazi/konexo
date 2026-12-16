import { format, formatDistanceToNowStrict, startOfDay } from "date-fns";
import { es } from "date-fns/locale";
import { TZDate } from "@date-fns/tz";

// Modelo de fechas de Konexo (auditoría P0 #1):
//  - En la base TODO es un instante UTC real.
//  - Se MUESTRA siempre en la zona horaria del usuario (Setting `timeZone`, ver
//    lib/timezone.ts), tanto en el server como en el cliente. Antes cada lado
//    formateaba en la zona de su proceso (Vercel = UTC, navegador = la del
//    usuario) y la misma hora se veía distinta en el detalle y en el kanban.
//  - Lo que el usuario tipea en un <input datetime-local> es "hora de pared" en
//    SU zona: se convierte a UTC con esa zona, nunca con la del server.
//  - Las fechas SIN hora (fecha de aplicación, fecha de un touchpoint) se
//    guardan al MEDIODÍA UTC: así caen en el mismo día de calendario en
//    cualquier zona entre UTC-11 y UTC+11.

/** Zona por defecto si el usuario todavía no tiene una guardada. */
export const DEFAULT_TIME_ZONE = "America/Argentina/Buenos_Aires";

/** ¿Es un identificador IANA que el runtime reconoce? */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function inZone(date: Date, timeZone: string): TZDate {
  return new TZDate(date.getTime(), timeZone);
}

export function formatDate(date: Date, timeZone: string) {
  return format(inZone(date, timeZone), "d MMM yyyy", { locale: es });
}

/** ¿Cae a medianoche exacta en la zona del usuario? (follow-up sin hora elegida) */
export function isMidnightIn(date: Date, timeZone: string) {
  const z = inZone(date, timeZone);
  return z.getHours() === 0 && z.getMinutes() === 0 && z.getSeconds() === 0;
}

// Con hora, para follow-ups/recordatorios. Si es medianoche exacta en la zona
// del usuario (follow-up viejo, sin hora elegida) mostramos solo la fecha.
export function formatDateTime(date: Date, timeZone: string) {
  return isMidnightIn(date, timeZone)
    ? formatDate(date, timeZone)
    : format(inZone(date, timeZone), "d MMM yyyy, HH:mm", { locale: es });
}

/** "HH:mm" en la zona del usuario. */
export function formatTime(date: Date, timeZone: string) {
  return format(inZone(date, timeZone), "HH:mm");
}

/** "yyyy-MM-dd" del día de calendario en la zona del usuario (para la IA y el .ics). */
export function toIsoDay(date: Date, timeZone: string) {
  return format(inZone(date, timeZone), "yyyy-MM-dd");
}

/** Inicio del día de hoy (00:00) en la zona del usuario, como instante. */
export function startOfTodayIn(timeZone: string, now: Date = new Date()): Date {
  return new Date(startOfDay(inZone(now, timeZone)).getTime());
}

// Estricta: "hace 3 días" / "en 2 días", sin el "alrededor de". Es una
// distancia entre instantes: no depende de la zona.
export function formatRelative(date: Date) {
  return formatDistanceToNowStrict(date, { locale: es, addSuffix: true });
}

// Para follow-ups pasados: "vencido hace 3 días"
export function formatOverdue(date: Date) {
  return `vencido ${formatRelative(date)}`;
}

export function toDateInputValue(date: Date | null | undefined, timeZone: string) {
  return date ? toIsoDay(date, timeZone) : "";
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// "yyyy-MM-dd" del input date → mediodía UTC de ese día (ver nota de arriba).
export function parseDateInput(value: string | null | undefined) {
  if (!value) return null;
  const m = DAY_RE.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  // Rechaza fechas que JS "corrige" (2026-02-31 → 3 de marzo).
  return d.getUTCDate() === +m[3] && d.getUTCMonth() === +m[2] - 1 ? d : null;
}

// Date → "yyyy-MM-ddTHH:mm" para <input type="datetime-local">, en la zona del usuario.
export function toDateTimeInputValue(
  date: Date | null | undefined,
  timeZone: string
) {
  return date ? format(inZone(date, timeZone), "yyyy-MM-dd'T'HH:mm") : "";
}

// Valor de un input date/datetime-local (hora de pared en la zona del usuario)
// → instante UTC. Si viene solo la fecha asume las 09:00, hora sensata por
// defecto para un recordatorio.
export function parseDateTimeInput(
  value: string | null | undefined,
  timeZone: string
) {
  if (!value) return null;
  const normalized = value.includes("T") ? value : `${value}T09:00`;
  const m = DAY_TIME_RE.exec(normalized);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5]];
  if (h > 23 || mi > 59) return null;
  const z = new TZDate(y, mo, d, h, mi, timeZone);
  if (Number.isNaN(z.getTime()) || z.getDate() !== d || z.getMonth() !== mo) {
    return null;
  }
  return new Date(z.getTime());
}
