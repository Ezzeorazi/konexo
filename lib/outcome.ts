import { userData } from "@/lib/prompt-safety";
import { FIT_VERDICT_LABELS, type FitVerdict } from "@/lib/fit";

// Cierre de una búsqueda + calibración (Fase 5, modo empleo). Adaptado de
// /outcome de ai-job-search (github.com/MadsLorentzen/ai-job-search, MIT):
// registrar qué pasó (resultado, hasta dónde llegó, feedback, lección) y, con
// varios procesos cerrados, usar ese historial real para calibrar "Evaluar fit".

export const OUTCOME_RESULTS = [
  { key: "hired", label: "Me contrataron 🎉", won: true },
  { key: "offer_declined", label: "Rechacé la oferta", won: false },
  { key: "rejected", label: "Me rechazaron", won: false },
  { key: "interview_only", label: "Quedó en entrevistas", won: false },
  { key: "no_response", label: "Sin respuesta", won: false },
  { key: "withdrawn", label: "Me bajé", won: false },
] as const;
export type OutcomeResult = (typeof OUTCOME_RESULTS)[number]["key"];

export const OUTCOME_REACHED = [
  { key: "applied", label: "Postulé" },
  { key: "interview", label: "Entrevista" },
  { key: "offer", label: "Oferta" },
] as const;
export type OutcomeReached = (typeof OUTCOME_REACHED)[number]["key"];

export const isOutcomeResult = (v: unknown): v is OutcomeResult =>
  OUTCOME_RESULTS.some((r) => r.key === v);
export const isOutcomeReached = (v: unknown): v is OutcomeReached =>
  OUTCOME_REACHED.some((r) => r.key === v);

export const outcomeResultLabel = (k: string) =>
  OUTCOME_RESULTS.find((r) => r.key === k)?.label ?? k;
export const outcomeReachedLabel = (k: string) =>
  OUTCOME_REACHED.find((r) => r.key === k)?.label ?? k;

/** Coherencia: con oferta o contratado, al menos llegó a "oferta". */
export function normalizeReached(
  result: OutcomeResult,
  reached: OutcomeReached
): OutcomeReached {
  if (result === "hired" || result === "offer_declined") return "offer";
  if (result === "interview_only" && reached === "applied") return "interview";
  return reached;
}

/** Etapa a la que se mueve la búsqueda al cerrarla: la 1ª ganada o la 1ª perdida. */
export function closingStageKey(
  result: OutcomeResult,
  stages: { key: string; type: string }[]
): string | null {
  const wanted = result === "hired" ? "won" : "lost";
  return stages.find((s) => s.type === wanted)?.key ?? null;
}

// ---------- Calibración ----------

export type ClosedProcess = {
  title: string;
  company: string | null;
  fitScore: number | null;
  fitVerdict: string | null;
  reached: string;
  result: string;
  feedback: string | null;
  lesson: string | null;
};

export type CalibrationRow = {
  verdict: FitVerdict | "unevaluated";
  label: string;
  total: number;
  /** Llegaron a entrevista u oferta. */
  interviews: number;
  offers: number;
};

/** Con menos de esto, la calibración no se muestra ni se usa (muestra muy chica). */
export const MIN_FOR_CALIBRATION = 3;

const ORDER: (FitVerdict | "unevaluated")[] = [
  "strong",
  "good",
  "moderate",
  "weak",
  "poor",
  "blocked",
  "unevaluated",
];

export function computeCalibration(rows: ClosedProcess[]): CalibrationRow[] {
  const by = new Map<string, CalibrationRow>();
  for (const r of rows) {
    const v = (r.fitVerdict && r.fitVerdict in FIT_VERDICT_LABELS
      ? r.fitVerdict
      : "unevaluated") as FitVerdict | "unevaluated";
    const row =
      by.get(v) ??
      {
        verdict: v,
        label: v === "unevaluated" ? "Sin evaluar" : FIT_VERDICT_LABELS[v],
        total: 0,
        interviews: 0,
        offers: 0,
      };
    row.total++;
    if (r.reached === "interview" || r.reached === "offer") row.interviews++;
    if (r.reached === "offer") row.offers++;
    by.set(v, row);
  }
  return ORDER.filter((v) => by.has(v)).map((v) => by.get(v)!);
}

/** Bloque para el prompt de "Evaluar fit": el historial real del candidato. */
export function calibrationPromptBlock(rows: ClosedProcess[]): string | null {
  if (rows.length < MIN_FOR_CALIBRATION) return null;
  const lines = rows.slice(0, 10).map((r) => {
    const fit =
      r.fitScore != null
        ? `fit ${r.fitScore}`
        : r.fitVerdict
          ? `fit ${r.fitVerdict}`
          : "sin fit evaluado";
    return [
      `- ${r.title}${r.company ? ` (${r.company})` : ""}: ${fit} → llegó a ${outcomeReachedLabel(r.reached)}, resultado: ${outcomeResultLabel(r.result)}`,
      r.feedback ? `  feedback: ${r.feedback.slice(0, 200)}` : "",
      r.lesson ? `  lección: ${r.lesson.slice(0, 200)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  return [
    "--- CALIBRACIÓN: PROCESOS REALES YA CERRADOS DE ESTE CANDIDATO ---",
    userData(lines.join("\n"), 3000),
    "Usá este historial para calibrar: si avisos con fit alto no consiguieron entrevista, sé más exigente con los que se les parecen; si el feedback repite una brecha, pesala más. No copies los puntajes: aprendé del patrón.",
  ].join("\n");
}
