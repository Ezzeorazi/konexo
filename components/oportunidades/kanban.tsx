"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { Building2, CalendarClock, Hand } from "lucide-react";
import { updateOpportunityStage } from "@/app/(app)/oportunidades/actions";
import { PriorityBadge } from "@/components/badges";
import { labelFor, type StageDef } from "@/lib/tracks";
import { formatDateTime, formatOverdue } from "@/lib/dates";
import { useTimeZone } from "@/components/time-zone-provider";
import { getOwnAccent } from "@/lib/appearance";
import { SOURCES, isSource, sourceLabels, type Source } from "@/lib/sources";
import { cn } from "@/lib/utils";

export type KanbanOpportunity = {
  id: string;
  title: string;
  stage: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  nextFollowUpAt: Date | null;
  company: { id: string; name: string } | null;
  /** "own" marca un proyecto propio (aspecto distinguible). */
  kind?: string;
  /** Origen (Upwork, LinkedIn, Indeed...): lib/sources.ts. */
  source?: string | null;
  accentColor?: string | null;
  accentEmoji?: string | null;
};

function OpportunityCard({
  opportunity,
  dragging = false,
}: {
  opportunity: KanbanOpportunity;
  dragging?: boolean;
}) {
  const timeZone = useTimeZone();
  const overdue =
    opportunity.nextFollowUpAt && opportunity.nextFollowUpAt < new Date();
  const isOwn = opportunity.kind === "own";
  const accent = getOwnAccent(opportunity.accentColor);
  // El acento (franja/chip) aplica a proyectos propios (siempre, para
  // distinguirlos) y a cualquier proyecto que el usuario haya personalizado.
  const hasStripe = isOwn || opportunity.accentColor != null;
  const hasChip = isOwn || opportunity.accentEmoji != null;

  return (
    <div
      className={cn(
        "relative space-y-2 overflow-hidden rounded-md border-[2.5px] border-ink bg-background p-3 shadow-[3px_3px_0_var(--color-ink)] transition-shadow",
        hasStripe && "pl-4",
        dragging && "rotate-2 shadow-[5px_5px_0_var(--color-ink)]"
      )}
    >
      {hasStripe ? (
        <span
          className={cn("absolute inset-y-0 left-0 w-2", accent.stripe)}
          aria-hidden
        />
      ) : null}
      {hasChip ? (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded border-2 border-ink px-1.5 py-0.5 font-display text-[10px] leading-none tracking-wide",
            accent.badge
          )}
        >
          {opportunity.accentEmoji ? (
            <span className="text-xs leading-none">
              {opportunity.accentEmoji}
            </span>
          ) : null}
          {isOwn ? "PROPIO" : null}
        </span>
      ) : null}
      <Link
        href={`/oportunidades/${opportunity.id}`}
        className="block text-sm font-medium leading-snug hover:underline"
      >
        {opportunity.title}
      </Link>
      {opportunity.company ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Building2 className="size-3" />
          {opportunity.company.name}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <PriorityBadge priority={opportunity.priority} />
        {isSource(opportunity.source) ? (
          <span className="rounded border border-ink/40 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
            {sourceLabels[opportunity.source]}
          </span>
        ) : null}
        {opportunity.nextFollowUpAt ? (
          <span
            className={cn(
              "flex items-center gap-1 text-xs",
              overdue ? "font-medium text-alarm" : "text-muted-foreground"
            )}
          >
            <CalendarClock className="size-3" />
            {overdue
              ? formatOverdue(opportunity.nextFollowUpAt)
              : formatDateTime(opportunity.nextFollowUpAt, timeZone)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function DraggableCard({
  opportunity,
  stageLabel,
}: {
  opportunity: KanbanOpportunity;
  stageLabel: string;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: opportunity.id,
  });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      // Nombre accesible corto y estable (auditoría P2 #11): sin esto, el
      // "button" de dnd-kit se nombraba con TODO el texto de la card.
      aria-label={[
        opportunity.title,
        stageLabel,
        opportunity.company?.name,
      ]
        .filter(Boolean)
        .join(" · ")}
      data-testid="opportunity-card"
      data-opportunity-id={opportunity.id}
      className={cn(
        // `active:` da feedback táctil inmediato mientras se mantiene apretado
        // durante los 2s previos a que arranque el arrastre.
        "cursor-grab touch-none transition-transform active:scale-[0.98]",
        isDragging && "opacity-30"
      )}
    >
      <OpportunityCard opportunity={opportunity} />
    </div>
  );
}

function Column({
  stage,
  label,
  opportunities,
}: {
  stage: string;
  label: string;
  opportunities: KanbanOpportunity[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });

  return (
    <div
      ref={setNodeRef}
      data-testid={`kanban-column-${stage}`}
      className={cn(
        "halftone flex min-h-48 w-60 shrink-0 flex-col gap-2 rounded-lg border-[3px] border-ink bg-panelw/60 p-3 transition-colors md:w-auto md:flex-1",
        isOver && "bg-komic/40"
      )}
    >
      <div className="flex items-center justify-between px-1">
        <h2 className="font-display text-base tracking-wide text-ink">
          {label.toUpperCase()}
        </h2>
        <span className="rounded-md border-2 border-ink bg-komic px-2 py-0.5 font-display text-xs leading-none text-ink">
          {opportunities.length}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-2">
        {opportunities.map((opp) => (
          <DraggableCard key={opp.id} opportunity={opp} stageLabel={label} />
        ))}
        {opportunities.length === 0 ? (
          <p className="px-1 py-4 text-center font-hand text-sm text-muted-foreground">
            Sin oportunidades
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function Kanban({
  opportunities,
  stages,
}: {
  opportunities: KanbanOpportunity[];
  stages: StageDef[];
}) {
  const router = useRouter();
  const [items, setItems] = useState(opportunities);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Filtro por origen (auditoría P1 #6). "all" = sin filtrar.
  const [sourceFilter, setSourceFilter] = useState<Source | "none" | "all">("all");
  const sourceCounts = new Map<Source | "none", number>();
  for (const o of items) {
    const k = isSource(o.source) ? o.source : "none";
    sourceCounts.set(k, (sourceCounts.get(k) ?? 0) + 1);
  }
  const hasSources = [...sourceCounts.keys()].some((k) => k !== "none");
  const visible =
    sourceFilter === "all"
      ? items
      : items.filter(
          (o) => (isSource(o.source) ? o.source : "none") === sourceFilter
        );

  // Re-sincroniza el estado local cuando llegan datos frescos del server
  // (patrón "adjusting state during render", evita un useEffect en cascada)
  const [prevOpportunities, setPrevOpportunities] = useState(opportunities);
  if (prevOpportunities !== opportunities) {
    setPrevOpportunities(opportunities);
    setItems(opportunities);
  }

  // Arrastre por RETENCIÓN: hay que mantener presionada la card ~0,5 s antes de
  // que empiece a moverse. Evita drags accidentales al hacer scroll o al tocar
  // para abrir la card. `tolerance` cancela la activación si el dedo se corre
  // más de 8px durante la espera, así un tap sigue abriendo el link.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { delay: 500, tolerance: 8 },
    })
  );

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over) return;
    const id = String(active.id);
    const newStage = String(over.id);
    const item = items.find((o) => o.id === id);
    if (!item || item.stage === newStage) return;

    const previous = items;
    setItems((prev) =>
      prev.map((o) => (o.id === id ? { ...o, stage: newStage } : o))
    );
    updateOpportunityStage(id, newStage)
      .then(() => {
        toast.success(`Movida a ${labelFor(stages, newStage)}.`);
        router.refresh();
      })
      .catch(() => {
        setItems(previous);
        toast.error("No se pudo mover la oportunidad.");
      });
  }

  const activeItem = activeId
    ? items.find((o) => o.id === activeId) ?? null
    : null;

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <p className="mb-2 flex items-center gap-1.5 font-hand text-sm text-muted-foreground">
        <Hand className="size-4" />
        Mantené presionada una card para arrastrarla.
      </p>
      {hasSources ? (
        <div
          className="mb-3 flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filtrar por origen"
        >
          {(["all", ...SOURCES, "none"] as const)
            .filter((k) => k === "all" || sourceCounts.has(k))
            .map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={sourceFilter === k}
                onClick={() => setSourceFilter(k)}
                className={cn(
                  "rounded-md border-2 border-ink px-2 py-0.5 font-display text-xs tracking-wide",
                  sourceFilter === k ? "bg-ink text-paper" : "bg-paper text-ink"
                )}
              >
                {k === "all"
                  ? `TODOS (${items.length})`
                  : `${(k === "none" ? "Sin origen" : sourceLabels[k]).toUpperCase()} (${sourceCounts.get(k)})`}
              </button>
            ))}
        </div>
      ) : null}
      <div className="flex gap-4 overflow-x-auto pb-4">
        {stages.map((stage) => (
          <Column
            key={stage.key}
            stage={stage.key}
            label={stage.label}
            opportunities={visible.filter((o) => o.stage === stage.key)}
          />
        ))}
      </div>
      <DragOverlay>
        {activeItem ? (
          <OpportunityCard opportunity={activeItem} dragging />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
