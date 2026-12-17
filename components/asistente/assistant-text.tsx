import { Fragment } from "react";

// Algunos modelos (gpt-oss en Groq) responden con Markdown aunque el prompt
// pida texto plano. En vez de mostrar los asteriscos, rendereamos lo mínimo:
// **negrita**, títulos "# …" como negrita y viñetas "* " / "- " como "•".
// Solo elementos de React: nada de HTML crudo (el texto viene de la IA).

const BOLD = /\*\*(.+?)\*\*/g;

/** Texto plano sin las marcas de Markdown que rendereamos (para copiar). */
export function stripLightMarkdown(text: string) {
  return text
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s+/, "").replace(/^(\s*)[*-]\s+/, "$1• "))
    .join("\n")
    .replace(BOLD, "$1");
}

function inline(text: string) {
  const parts = text.split(BOLD);
  // split con grupo: los índices impares son el contenido en negrita.
  return parts.map((part, i) =>
    i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>
  );
}

export function AssistantText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((raw, i) => {
        const heading = raw.match(/^#{1,6}\s+(.*)$/);
        const line = heading ? heading[1] : raw.replace(/^(\s*)[*-]\s+/, "$1• ");
        return (
          <Fragment key={i}>
            {heading ? <strong>{inline(line)}</strong> : inline(line)}
            {i < lines.length - 1 ? "\n" : null}
          </Fragment>
        );
      })}
    </>
  );
}
