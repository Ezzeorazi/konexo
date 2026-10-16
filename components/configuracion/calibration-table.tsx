import {
  MIN_FOR_CALIBRATION,
  type CalibrationRow,
} from "@/lib/outcome";

/** "Lo que aprendió Konexo de tus procesos": fit evaluado vs. hasta dónde llegaste. */
export function CalibrationTable({
  rows,
  total,
}: {
  rows: CalibrationRow[];
  total: number;
}) {
  if (total < MIN_FOR_CALIBRATION) {
    return (
      <p className="text-sm text-muted-foreground">
        Llevás {total} proceso{total === 1 ? "" : "s"} cerrado{total === 1 ? "" : "s"}.
        Con {MIN_FOR_CALIBRATION} o más, “Evaluar fit” empieza a calibrarse con
        tu historial real (cerralos desde cada búsqueda, en “Cierre del proceso”).
      </p>
    );
  }
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {total} procesos cerrados. “Evaluar fit” ya usa este historial para
        calibrar sus puntajes.
      </p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 font-medium">Fit evaluado</th>
            <th className="py-1 text-right font-medium">Procesos</th>
            <th className="py-1 text-right font-medium">Llegaron a entrevista</th>
            <th className="py-1 text-right font-medium">Oferta</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.verdict} className="border-t">
              <td className="py-1.5">{r.label}</td>
              <td className="py-1.5 text-right">{r.total}</td>
              <td className="py-1.5 text-right">
                {r.interviews} ({pct(r.interviews, r.total)})
              </td>
              <td className="py-1.5 text-right">{r.offers}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
