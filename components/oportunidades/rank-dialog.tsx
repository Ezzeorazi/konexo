"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ListOrdered, Plus, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  rankJobPostings,
  saveRankedPosting,
  type RankedPosting,
} from "@/app/(app)/oportunidades/rank-actions";
import { FIT_GATES, FIT_VERDICT_LABELS } from "@/lib/fit";
import { cn } from "@/lib/utils";

const MAX = 5;

/** "Rankear avisos": triage de hasta 5 avisos pegados con el marco de "Evaluar fit". */
export function RankDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [postings, setPostings] = useState<string[]>(["", ""]);
  const [results, setResults] = useState<RankedPosting[] | null>(null);
  const [saved, setSaved] = useState<Record<number, string>>({});
  const [pending, startTransition] = useTransition();
  const [saving, startSave] = useTransition();

  function run() {
    startTransition(async () => {
      const res = await rankJobPostings(postings);
      if (res.ok) {
        setResults(res.results);
        setSaved({});
      } else {
        toast.error(res.error, { duration: 10000 });
      }
    });
  }

  function save(r: RankedPosting) {
    startSave(async () => {
      const res = await saveRankedPosting({
        title: r.title,
        company: r.company,
        jobDescription: r.jobDescription,
        report: r.report,
      });
      if (res.ok) {
        setSaved((s) => ({ ...s, [r.index]: res.id }));
        toast.success(`“${r.title}” guardada en el tablero.`);
        router.refresh();
      } else {
        toast.error(res.error);
      }
    });
  }

  function reset() {
    setResults(null);
    setPostings(["", ""]);
    setSaved({});
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="outline">
            <ListOrdered className="size-4" />
            Rankear avisos
          </Button>
        }
      />
      <DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Rankear avisos</DialogTitle>
          <DialogDescription>
            Pegá hasta {MAX} avisos completos. Se puntúan con tu perfil (mismos
            filtros y pesos que “Evaluar fit”), se ordenan y guardás los que
            valgan la pena. Es un triage del texto del aviso, nada más.
          </DialogDescription>
        </DialogHeader>

        {!results ? (
          <div className="space-y-3">
            {postings.map((p, i) => (
              <div key={i} className="relative">
                <Textarea
                  aria-label={`Aviso ${i + 1}`}
                  rows={4}
                  value={p}
                  onChange={(e) =>
                    setPostings((all) => all.map((x, j) => (j === i ? e.target.value : x)))
                  }
                  placeholder={`Aviso ${i + 1}: pegá el texto completo (puesto, empresa, requisitos...)`}
                  className="max-h-40 overflow-y-auto pr-8"
                />
                {postings.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setPostings((all) => all.filter((_, j) => j !== i))}
                    className="absolute top-1.5 right-1.5 rounded p-1 text-muted-foreground hover:bg-muted"
                    aria-label={`Quitar aviso ${i + 1}`}
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              {postings.length < MAX ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPostings((all) => [...all, ""])}
                >
                  <Plus className="size-4" />
                  Otro aviso
                </Button>
              ) : null}
              <Button
                size="sm"
                onClick={run}
                disabled={pending || postings.every((p) => !p.trim())}
              >
                <ListOrdered className="size-4" />
                {pending ? "Puntuando en paralelo..." : "Rankear"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <ol className="space-y-2">
              {results.map((r, pos) => {
                const blocked = r.report?.verdict === "blocked";
                const failed = FIT_GATES.filter(
                  (g) => r.report?.gates[g.key].verdict === "FAIL"
                );
                const flagged = FIT_GATES.filter(
                  (g) => r.report?.gates[g.key].verdict === "FLAG"
                );
                return (
                  <li
                    key={r.index}
                    className={cn(
                      "rounded-md border-2 border-ink p-3",
                      blocked || r.error ? "bg-muted/40" : "bg-paper"
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <span className="w-6 shrink-0 pt-0.5 font-display text-lg text-ink/50">
                        {pos + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-medium">
                          {r.title || `Aviso ${r.index + 1}`}
                          {r.company ? (
                            <span className="text-muted-foreground"> · {r.company}</span>
                          ) : null}
                          {flagged.length ? <span title="Revisá los filtros"> ⚠</span> : null}
                        </p>
                        {r.error ? (
                          <p className="text-sm text-alarm">{r.error}</p>
                        ) : r.report ? (
                          <>
                            <p className="text-sm">
                              <span className="font-display">
                                {r.report.overall ?? "✕"}
                              </span>{" "}
                              · {FIT_VERDICT_LABELS[r.report.verdict]}
                              {failed.length
                                ? ` — no pasa: ${failed.map((g) => g.label.toLowerCase()).join(", ")}`
                                : ""}
                            </p>
                            {r.report.strengths[0] ? (
                              <p className="text-xs text-muted-foreground">
                                + {r.report.strengths.slice(0, 2).join(" · ")}
                              </p>
                            ) : null}
                            {r.report.gaps[0] ? (
                              <p className="text-xs text-muted-foreground">
                                − {r.report.gaps.slice(0, 2).join(" · ")}
                              </p>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                      {r.report && !r.error ? (
                        saved[r.index] ? (
                          <Link
                            href={`/oportunidades/${saved[r.index]}`}
                            className="shrink-0 text-sm underline"
                          >
                            Ver
                          </Link>
                        ) : (
                          <Button
                            size="sm"
                            variant={blocked ? "ghost" : "outline"}
                            className="shrink-0"
                            disabled={saving}
                            onClick={() => save(r)}
                          >
                            <Save className="size-3.5" />
                            Guardar
                          </Button>
                        )
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
            <Button variant="outline" size="sm" onClick={reset}>
              Rankear otros
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
