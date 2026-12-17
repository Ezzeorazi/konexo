"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  MessageCircle,
  X,
  Send,
  Copy,
  Sparkles,
  Paperclip,
  Download,
  Mic,
  SquarePen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  confirmAssistantDeletion,
  sendChatMessage,
  undoAssistantDeletion,
} from "@/app/(app)/asistente/actions";
import {
  ChangesList,
  DeletionCard,
  proposalNotes,
  type ProposalState,
  type UiMessage,
} from "@/components/asistente/assistant-actions";
import { AssistantText, stripLightMarkdown } from "@/components/asistente/assistant-text";
import { sendMockInterviewMessage } from "@/app/(app)/oportunidades/interview-actions";
import {
  MOCK_INTERVIEW_EVENT,
  type MockInterviewTarget,
} from "@/lib/mock-interview-event";
import {
  importFromExcel,
  type ImportSummary,
} from "@/app/(app)/asistente/import-actions";
import type { ChatMessage } from "@/lib/ai";

// La conversación se persiste en sessionStorage para que sobreviva a refrescos
// de datos (router.refresh) y a la navegación entre páginas: el chat vive en el
// layout y, sin esto, cualquier remonte borraría los mensajes.
const STORAGE_KEY = "konexo-chat-v1";

type Persisted = {
  open: boolean;
  messages: UiMessage[];
  /** Simulacro de entrevista en curso (null = chat normal). */
  mock: MockInterviewTarget | null;
  /** La conversación normal, guardada mientras dura el simulacro. */
  stash: UiMessage[];
};

const EMPTY: Persisted = { open: false, messages: [], mock: null, stash: [] };

function loadPersisted(): Persisted {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const data = JSON.parse(raw) as Partial<Persisted>;
    return {
      open: Boolean(data.open),
      messages: Array.isArray(data.messages) ? data.messages : [],
      mock:
        data.mock && typeof data.mock.opportunityId === "string" ? data.mock : null,
      stash: Array.isArray(data.stash) ? data.stash : [],
    };
  } catch {
    return EMPTY;
  }
}

function persist(state: Persisted) {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // sin storage (modo privado, cuota): el chat sigue andando, sin persistir.
  }
}

function summaryToText(s: ImportSummary): string {
  const lines = [
    `Listo, importé tu Excel en el modo ${s.trackLabel}:`,
    `• Empresas: ${s.empresasCreadas} nuevas${
      s.empresasDuplicadas ? `, ${s.empresasDuplicadas} ya existían` : ""
    }`,
    `• Contactos: ${s.contactosCreados} nuevos${
      s.contactosDuplicados ? `, ${s.contactosDuplicados} ya existían` : ""
    }`,
  ];
  if (s.contactosLinkeados || s.contactosSinEmpresa) {
    lines.push(
      `• Vínculos: ${s.contactosLinkeados} linkeados a su empresa${
        s.contactosSinEmpresa ? `, ${s.contactosSinEmpresa} sin empresa` : ""
      }`
    );
  }
  if (s.warnings.length) {
    lines.push("", "Avisos:");
    for (const w of s.warnings.slice(0, 8)) lines.push(`• ${w}`);
    if (s.warnings.length > 8)
      lines.push(`• …y ${s.warnings.length - 8} aviso(s) más`);
  }
  return lines.join("\n");
}

const SUGGESTIONS = [
  "Ponme al día: ¿cómo vienen mis proyectos y qué está trabado?",
  "¿En qué me conviene enfocarme esta semana?",
  "Resumime el estado de mi proyecto más importante",
  "Redactame un mensaje de follow-up para un cliente",
];

export function ChatWidget() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState("");
  const [pending, startTransition] = useTransition();
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Espejos del estado para leer el valor más fresco dentro de callbacks async
  // y persistir de forma sincrónica antes de cualquier refresh/remonte.
  const [mock, setMock] = useState<MockInterviewTarget | null>(null);
  const openRef = useRef(open);
  const messagesRef = useRef(messages);
  const mockRef = useRef(mock);
  const stashRef = useRef<UiMessage[]>([]);
  // Mantenemos los espejos sincronizados tras cada commit (no durante el render).
  useEffect(() => {
    openRef.current = open;
    messagesRef.current = messages;
    mockRef.current = mock;
  });

  function persistNow() {
    persist({
      open: openRef.current,
      messages: messagesRef.current,
      mock: mockRef.current,
      stash: stashRef.current,
    });
  }

  // Restaurar conversación al montar (después de hidratar, para no romper SSR).
  // Leer sessionStorage en el initializer del useState provocaría desajuste de
  // hidratación (el server no tiene window); hacerlo en un effect de montaje es
  // el patrón correcto para estado que solo existe en el cliente.
  useEffect(() => {
    const p = loadPersisted();
    if (!p.messages.length && !p.open && !p.mock) return;
    stashRef.current = p.stash;
    mockRef.current = p.mock;
    /* eslint-disable react-hooks/set-state-in-effect */
    setMessages(p.messages);
    setOpen(p.open);
    setMock(p.mock);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // Actualiza mensajes y persiste sincrónicamente (sobrevive a router.refresh).
  function saveMessages(next: UiMessage[]) {
    messagesRef.current = next;
    persistNow();
    setMessages(next);
  }
  function changeOpen(value: boolean) {
    openRef.current = value;
    persistNow();
    setOpen(value);
  }

  // ===== Simulacro de entrevista: un modo del chat, no otra superficie =====
  function askInterviewer(target: MockInterviewTarget, history: ChatMessage[]) {
    startTransition(async () => {
      const result = await sendMockInterviewMessage(
        target.opportunityId,
        target.stage,
        history
      );
      if (mockRef.current?.opportunityId !== target.opportunityId) return; // salió
      if (result.ok) {
        saveMessages([...history, { role: "assistant", content: result.text }]);
      } else {
        toast.error(result.error, { duration: 10000 });
        if (history.length) {
          // Devolvemos la respuesta al input para no perderla.
          const last = history[history.length - 1];
          saveMessages(history.slice(0, -1));
          setInput(last.content);
        }
      }
    });
  }

  function startMock(target: MockInterviewTarget) {
    // Guardamos la charla normal para devolverla al salir del simulacro.
    if (!mockRef.current) stashRef.current = messagesRef.current;
    mockRef.current = target;
    openRef.current = true;
    setMock(target);
    setOpen(true);
    setInput("");
    saveMessages([]);
    askInterviewer(target, []);
  }

  function exitMock() {
    const restored = stashRef.current;
    stashRef.current = [];
    mockRef.current = null;
    setMock(null);
    setInput("");
    saveMessages(restored);
  }

  useEffect(() => {
    function onStart(e: Event) {
      const detail = (e as CustomEvent<MockInterviewTarget>).detail;
      if (detail?.opportunityId) startMock(detail);
    }
    window.addEventListener(MOCK_INTERVIEW_EVENT, onStart);
    return () => window.removeEventListener(MOCK_INTERVIEW_EVENT, onStart);
  });

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // permite volver a elegir el mismo archivo
    if (!file || pending) return;
    const fd = new FormData();
    fd.set("file", file);
    saveMessages([
      ...messagesRef.current,
      { role: "user", content: `📎 ${file.name}` },
    ]);
    startTransition(async () => {
      const res = await importFromExcel(fd);
      if (res.ok) {
        saveMessages([
          ...messagesRef.current,
          { role: "assistant", content: summaryToText(res.summary) },
        ]);
        toast.success("¡Importación lista! Empresas y contactos cargados.");
        // Refrescamos los datos del server SIN perder el chat (ya persistido).
        router.refresh();
      } else {
        toast.error(res.error, { duration: 10000 });
        saveMessages([
          ...messagesRef.current,
          {
            role: "assistant",
            content: `No pude importar el Excel: ${res.error}`,
          },
        ]);
      }
    });
  }

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, pending, open]);

  function send(text: string) {
    const content = text.trim();
    if (!content || pending) return;
    const prev = messagesRef.current;
    const next: UiMessage[] = [...prev, { role: "user", content }];
    saveMessages(next);
    setInput("");
    if (mockRef.current) {
      askInterviewer(mockRef.current, next);
      return;
    }
    startTransition(async () => {
      // Al servidor solo va texto; lo que pasó con las tarjetas de borrado va
      // como nota para que la IA sepa si el usuario confirmó o canceló.
      const result = await sendChatMessage(
        next.map((m) => ({ role: m.role, content: m.content + proposalNotes(m) }))
      );
      if (result.ok) {
        saveMessages([
          ...next,
          {
            role: "assistant",
            content: result.text,
            ...(result.changes ? { changes: result.changes } : {}),
            ...(result.proposals
              ? { proposals: result.proposals.map((p) => ({ ...p, status: "pending" as const })) }
              : {}),
          },
        ]);
        // La IA creó o editó algo: que la página de atrás lo muestre.
        if (result.changes?.length) router.refresh();
      } else {
        toast.error(result.error, { duration: 10000 });
        // Devolvemos el texto al input para que no se pierda lo escrito.
        saveMessages(prev);
        setInput(content);
      }
    });
  }

  // Empieza de cero: la charla vieja deja de viajar en cada pedido (con Groq
  // gratis, una conversación larga termina pasando el tope de tokens).
  function newConversation() {
    saveMessages([]);
    setInput("");
  }

  // ===== Tarjetas de borrado propuestas por la IA =====
  function updateProposal(msgIndex: number, pIndex: number, patch: Partial<ProposalState>) {
    const next = messagesRef.current.map((m, i) =>
      i === msgIndex && m.proposals
        ? { ...m, proposals: m.proposals.map((p, j) => (j === pIndex ? { ...p, ...patch } : p)) }
        : m
    );
    saveMessages(next);
  }

  async function confirmProposal(msgIndex: number, pIndex: number, p: ProposalState) {
    const res = await confirmAssistantDeletion({
      entidad: p.entidad,
      ids: p.items.map((it) => it.id),
    });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    updateProposal(msgIndex, pIndex, {
      status: "done",
      deleted: res.deleted,
      failed: res.failed,
      trashIds: res.trashIds,
    });
    toast.success(`${res.deleted} movidos a la Papelera.`);
    router.refresh();
  }

  async function undoProposal(msgIndex: number, pIndex: number, p: ProposalState) {
    const res = await undoAssistantDeletion(p.trashIds ?? []);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    updateProposal(msgIndex, pIndex, { status: "undone" });
    if (res.errors.length) toast.error(res.errors[0]);
    else toast.success(`Restaurados ${res.restored}.`);
    router.refresh();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  }

  async function handleCopy(text: string) {
    await navigator.clipboard.writeText(text);
    toast.success("Copiado.");
  }

  if (!open) {
    return (
      <Button
        size="icon-lg"
        className="fixed right-5 bottom-5 z-40 size-12 rounded-full shadow-lg"
        onClick={() => changeOpen(true)}
      >
        <MessageCircle className="size-5" />
        <span className="sr-only">Abrir asistente</span>
      </Button>
    );
  }

  return (
    <div className="fixed right-5 bottom-5 z-40 flex h-[min(34rem,calc(100vh-3rem))] w-[min(24rem,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-xl bg-popover shadow-xl ring-1 ring-foreground/10">
      <div className="flex items-center justify-between border-b px-4 py-3">
        {mock ? (
          <div className="flex min-w-0 items-center gap-2">
            <Mic className="size-4 shrink-0 text-alarm" />
            <div className="min-w-0">
              <p className="text-sm font-medium">Simulacro · {mock.stageLabel}</p>
              <p className="truncate text-xs text-muted-foreground">{mock.title}</p>
            </div>
            <Button
              variant="outline"
              size="xs"
              className="ml-1 shrink-0"
              onClick={exitMock}
              disabled={pending}
            >
              Salir
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <p className="text-sm font-medium">Asistente</p>
          </div>
        )}
        <div className="flex items-center gap-1">
          {!mock && messages.length > 0 ? (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={newConversation}
              disabled={pending}
              title="Nueva conversación"
            >
              <SquarePen className="size-4" />
              <span className="sr-only">Nueva conversación</span>
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" onClick={() => changeOpen(false)}>
            <X className="size-4" />
            <span className="sr-only">Cerrar</span>
          </Button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
        {mock && messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            El entrevistador se está preparando… Respondé como en una entrevista
            real: después de cada respuesta te da una devolución.
          </p>
        ) : messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Conozco tus proyectos y contactos. Te ayudo a gestionar: resúmenes,
              ponerte al día, próximos pasos y prioridades. Y si lo pedís, también
              redacto mensajes.
            </p>
            <div className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
              <p className="mb-2 font-medium text-foreground">
                Importar empresas y contactos
              </p>
              <p className="mb-2">
                Descargá la plantilla, completala y subila con el clip 📎. Se
                cargan en el modo activo.
              </p>
              <a
                href="/api/plantilla"
                className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium text-foreground transition-colors hover:bg-accent"
              >
                <Download className="size-3.5" />
                Descargar plantilla Excel
              </a>
            </div>
            <div className="space-y-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  className="block w-full rounded-lg border px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, i) =>
            m.role === "user" ? (
              <div key={i} className="flex justify-end">
                <p className="max-w-[85%] rounded-lg bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
                  {m.content}
                </p>
              </div>
            ) : (
              <div key={i} className="group space-y-1">
                <p className="max-w-[92%] rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
                  <AssistantText text={m.content} />
                </p>
                {m.changes?.length ? <ChangesList changes={m.changes} /> : null}
                {m.proposals?.map((p, j) => (
                  <DeletionCard
                    key={j}
                    proposal={p}
                    onConfirm={() => confirmProposal(i, j, p)}
                    onCancel={() => updateProposal(i, j, { status: "cancelled" })}
                    onUndo={() => undoProposal(i, j, p)}
                  />
                ))}
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={() => handleCopy(stripLightMarkdown(m.content))}
                >
                  <Copy className="size-3" />
                  Copiar
                </Button>
              </div>
            )
          )
        )}
        {pending ? (
          <p className="text-xs text-muted-foreground">
            {mock ? "El entrevistador escucha..." : "Pensando..."}
          </p>
        ) : null}
      </div>

      <form
        className="flex items-end gap-2 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx"
          className="hidden"
          onChange={onPickFile}
        />
        {mock ? null : (
          <Button
            type="button"
            size="icon"
            variant="outline"
            disabled={pending}
            onClick={() => fileInputRef.current?.click()}
            title="Importar empresas y contactos desde Excel"
          >
            <Paperclip className="size-4" />
            <span className="sr-only">Adjuntar Excel</span>
          </Button>
        )}
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          placeholder={mock ? "Tu respuesta..." : "Escribí tu consulta..."}
          className="max-h-28 min-h-9 flex-1 overflow-y-auto py-1.5"
        />
        <Button type="submit" size="icon" disabled={pending || !input.trim()}>
          <Send className="size-4" />
          <span className="sr-only">Enviar</span>
        </Button>
      </form>
    </div>
  );
}
