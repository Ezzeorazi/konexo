import { describe, it, expect } from "vitest";
import { parseJobUrl, resolveSource, isSource } from "@/lib/sources";

describe("parseJobUrl — Indeed", () => {
  it("viewjob con jk, en dominios por país", () => {
    for (const u of [
      "https://mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80&from=myjobs",
      "https://www.indeed.com/viewjob?jk=3F2A1B4C5D6E7F80",
      "indeed.com.mx/rc/clk?jk=3f2a1b4c5d6e7f80&fccid=abc",
    ]) {
      expect(parseJobUrl(u)).toEqual({ source: "indeed", externalId: "3f2a1b4c5d6e7f80" });
    }
  });

  it("una búsqueda con vjk también sirve", () => {
    expect(
      parseJobUrl("https://mx.indeed.com/jobs?q=marketing&l=Cancun&vjk=0011aabbccddeeff")
    ).toEqual({ source: "indeed", externalId: "0011aabbccddeeff" });
  });

  it("dominio de Indeed sin id: origen sí, id no", () => {
    expect(parseJobUrl("https://mx.indeed.com/jobs?q=marketing")).toEqual({
      source: "indeed",
      externalId: null,
    });
  });
});

describe("parseJobUrl — LinkedIn", () => {
  it("/jobs/view/<id>, con slug y con currentJobId", () => {
    for (const u of [
      "https://www.linkedin.com/jobs/view/4012345678/",
      "https://mx.linkedin.com/jobs/view/marketing-manager-at-acme-4012345678?trk=x",
      "https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4012345678",
    ]) {
      expect(parseJobUrl(u)).toEqual({ source: "linkedin", externalId: "4012345678" });
    }
  });

  it("un perfil de LinkedIn no tiene id de aviso", () => {
    expect(parseJobUrl("linkedin.com/in/alguien")).toEqual({
      source: "linkedin",
      externalId: null,
    });
  });
});

describe("parseJobUrl — Upwork", () => {
  it("el token ~0… en las distintas rutas", () => {
    for (const u of [
      "https://www.upwork.com/jobs/~021234567890abcdef",
      "https://www.upwork.com/freelance-jobs/apply/Spanish-speakers_~021234567890ABCDEF/",
      "https://www.upwork.com/nx/proposals/job/~021234567890abcdef/apply/",
    ]) {
      expect(parseJobUrl(u)).toEqual({ source: "upwork", externalId: "021234567890abcdef" });
    }
  });
});

describe("parseJobUrl — otros", () => {
  it("dominios desconocidos, vacío o basura → null", () => {
    expect(parseJobUrl("https://acme.com/careers/123")).toBeNull();
    expect(parseJobUrl("https://notindeed.example.com/viewjob?jk=3f2a1b4c5d6e7f80")).toBeNull();
    expect(parseJobUrl("https://evil-upwork.com/jobs/~021234567890")).toBeNull();
    expect(parseJobUrl("")).toBeNull();
    expect(parseJobUrl(null)).toBeNull();
    expect(parseJobUrl("::::")).toBeNull();
  });
});

describe("resolveSource", () => {
  it("si el link es de una plataforma conocida, manda el link", () => {
    expect(
      resolveSource("referral", "https://mx.indeed.com/viewjob?jk=3f2a1b4c5d6e7f80")
    ).toEqual({ source: "indeed", externalId: "3f2a1b4c5d6e7f80" });
  });

  it("sin link reconocible, queda el origen elegido y sin id", () => {
    expect(resolveSource("referral", "https://acme.com")).toEqual({
      source: "referral",
      externalId: null,
    });
    expect(resolveSource("", "")).toEqual({ source: null, externalId: null });
    expect(resolveSource("inventado", "")).toEqual({ source: null, externalId: null });
  });

  it("isSource valida la lista cerrada", () => {
    expect(isSource("indeed")).toBe(true);
    expect(isSource("Indeed")).toBe(false);
  });
});
