"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Flag, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { recordOutcome } from "@/app/(app)/oportunidades/outcome-actions";
import {
  OUTCOME_REACHED,
  OUTCOME_RESULTS,
  outcomeReachedLabel,
  outcomeResultLabel,
  type OutcomeReached,
  type OutcomeResult,
} from "@/lib/outcome";
import { formatDate } from "@/lib/dates";
import { useTimeZone } from "@/components/time-zone-provider";
import { cn } from "@/lib/utils";

export type OutcomeData = {
  result: OutcomeResult;
  reached: OutcomeReached;
  feedback: string | null;
  lesson: string | null;
  at: string;
};

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { key: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={value === o.key}
            onClick={() => onChange(o.key)}
            className={cn(
              "rounded-md border-2 border-ink px-2.5 py-1 text-xs font-medium",
              value === o.key ? "bg-ink text-paper" : "bg-paper text-ink"
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function OutcomeCard({
  opportunityId,
  initial,
  highlight,
}: {
  opportunityId: string;
  initial: OutcomeData | null;
  /** La búsqueda ya está en una etapa final sin resultado registrado. */
  highlight: boolean;
}) {
  const timeZone = useTimeZone();
  const [saved, setSaved] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<OutcomeResult | null>(initial?.result ?? null);
  const [reached, setReached] = useState<OutcomeReached | null>(initial?.reached ?? null);
  const [feedback, setFeedback] = useState(initial?.feedback ?? "");
  const [lesson, setLesson] = useState(initial?.lesson ?? "");
  const [moveStage, setMoveStage] = useState(true);
  const [pending, startTransition] = useTransition();

  function submit() {
    if (!result || !reached) {
      toast.error("Elegí el resultado y hasta dónde llegaste.");
      return;
    }
    startTransition(async () => {
      const res = await recordOutcome(opportunityId, {
        result,
        reached,
        feedback,
        lesson,
        moveStage,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSaved({
        result,
        reached,
        feedback: feedback.trim() || null,
        lesson: lesson.trim() || null,
        at: new Date().toISOString(),
      });
      setEditing(false);
      toast.success(
        result === "hired"
          ? "¡FELICITACIONES! 🎉 Proceso cerrado con victoria."
          : "Proceso cerrado. Esto afina tus próximas evaluaciones."
      );
    });
  }

  const showForm = !saved || editing;

  return (
    <Card
      id="cierre"
      className={cn("scroll-mt-6", highlight && !saved && "border-[3px] border-alarm")}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Flag className="size-4 text-primary" />
          Cierre del proceso
        </CardTitle>
        <CardDescription>
          Cuando termine (para bien o para mal), registrá qué pasó. Con 3 o más
          procesos cerrados, “Evaluar fit” aprende de tu historial real.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {showForm ? (
          <>
            <Choice
              label="¿Cómo terminó?"
              options={OUTCOME_RESULTS}
              value={result}
              onChange={setResult}
            />
            <Choice
              label="¿Hasta dónde llegaste?"
              options={OUTCOME_REACHED}
              value={reached}
              onChange={setReached}
            />
            <div className="space-y-1.5">
              <Label htmlFor="outcome-feedback">Feedback que te dieron (si hubo)</Label>
              <Textarea
                id="outcome-feedback"
                rows={2}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Tal cual lo dijeron: “buscábamos más experiencia en AWS”."
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="outcome-lesson">¿Qué harías distinto?</Label>
              <Textarea
                id="outcome-lesson"
                rows={2}
                value={lesson}
                onChange={(e) => setLesson(e.target.value)}
                placeholder="Concreto mejor que prolijo."
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={moveStage}
                onChange={(e) => setMoveStage(e.target.checked)}
              />
              Mover la búsqueda a la etapa final del tablero
            </label>
            <div className="flex gap-2">
              <Button size="sm" onClick={submit} disabled={pending}>
                <Flag className="size-4" />
                {pending ? "Guardando..." : "Cerrar el proceso"}
              </Button>
              {editing ? (
                <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                  Cancelar
                </Button>
              ) : null}
            </div>
          </>
        ) : saved ? (
          <div className="space-y-2 text-sm">
            <p>
              <span className="font-medium">{outcomeResultLabel(saved.result)}</span>
              {" · llegaste a "}
              {outcomeReachedLabel(saved.reached).toLowerCase()}
              <span className="text-xs text-muted-foreground">
                {" "}
                · {formatDate(new Date(saved.at), timeZone)}
              </span>
            </p>
            {saved.feedback ? (
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Feedback:</span>{" "}
                {saved.feedback}
              </p>
            ) : null}
            {saved.lesson ? (
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Lección:</span>{" "}
                {saved.lesson}
              </p>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" />
              Editar
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
