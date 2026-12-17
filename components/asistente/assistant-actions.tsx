"use client";

import { useTransition } from "react";
import Link from "next/link";
import { Check, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChatMessage } from "@/lib/ai";
import type { AssistantChange, DeletionProposal } from "@/lib/assistant-write-tools";

// Lo que el asistente hizo (cambios) o propone (borrados) en un mensaje.
// Los borrados NUNCA se ejecutan solos: esta tarjeta es el único camino.

export type ProposalState = DeletionProposal & {
  status: "pending" | "done" | "cancelled" | "undone";
  deleted?: number;
  failed?: number;
  trashIds?: string[];
};

export type UiMessage = ChatMessage & {
  changes?: AssistantChange[];
  proposals?: ProposalState[];
};

const PLURAL: Record<DeletionProposal["entidad"], [string, string]> = {
  empresa: ["empresa", "empresas"],
  oportunidad: ["oportunidad", "oportunidades"],
  contacto: ["contacto", "contactos"],
};

const noun = (p: DeletionProposal, n: number) => PLURAL[p.entidad][n === 1 ? 0 : 1];

/**
 * Lo que la IA tiene que saber en el próximo mensaje sobre lo que pasó con
 * sus propuestas (el usuario puede haber confirmado o cancelado).
 */
export function proposalNotes(m: UiMessage): string {
  const notes = (m.proposals ?? []).map((p) => {
    const n = p.items.length;
    switch (p.status) {
      case "done":
        return `[El usuario confirmó: ${p.deleted} ${noun(p, p.deleted ?? 0)} movidas a la Papelera.]`;
      case "cancelled":
        return `[El usuario canceló borrar ${n} ${noun(p, n)}.]`;
      case "undone":
        return `[El usuario confirmó y después deshizo: las ${n} ${noun(p, n)} siguen en Konexo.]`;
      default:
        return `[Pendiente: el usuario todavía no confirmó borrar ${n} ${noun(p, n)}.]`;
    }
  });
  return notes.length ? `\n\n${notes.join("\n")}` : "";
}

export function ChangesList({ changes }: { changes: AssistantChange[] }) {
  return (
    <ul aria-label="Cambios hechos por el asistente" className="max-w-[92%] space-y-1 text-xs">
      {changes.map((c, i) => {
        const Icon = c.accion === "creó" ? Plus : Pencil;
        const label = `${c.accion === "creó" ? "Creado" : "Editado"}: ${c.nombre || c.entidad}`;
        return (
          <li key={i} className="flex items-center gap-1.5 text-muted-foreground">
            <Icon className="size-3.5 shrink-0" />
            {c.href ? (
              <Link href={c.href} className="underline underline-offset-2 hover:text-foreground">
                {label}
              </Link>
            ) : (
              label
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function DeletionCard({
  proposal,
  onConfirm,
  onCancel,
  onUndo,
}: {
  proposal: ProposalState;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  onUndo: () => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  const n = proposal.items.length;
  const MAX_SHOWN = 30;

  return (
    <div
      data-testid="deletion-card"
      className="max-w-[92%] space-y-2 rounded-lg border-2 border-destructive/60 bg-background p-3 text-sm"
    >
      <p className="flex items-center gap-1.5 font-medium">
        <Trash2 className="size-4 text-destructive" />
        {proposal.status === "pending"
          ? `¿Borrar ${n} ${noun(proposal, n)}?`
          : proposal.status === "done"
            ? `${proposal.deleted} ${noun(proposal, proposal.deleted ?? 0)} en la Papelera`
            : proposal.status === "undone"
              ? "Borrado deshecho: siguen en Konexo"
              : "Cancelado: no se borró nada"}
      </p>
      <ul className="max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
        {proposal.items.slice(0, MAX_SHOWN).map((it) => (
          <li key={it.id}>{it.nombre}</li>
        ))}
        {n > MAX_SHOWN ? <li>…y {n - MAX_SHOWN} más</li> : null}
      </ul>
      {proposal.status === "pending" ? (
        <>
          <p className="text-xs text-muted-foreground">
            Van a la Papelera: los podés restaurar durante 30 días.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => startTransition(onConfirm)}
            >
              <Check className="size-4" />
              Confirmar
            </Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={onCancel}>
              Cancelar
            </Button>
          </div>
        </>
      ) : null}
      {proposal.status === "done" ? (
        <div className="flex items-center gap-2">
          {proposal.failed ? (
            <span className="text-xs text-muted-foreground">
              {proposal.failed} ya no existían.
            </span>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !proposal.trashIds?.length}
            onClick={() => startTransition(onUndo)}
          >
            <RotateCcw className="size-4" />
            Deshacer
          </Button>
        </div>
      ) : null}
    </div>
  );
}
