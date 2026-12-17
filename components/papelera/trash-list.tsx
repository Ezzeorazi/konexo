"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useTimeZone } from "@/components/time-zone-provider";
import { formatDate, formatDateTime } from "@/lib/dates";
import {
  deleteTrashItemForever,
  emptyTrashAction,
  restoreTrashItem,
} from "@/app/(app)/papelera/actions";

export type TrashRow = {
  id: string;
  typeLabel: string;
  mode: string | null;
  label: string;
  deletedAt: string;
  expiresAt: string;
};

export function TrashList({ items }: { items: TrashRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function emptyAll() {
    startTransition(async () => {
      const res = await emptyTrashAction();
      toast.success(`Papelera vaciada (${res.count}).`);
      router.refresh();
    });
  }

  if (items.length === 0) {
    return (
      <div
        data-testid="trash-empty"
        className="flex flex-col items-center gap-3 rounded-lg border-[3px] border-dashed border-ink bg-panelw py-16 text-center"
      >
        <Trash2 className="size-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">La papelera está vacía.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <ConfirmButton
          title="¿Vaciar la papelera?"
          description={`Se eliminan para siempre los ${items.length} elementos. No se puede deshacer.`}
          confirmLabel="Vaciar"
          onConfirm={emptyAll}
          disabled={pending}
        >
          <Trash2 className="size-4" />
          Vaciar papelera
        </ConfirmButton>
      </div>
      <ul
        aria-label="Elementos en la papelera"
        className="divide-y-2 divide-ink/20 overflow-hidden rounded-lg border-[3px] border-ink bg-panelw shadow-[5px_5px_0_var(--color-ink)]"
      >
        {items.map((it) => (
          <TrashRowItem key={it.id} item={it} />
        ))}
      </ul>
    </div>
  );
}

function TrashRowItem({ item }: { item: TrashRow }) {
  const timeZone = useTimeZone();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function restore() {
    startTransition(async () => {
      const res = await restoreTrashItem(item.id);
      if (res.ok) {
        toast.success(`Restaurado: ${item.label}`);
        router.refresh();
      } else {
        toast.error(res.error);
      }
    });
  }

  function destroy() {
    startTransition(async () => {
      const res = await deleteTrashItemForever(item.id);
      if (res.ok) toast.success("Eliminado para siempre.");
      else toast.error(res.error);
      router.refresh();
    });
  }

  return (
    <li
      data-testid="trash-item"
      data-pending={pending || undefined}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 data-[pending]:opacity-60"
    >
      <div className="min-w-0">
        <p className="truncate font-medium text-ink">{item.label}</p>
        <p className="text-xs text-muted-foreground">
          {item.typeLabel}
          {item.mode ? ` · ${item.mode}` : ""} · borrado el{" "}
          {formatDateTime(new Date(item.deletedAt), timeZone)} · se elimina el{" "}
          {formatDate(new Date(item.expiresAt), timeZone)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={restore}
          disabled={pending}
          aria-label={`Restaurar ${item.label}`}
        >
          <RotateCcw className="size-4" />
          Restaurar
        </Button>
        <ConfirmButton
          title="¿Eliminar para siempre?"
          description={`"${item.label}" se borra definitivamente. No se puede deshacer.`}
          confirmLabel="Eliminar"
          onConfirm={destroy}
          disabled={pending}
          ariaLabel={`Eliminar para siempre ${item.label}`}
        >
          <Trash2 className="size-4" />
          <span className="sr-only sm:not-sr-only">Eliminar</span>
        </ConfirmButton>
      </div>
    </li>
  );
}

function ConfirmButton({
  title,
  description,
  confirmLabel,
  onConfirm,
  disabled,
  ariaLabel,
  children,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button variant="outline" size="sm" disabled={disabled} aria-label={ariaLabel} />
        }
      >
        {children}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirmLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
