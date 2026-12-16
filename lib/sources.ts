// Origen de una oportunidad (auditoría P1 #6) y detección desde el link del
// aviso. PURO: sin DB, para poder probarlo con URLs reales. Solo se PARSEA la
// URL; nunca se descarga el contenido (LinkedIn/Indeed no se scrapean).

export const SOURCES = [
  "upwork",
  "linkedin",
  "indeed",
  "referral",
  "direct",
  "own",
  "other",
] as const;
export type Source = (typeof SOURCES)[number];

export const sourceLabels: Record<Source, string> = {
  upwork: "Upwork",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  referral: "Referido",
  direct: "Directo",
  own: "Propio",
  other: "Otro",
};

export function isSource(value: unknown): value is Source {
  return typeof value === "string" && (SOURCES as readonly string[]).includes(value);
}

/** Plataformas de las que sabemos sacar un id estable del link. */
export type PlatformSource = Extract<Source, "upwork" | "linkedin" | "indeed">;

export type ParsedJobUrl = { source: PlatformSource; externalId: string | null };

function toUrl(raw: string): URL | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
}

/** ¿El host es `domain` o un subdominio suyo (mx.indeed.com, www.linkedin.com)? */
function hostIs(host: string, domain: string) {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Detecta la plataforma y el id del aviso a partir del link. Devuelve null si
 * el dominio no es de una plataforma conocida. `externalId` es null cuando el
 * dominio se reconoce pero el link no trae un id (ej. una búsqueda de Indeed).
 */
export function parseJobUrl(raw: string | null | undefined): ParsedJobUrl | null {
  if (!raw) return null;
  const url = toUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  // Indeed: viewjob?jk=<hex>, rc/clk?jk=..., o una búsqueda con vjk=<hex>.
  // Dominios por país: mx.indeed.com, indeed.com.mx, indeed.es, ...
  if (/(^|\.)indeed\.[a-z.]+$/.test(host)) {
    const jk = url.searchParams.get("jk") ?? url.searchParams.get("vjk");
    return {
      source: "indeed",
      externalId: jk && /^[0-9a-f]{8,32}$/i.test(jk) ? jk.toLowerCase() : null,
    };
  }

  // LinkedIn: /jobs/view/<id>/ , /jobs/view/<slug>-<id>/ o ?currentJobId=<id>.
  if (hostIs(host, "linkedin.com")) {
    const fromPath = /\/jobs\/view\/(?:[^/]*?-)?(\d{6,})\/?/.exec(url.pathname)?.[1];
    const fromQuery = url.searchParams.get("currentJobId");
    const id = fromPath ?? (fromQuery && /^\d{6,}$/.test(fromQuery) ? fromQuery : null);
    return { source: "linkedin", externalId: id };
  }

  // Upwork: el id del trabajo es el token "~0…" (/jobs/~0123…,
  // /freelance-jobs/apply/Titulo_~0123…/, /nx/proposals/job/~0123…/apply).
  if (hostIs(host, "upwork.com")) {
    const m = /~(0[0-9a-z]{6,})/i.exec(decodeURIComponent(url.pathname));
    return { source: "upwork", externalId: m ? m[1].toLowerCase() : null };
  }

  return null;
}

/**
 * Origen + id a guardar, combinando lo que eligió el usuario con lo que dice el
 * link. Si el link es de una plataforma conocida, MANDA el link (el id solo es
 * único dentro de esa plataforma); si no, queda el origen elegido, sin id.
 */
export function resolveSource(
  chosen: string | null | undefined,
  url: string | null | undefined
): { source: Source | null; externalId: string | null } {
  const parsed = parseJobUrl(url);
  if (parsed) return { source: parsed.source, externalId: parsed.externalId };
  return { source: isSource(chosen) ? chosen : null, externalId: null };
}
