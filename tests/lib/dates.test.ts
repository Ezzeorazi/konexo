import { describe, it, expect, vi, afterEach } from "vitest";
import {
  DEFAULT_TIME_ZONE,
  isValidTimeZone,
  isMidnightIn,
  formatDate,
  formatDateTime,
  formatTime,
  formatRelative,
  formatOverdue,
  toIsoDay,
  startOfTodayIn,
  toDateInputValue,
  toDateTimeInputValue,
  parseDateInput,
  parseDateTimeInput,
} from "@/lib/dates";

const CANCUN = "America/Cancun"; // UTC-5 todo el año (sin horario de verano)
const BA = "America/Argentina/Buenos_Aires"; // UTC-3
const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ORIGINAL_TZ;
});

describe("auditoría P0 #1 — follow-up cargado desde Cancún", () => {
  it("09:00 en Cancún se guarda como 14:00Z", () => {
    const d = parseDateTimeInput("2026-12-19T09:00", CANCUN)!;
    expect(d.toISOString()).toBe("2026-12-19T14:00:00.000Z");
  });

  it("se ve 09:00 igual en el server (UTC) que en el navegador (Cancún)", () => {
    const stored = new Date("2026-12-19T14:00:00.000Z");
    // El bug: cada proceso formateaba en SU zona. Ahora la zona es explícita.
    process.env.TZ = "UTC"; // Vercel
    const onServer = formatDateTime(stored, CANCUN);
    const inputOnServer = toDateTimeInputValue(stored, CANCUN);
    process.env.TZ = CANCUN; // navegador del usuario
    const onClient = formatDateTime(stored, CANCUN);
    expect(onServer).toBe("19 dic 2026, 09:00");
    expect(onClient).toBe("19 dic 2026, 09:00");
    expect(inputOnServer).toBe("2026-12-19T09:00");
  });

  it("el parseo no depende de la zona del proceso", () => {
    process.env.TZ = "UTC";
    const a = parseDateTimeInput("2026-12-19T09:00", CANCUN)!.getTime();
    process.env.TZ = "Asia/Tokyo";
    const b = parseDateTimeInput("2026-12-19T09:00", CANCUN)!.getTime();
    expect(a).toBe(b);
  });

  it("ida y vuelta input → instante → input conserva la hora de pared", () => {
    for (const tz of [CANCUN, BA, "UTC", "Europe/Madrid"]) {
      const d = parseDateTimeInput("2026-07-15T23:30", tz)!;
      expect(toDateTimeInputValue(d, tz)).toBe("2026-07-15T23:30");
    }
  });
});

describe("isValidTimeZone", () => {
  it("acepta zonas IANA y rechaza basura", () => {
    expect(isValidTimeZone(CANCUN)).toBe(true);
    expect(isValidTimeZone(DEFAULT_TIME_ZONE)).toBe(true);
    expect(isValidTimeZone("Marte/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(undefined)).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });
});

describe("formatDate / formatDateTime / formatTime", () => {
  it("formatea en español abreviado en la zona pedida", () => {
    // 02:00Z del 15/7 todavía es 14/7 en Cancún.
    const d = new Date("2026-07-15T02:00:00Z");
    expect(formatDate(d, "UTC")).toBe("15 jul 2026");
    expect(formatDate(d, CANCUN)).toBe("14 jul 2026");
  });

  it("muestra solo la fecha si es medianoche en la zona del usuario", () => {
    const midnightCancun = new Date("2026-07-02T05:00:00Z");
    expect(isMidnightIn(midnightCancun, CANCUN)).toBe(true);
    expect(formatDateTime(midnightCancun, CANCUN)).toBe("2 jul 2026");
    // La misma marca en Buenos Aires son las 02:00: lleva hora.
    expect(formatDateTime(midnightCancun, BA)).toBe("2 jul 2026, 02:00");
  });

  it("formatTime devuelve HH:mm local", () => {
    expect(formatTime(new Date("2026-07-15T17:30:00Z"), CANCUN)).toBe("12:30");
  });
});

describe("toIsoDay / startOfTodayIn", () => {
  it("el día local puede diferir del día UTC", () => {
    const lateNightCancun = new Date("2026-07-16T02:00:00Z"); // 15/7 21:00 local
    expect(toIsoDay(lateNightCancun, CANCUN)).toBe("2026-07-15");
    expect(toIsoDay(lateNightCancun, "UTC")).toBe("2026-07-16");
  });

  it("startOfTodayIn es la medianoche local como instante", () => {
    const now = new Date("2026-07-16T02:00:00Z");
    expect(startOfTodayIn(CANCUN, now).toISOString()).toBe(
      "2026-07-15T05:00:00.000Z"
    );
  });
});

describe("formatRelative / formatOverdue", () => {
  it("una fecha futura usa el sufijo 'en'", () => {
    vi.setSystemTime(new Date("2026-07-01T12:00:00Z"));
    expect(formatRelative(new Date("2026-07-04T12:00:00Z"))).toBe("en 3 días");
  });

  it("una fecha pasada usa el sufijo 'hace'", () => {
    vi.setSystemTime(new Date("2026-07-10T12:00:00Z"));
    expect(formatRelative(new Date("2026-07-07T12:00:00Z"))).toBe("hace 3 días");
  });

  it("formatOverdue antepone 'vencido' a la distancia relativa", () => {
    vi.setSystemTime(new Date("2026-07-10T12:00:00Z"));
    expect(formatOverdue(new Date("2026-07-08T12:00:00Z"))).toBe(
      "vencido hace 2 días"
    );
  });
});

describe("parseDateInput (fechas sin hora)", () => {
  it("guarda el mediodía UTC del día elegido", () => {
    expect(parseDateInput("2026-07-15")!.toISOString()).toBe(
      "2026-07-15T12:00:00.000Z"
    );
  });

  it("se ve el mismo día en cualquier zona de América y Europa", () => {
    const d = parseDateInput("2026-07-15")!;
    for (const tz of [CANCUN, BA, "UTC", "Europe/Madrid", "Pacific/Honolulu"]) {
      expect(toDateInputValue(d, tz)).toBe("2026-07-15");
    }
  });

  it("devuelve null para vacío, formato inválido o fecha imposible", () => {
    expect(parseDateInput("")).toBeNull();
    expect(parseDateInput(null)).toBeNull();
    expect(parseDateInput(undefined)).toBeNull();
    expect(parseDateInput("15/07/2026")).toBeNull();
    expect(parseDateInput("2026-02-31")).toBeNull();
  });
});

describe("parseDateTimeInput", () => {
  it("asume las 09:00 locales cuando viene solo la fecha", () => {
    expect(parseDateTimeInput("2026-07-15", CANCUN)!.toISOString()).toBe(
      "2026-07-15T14:00:00.000Z"
    );
  });

  it("respeta la hora en la zona pedida", () => {
    expect(parseDateTimeInput("2026-07-15T14:30", BA)!.toISOString()).toBe(
      "2026-07-15T17:30:00.000Z"
    );
  });

  it("devuelve null para vacío/null/undefined", () => {
    expect(parseDateTimeInput("", CANCUN)).toBeNull();
    expect(parseDateTimeInput(null, CANCUN)).toBeNull();
    expect(parseDateTimeInput(undefined, CANCUN)).toBeNull();
  });

  it("devuelve null para una fecha u hora inválida", () => {
    expect(parseDateTimeInput("no-es-fecha", CANCUN)).toBeNull();
    expect(parseDateTimeInput("2026-13-45", CANCUN)).toBeNull();
    expect(parseDateTimeInput("2026-02-31T10:00", CANCUN)).toBeNull();
    expect(parseDateTimeInput("2026-07-15T25:00", CANCUN)).toBeNull();
  });
});

describe("toDateInputValue / toDateTimeInputValue", () => {
  it("devuelven string vacío para null/undefined", () => {
    expect(toDateInputValue(null, CANCUN)).toBe("");
    expect(toDateInputValue(undefined, CANCUN)).toBe("");
    expect(toDateTimeInputValue(null, CANCUN)).toBe("");
  });
});
