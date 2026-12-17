"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { restoreTrashItem } from "@/app/(app)/papelera/actions";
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

export function ConfirmDeleteButton({
  action,
  title,
  description,
  successMessage,
  redirectTo,
  label = "Eliminar",
}: {
  /** Si devuelve `trashId` (fue a la papelera), el toast ofrece "Deshacer". */
  action: () => Promise<{ ok: boolean; trashId?: string; error?: string }>;
  title: string;
  description: string;
  successMessage: string;
  redirectTo?: string;
  label?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      const res = await action();
      if (!res.ok) {
        toast.error(res.error ?? "No se pudo eliminar.");
        return;
      }
      const trashId = res.trashId;
      toast.success(successMessage, {
        description: trashId ? "Podés recuperarlo desde la Papelera durante 30 días." : undefined,
        action: trashId
          ? {
              label: "Deshacer",
              onClick: async () => {
                const undo = await restoreTrashItem(trashId);
                if (undo.ok) {
                  toast.success("Restaurado.");
                  router.refresh();
                } else {
                  toast.error(undo.error);
                }
              },
            }
          : undefined,
      });
      if (redirectTo) {
        router.push(redirectTo);
      } else {
        router.refresh();
      }
    });
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={<Button variant="outline" size="sm" disabled={pending} />}
      >
        <Trash2 className="size-4" />
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirm}>
            Eliminar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
