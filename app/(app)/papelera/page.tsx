import { currentUserId } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { TrashList } from "@/components/papelera/trash-list";
import { listTrash, TRASH_DAYS, trashEntityLabels } from "@/lib/trash";
import { getVocab, isTrack } from "@/lib/tracks";

export const dynamic = "force-dynamic";

export default async function PapeleraPage() {
  const userId = await currentUserId();
  const items = await listTrash(userId);

  // El tipo se nombra con el vocabulario del modo del ítem (en freelance una
  // oportunidad es un "Proyecto" y una empresa un "Cliente").
  const rows = items.map((it) => {
    const vocab = isTrack(it.track) ? getVocab(it.track) : null;
    const typeLabel =
      it.entity === "opportunity" && vocab
        ? vocab.oppSingular
        : it.entity === "company" && vocab
          ? vocab.companySingular
          : trashEntityLabels[it.entity];
    return {
      id: it.id,
      typeLabel: typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1),
      mode: vocab?.name ?? null,
      label: it.label,
      deletedAt: it.deletedAt.toISOString(),
      expiresAt: it.expiresAt.toISOString(),
    };
  });

  return (
    <div>
      <PageHeader
        title="Papelera"
        description={`Lo que borrás queda acá ${TRASH_DAYS} días. Después se elimina para siempre.`}
      />
      <TrashList items={rows} />
    </div>
  );
}
