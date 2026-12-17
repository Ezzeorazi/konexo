import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantText, stripLightMarkdown } from "@/components/asistente/assistant-text";

// gpt-oss responde con Markdown aunque se le pida texto plano: el chat
// rendera lo mínimo en vez de mostrar los asteriscos.

const html = (text: string) => renderToStaticMarkup(createElement(AssistantText, { text }));

describe("AssistantText", () => {
  it("**negrita** se ve en negrita", () => {
    expect(html("1. **Empresas → Lista** (o buscá)")).toBe(
      "1. <strong>Empresas → Lista</strong> (o buscá)"
    );
  });

  it("títulos y viñetas", () => {
    expect(html("### Resumen\n* uno\n- dos")).toBe("<strong>Resumen</strong>\n• uno\n• dos");
  });

  it("no interpreta HTML que venga en el texto", () => {
    expect(html("<img src=x onerror=alert(1)> **ok**")).toBe(
      "&lt;img src=x onerror=alert(1)&gt; <strong>ok</strong>"
    );
  });

  it("al copiar se quitan las marcas", () => {
    expect(stripLightMarkdown("## Hola\n* **uno**\n- dos")).toBe("Hola\n• uno\n• dos");
  });
});
