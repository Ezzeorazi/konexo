import { Plus, FileText, Pencil, Download } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/auth";
import { getUserTimeZone } from "@/lib/timezone";
import { getSettingsMap } from "@/lib/settings";
import { deleteCVVersion } from "@/app/(app)/configuracion/actions";
import { PageHeader } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AiSettingsForm } from "@/components/configuracion/ai-settings-form";
import { hasServerDefaultAi } from "@/lib/ai";
import { maskSecret } from "@/lib/crypto";
import { BusinessProfileForm } from "@/components/configuracion/business-profile-form";
import { TracksSettingsForm } from "@/components/configuracion/tracks-settings-form";
import { StagesEditor } from "@/components/configuracion/stages-editor";
import { CVVersionDialog } from "@/components/configuracion/cv-version-dialog";
import { CvAnalyzeDialog } from "@/components/configuracion/cv-analyze-dialog";
import { DeleteAccount } from "@/components/configuracion/delete-account";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { formatDate } from "@/lib/dates";
import { getEnabledTracks } from "@/lib/active-track";
import { getTrackStagesFull } from "@/lib/stages";
import { fortunesEnabled } from "@/lib/fortune-data";
import { FortunesToggle } from "@/components/galletas/fortunes-toggle";
import { TimeZoneForm } from "@/components/configuracion/time-zone-form";
import { JobProfileForm } from "@/components/configuracion/job-profile-form";
import { getJobProfile } from "@/lib/job-profile";
import { CalibrationTable } from "@/components/configuracion/calibration-table";
import { computeCalibration } from "@/lib/outcome";
import { getClosedProcesses } from "@/lib/outcome-data";

export const dynamic = "force-dynamic";

export default async function ConfiguracionPage() {
  const userId = await currentUserId();
  const timeZone = await getUserTimeZone(userId);
  const [settingsMap, cvVersions, enabledTracks] = await Promise.all([
    getSettingsMap([
      "aiBusiness",
      "aiSenderName",
      "aiSenderEmail",
      "aiSenderPhone",
      "aiTone",
      "aiProvider",
      "aiApiKey",
      "aiModel",
      "aiBaseUrl",
      "businessName",
    ]),
    prisma.cVVersion.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { opportunities: true } } },
    }),
    getEnabledTracks(),
  ]);
  const [galletasOn, jobProfile, closedProcesses] = await Promise.all([
    fortunesEnabled(),
    getJobProfile(),
    getClosedProcesses(userId),
  ]);

  const stagesByTrack = await Promise.all(
    enabledTracks.map(async (track) => ({
      track,
      stages: await getTrackStagesFull(track),
    }))
  );

  return (
    <div>
      <PageHeader
        title="Configuración"
        description="Para qué usás Konexo, proveedor de IA y versiones de tu CV."
      />

      <Card className="mb-6 h-fit">
        <CardHeader>
          <CardTitle className="text-base">¿Qué estás haciendo ahora?</CardTitle>
          <CardDescription>
            Elegí uno o los dos. Cambia el vocabulario, las etapas del embudo y
            el tablero según lo que estés haciendo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TracksSettingsForm
            initialEnabled={enabledTracks}
            initialBusinessName={settingsMap.get("businessName") ?? ""}
          />
        </CardContent>
      </Card>

      {enabledTracks.includes("jobs") ? (
        <Card id="perfil-candidato" className="mb-6 h-fit scroll-mt-6">
          <CardHeader>
            <CardTitle className="text-base">Perfil de candidato</CardTitle>
            <CardDescription>
              Lo usa “Evaluar fit” para comparar cada aviso con vos. Mínimo:
              skills fuertes y experiencia. Cuanto más honesto, mejor evalúa.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <JobProfileForm initial={jobProfile} />
            <div className="mt-6 border-t pt-4">
              <p className="mb-2 text-sm font-medium">
                Lo que aprendió Konexo de tus procesos
              </p>
              <CalibrationTable
                rows={computeCalibration(closedProcesses)}
                total={closedProcesses.length}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card className="mb-6 h-fit">
        <CardHeader>
          <CardTitle className="text-base">🕘 Zona horaria</CardTitle>
          <CardDescription>
            Los follow-ups se muestran y se agendan en esta zona, en toda la app
            y en el calendario suscripto. Se detecta sola la primera vez.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TimeZoneForm />
        </CardContent>
      </Card>

      {enabledTracks.includes("jobs") ? (
        <Card className="mb-6 h-fit">
          <CardHeader>
            <CardTitle className="text-base">🥠 Galletas de la Victoria</CardTitle>
            <CardDescription>
              Pistas de próximo paso en tu búsqueda laboral. Rompé la galleta,
              cumplí la misión y sumá créditos.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FortunesToggle initialEnabled={galletasOn} />
          </CardContent>
        </Card>
      ) : null}

      <Card className="mb-6 h-fit">
        <CardHeader>
          <CardTitle className="text-base">Etapas del embudo</CardTitle>
          <CardDescription>
            Renombrá, reordená, agregá o borrá las etapas de cada modo. Marcá la
            etapa final como Ganada o Perdida; la probabilidad alimenta el
            forecast.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-8 md:grid-cols-2">
          {stagesByTrack.map(({ track, stages }) => (
            <StagesEditor
              key={track}
              track={track}
              stages={stages}
              businessName={settingsMap.get("businessName") ?? ""}
            />
          ))}
        </CardContent>
      </Card>

      <Card className="mb-6 h-fit">
        <CardHeader>
          <CardTitle className="text-base">Perfil de negocio y remitente</CardTitle>
          <CardDescription>
            Contale a los agentes qué vendés, con qué datos firmar y cómo querés
            que escriban. Se usa para calificar mejor el embudo y personalizar
            los borradores del asistente.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BusinessProfileForm
            initialBusiness={settingsMap.get("aiBusiness") ?? ""}
            initialSenderName={settingsMap.get("aiSenderName") ?? ""}
            initialSenderEmail={settingsMap.get("aiSenderEmail") ?? ""}
            initialSenderPhone={settingsMap.get("aiSenderPhone") ?? ""}
            initialTone={settingsMap.get("aiTone") ?? ""}
          />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="text-base">Inteligencia artificial</CardTitle>
            <CardDescription>
              Konexo ya viene con IA lista para usar. Si querés, podés poner tu
              propio proveedor y API key (o correr Ollama gratis en tu máquina).
              Se usa para adaptar tu CV y redactar mensajes.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AiSettingsForm
              hasServerDefault={hasServerDefaultAi()}
              userHasKey={Boolean(settingsMap.get("aiApiKey"))}
              apiKeyPreview={maskSecret(settingsMap.get("aiApiKey") ?? "")}
              initialProvider={settingsMap.get("aiProvider") ?? "groq"}
              initialModel={settingsMap.get("aiModel") ?? ""}
              initialBaseUrl={
                settingsMap.get("aiBaseUrl") ?? "http://localhost:11434"
              }
            />
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle className="text-base">Versiones de CV</CardTitle>
                <CardDescription className="mt-1.5">
                  Cada variante de tu CV, para vincularla a oportunidades.
                </CardDescription>
              </div>
              <CVVersionDialog
                trigger={
                  <Button size="sm">
                    <Plus className="size-4" />
                    Nueva
                  </Button>
                }
              />
            </div>
          </CardHeader>
          <CardContent>
            {cvVersions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Sin versiones de CV cargadas todavía.
              </p>
            ) : (
              <ul className="divide-y">
                {cvVersions.map((cv) => (
                  <li
                    key={cv.id}
                    className="flex items-center justify-between gap-3 py-3"
                  >
                    <div className="flex items-start gap-3">
                      <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div>
                        <p className="text-sm font-medium">{cv.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {[
                            cv.fileName,
                            `creada el ${formatDate(cv.createdAt, timeZone)}`,
                            `${cv._count.opportunities} oportunidad${
                              cv._count.opportunities === 1 ? "" : "es"
                            }`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        {cv.notes ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {cv.notes}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <CvAnalyzeDialog
                        cvVersionId={cv.id}
                        label={cv.label}
                        hasContent={Boolean(cv.content?.trim())}
                      />
                      <CVVersionDialog
                        cvVersion={cv}
                        trigger={
                          <Button variant="ghost" size="icon-sm">
                            <Pencil className="size-3.5" />
                            <span className="sr-only">Editar</span>
                          </Button>
                        }
                      />
                      <ConfirmDeleteButton
                        action={deleteCVVersion.bind(null, cv.id)}
                        title="¿Eliminar esta versión de CV?"
                        description="Va a la papelera (30 días). Las oportunidades que la usaban quedan sin versión asignada hasta que la restaures."
                        successMessage="Versión de CV eliminada."
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6 h-fit">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle className="text-base">Mis datos</CardTitle>
              <CardDescription className="mt-1.5">
                Descargá una copia de todo lo tuyo (empresas, oportunidades,
                contactos, seguimientos, CVs y configuración) en un único archivo
                JSON. Es tuyo: guardalo donde quieras como respaldo.
              </CardDescription>
            </div>
            <a
              href="/api/export"
              download
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Download className="size-4" />
              Exportar a JSON
            </a>
          </div>
        </CardHeader>
      </Card>

      {/* Zona de peligro: eliminación de cuenta (Tarea 5 · Google Play) */}
      <Card className="mt-6 h-fit border-destructive/40">
        <CardHeader>
          <CardTitle className="text-base text-destructive">
            Eliminar mi cuenta
          </CardTitle>
          <CardDescription>
            Borrá tu cuenta y todos tus datos de forma permanente. Podés{" "}
            <a href="/eliminar-cuenta" className="underline underline-offset-2">
              leer cómo funciona el proceso
            </a>{" "}
            antes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DeleteAccount />
        </CardContent>
      </Card>
    </div>
  );
}
