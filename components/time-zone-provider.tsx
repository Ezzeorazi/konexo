"use client";

import { createContext, useContext, useEffect } from "react";
import { useRouter } from "next/navigation";
import { saveTimeZone } from "@/app/(app)/configuracion/actions";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";

// Zona horaria del usuario para los componentes cliente (auditoría P0 #1). La
// resuelve el server (lib/timezone.ts) y la baja por contexto: así el kanban y
// el detalle formatean con la MISMA zona, y el HTML del server coincide con el
// de la hidratación.
const TimeZoneContext = createContext<string>(DEFAULT_TIME_ZONE);

export function useTimeZone(): string {
  return useContext(TimeZoneContext);
}

export function TimeZoneProvider({
  timeZone,
  saved,
  children,
}: {
  timeZone: string;
  /** ¿El usuario ya tiene una zona guardada? Si no, guardamos la del navegador. */
  saved: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();

  useEffect(() => {
    if (saved) return;
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!detected) return;
    saveTimeZone(detected, { detected: true })
      .then((r) => {
        // Si la detectada difiere de la que usó el primer render, re-render.
        if (r.ok && detected !== timeZone) router.refresh();
      })
      .catch(() => {
        // sin red / sin sesión: seguimos con la zona por defecto
      });
  }, [saved, timeZone, router]);

  return (
    <TimeZoneContext.Provider value={timeZone}>
      {children}
    </TimeZoneContext.Provider>
  );
}
