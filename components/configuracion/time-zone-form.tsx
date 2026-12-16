"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { saveTimeZone } from "@/app/(app)/configuracion/actions";
import { useTimeZone } from "@/components/time-zone-provider";

const noop = () => () => {};
let cachedZones: string[] | null = null;
const getBrowserZones = () =>
  (cachedZones ??= Intl.supportedValuesOf?.("timeZone") ?? []);
const NO_ZONES: string[] = [];
const getNoZones = () => NO_ZONES;

// Zona horaria del usuario (auditoría P0 #1). Los follow-ups se guardan como
// instantes UTC y se muestran en esta zona en toda la app y en el .ics.
export function TimeZoneForm() {
  const current = useTimeZone();
  const [value, setValue] = useState(current);
  const [pending, startTransition] = useTransition();

  // La lista completa sale del navegador: en el SSR (y en la hidratación) solo
  // mostramos la zona actual, porque la lista de Node y la de Chrome no son
  // idénticas y romperían la hidratación.
  const browserZones = useSyncExternalStore(noop, getBrowserZones, getNoZones);
  const zones = browserZones.includes(current)
    ? browserZones
    : [current, ...browserZones];

  function save(tz: string) {
    startTransition(async () => {
      const r = await saveTimeZone(tz);
      if (r.ok) {
        setValue(tz);
        toast.success(`Zona horaria: ${tz}`);
      } else {
        toast.error(r.error);
      }
    });
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="time-zone">Zona horaria</Label>
        <select
          id="time-zone"
          data-testid="time-zone-select"
          value={value}
          disabled={pending}
          onChange={(e) => save(e.target.value)}
          className="h-9 w-full rounded-md border-2 border-input bg-background px-2 text-sm"
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => save(Intl.DateTimeFormat().resolvedOptions().timeZone)}
      >
        Usar la de este dispositivo
      </Button>
    </div>
  );
}
