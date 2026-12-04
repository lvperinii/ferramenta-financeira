import "server-only";
import { createDecipheriv, createHash } from "node:crypto";
import * as CFB from "cfb";
import { strFromU8, unzipSync } from "fflate";
import { ImportError } from "./parse";

/*
 * Extração do conteúdo dos arquivos, só em memória: nada é gravado em disco
 * nem registrado em log (nem o arquivo, nem a senha).
 */

// ---------------------------------------------------------------- PDF

/*
 * O pdf.js instala "polyfills" globais ao abrir um documento (por exemplo,
 * Uint8Array.fromBase64 sem suporte ao alfabeto base64url). O Auth.js (jose)
 * usa essas funções para ler o cookie de sessão: sem o cuidado abaixo, depois
 * de importar um PDF o servidor passava a recusar todas as sessões. Por isso
 * guardamos o estado desses objetos antes e o restauramos depois da leitura.
 */
const GUARDED: object[] = [globalThis, Uint8Array, Uint8Array.prototype, Promise, Array, Array.prototype, Map, Object, String.prototype, Math];

type Snapshot = Map<object, Map<PropertyKey, PropertyDescriptor>>;

function snapshotGlobals(): Snapshot {
  return new Map(GUARDED.map((o) => [o, new Map(Reflect.ownKeys(o).map((k) => [k, Object.getOwnPropertyDescriptor(o, k)!]))]));
}

function sameDescriptor(a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined): boolean {
  return !!a && !!b && a.value === b.value && a.get === b.get && a.set === b.set;
}

/** O que mudou de `before` para agora (o que o pdf.js instalou). */
function diffGlobals(before: Snapshot): Snapshot {
  const diff: Snapshot = new Map();
  for (const [o, props] of before) {
    const changed = new Map<PropertyKey, PropertyDescriptor>();
    for (const k of Reflect.ownKeys(o)) {
      const now = Object.getOwnPropertyDescriptor(o, k)!;
      if (!sameDescriptor(props.get(k), now)) changed.set(k, now);
    }
    if (changed.size) diff.set(o, changed);
  }
  return diff;
}

/** Deixa os objetos exatamente como em `snap` (remove o que foi acrescentado). */
function restoreGlobals(snap: Snapshot): void {
  for (const [o, before] of snap) {
    for (const k of Reflect.ownKeys(o)) if (!before.has(k)) Reflect.deleteProperty(o, k);
    for (const [k, d] of before) {
      if (!sameDescriptor(Object.getOwnPropertyDescriptor(o, k), d)) {
        try {
          Object.defineProperty(o, k, d);
        } catch {
          // propriedade não configurável: não há o que restaurar
        }
      }
    }
  }
}

function applyGlobals(changes: Snapshot): void {
  for (const [o, props] of changes) {
    for (const [k, d] of props) {
      try {
        Object.defineProperty(o, k, d);
      } catch {
        // idem
      }
    }
  }
}

/** Mudanças que o pdf.js faz nos objetos globais (capturadas na 1ª leitura). */
let pdfjsGlobals: Snapshot | null = null;

/** Linhas de texto do PDF, com as células da mesma linha unidas por " | ". */
export async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const original = snapshotGlobals();
  if (pdfjsGlobals) applyGlobals(pdfjsGlobals);
  try {
    return await readPdfLines(bytes);
  } finally {
    const installed = diffGlobals(original);
    if (installed.size) pdfjsGlobals = installed;
    restoreGlobals(original);
  }
}

async function readPdfLines(bytes: Uint8Array): Promise<string[]> {
  const { getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(bytes);
  } catch {
    throw new ImportError("Não foi possível abrir o PDF. Confira se o arquivo não está corrompido ou protegido por senha.");
  }
  const out: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const { items } = await page.getTextContent();
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const y = Math.round(it.transform[5]);
      const row = rows.get(y) ?? [];
      row.push({ x: it.transform[4], s: it.str.trim() });
      rows.set(y, row);
    }
    for (const [, row] of [...rows].sort((a, b) => b[0] - a[0])) {
      out.push(row.sort((a, b) => a.x - b.x).map((r) => r.s).join(" | "));
    }
  }
  return out;
}

// ---------------------------------------------------------------- Excel com senha (ECMA-376 "agile")

const HASHES: Record<string, string> = { SHA1: "sha1", "SHA-1": "sha1", SHA256: "sha256", SHA384: "sha384", SHA512: "sha512" };

function hasher(name: string) {
  const algo = HASHES[name.toUpperCase()];
  if (!algo) throw new ImportError("Criptografia do arquivo Excel não suportada.");
  return (...parts: Buffer[]): Buffer => {
    const h = createHash(algo);
    for (const p of parts) h.update(p);
    return h.digest();
  };
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b;
}

function fit(buf: Buffer, size: number, padByte: number): Buffer {
  if (buf.length >= size) return buf.subarray(0, size);
  return Buffer.concat([buf, Buffer.alloc(size - buf.length, padByte)]);
}

function attr(xml: string, tag: string, name: string): string {
  const el = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>`).exec(xml)?.[0] ?? "";
  const v = new RegExp(`\\b${name}="([^"]*)"`).exec(el)?.[1];
  if (v === undefined) throw new ImportError("Criptografia do arquivo Excel não suportada.");
  return v;
}

function aesCbc(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const d = createDecipheriv(`aes-${key.length * 8}-cbc`, key, iv);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(data), d.final()]);
}

/** Descriptografa um .xlsx protegido por senha (padrão "agile" do Office). */
function decryptAgile(file: Buffer, password: string): Buffer {
  const cfb = CFB.read(file, { type: "buffer" });
  const info = CFB.find(cfb, "EncryptionInfo")?.content;
  const pkg = CFB.find(cfb, "EncryptedPackage")?.content;
  if (!info || !pkg) throw new ImportError("O arquivo Excel está protegido de um jeito que o app ainda não lê.");
  const infoBuf = Buffer.from(info as Uint8Array);
  if (infoBuf.readUInt16LE(0) !== 4 || infoBuf.readUInt16LE(2) !== 4) {
    throw new ImportError("Criptografia do arquivo Excel não suportada (só a padrão dos Office recentes).");
  }
  const xml = infoBuf.subarray(8).toString("utf8");
  if (attr(xml, "keyData", "cipherAlgorithm") !== "AES" || attr(xml, "encryptedKey", "cipherAlgorithm") !== "AES") {
    throw new ImportError("Criptografia do arquivo Excel não suportada.");
  }
  // O padrão permite SHA-1 a SHA-512 e AES-128 a 256 (o C6 usa SHA-1 + AES-128).
  const keyHash = hasher(attr(xml, "keyData", "hashAlgorithm"));
  const pwHash = hasher(attr(xml, "encryptedKey", "hashAlgorithm"));
  const keyBytes = Number(attr(xml, "keyData", "keyBits")) / 8;
  const blockSize = Number(attr(xml, "keyData", "blockSize"));
  const keySalt = Buffer.from(attr(xml, "keyData", "saltValue"), "base64");
  const spin = Number(attr(xml, "encryptedKey", "spinCount"));
  const pwSalt = Buffer.from(attr(xml, "encryptedKey", "saltValue"), "base64");
  const encKey = Buffer.from(attr(xml, "encryptedKey", "encryptedKeyValue"), "base64");
  const pwKeyBytes = Number(attr(xml, "encryptedKey", "keyBits")) / 8;

  let h = pwHash(pwSalt, Buffer.from(password, "utf16le"));
  for (let i = 0; i < spin; i++) h = pwHash(u32(i), h);
  const blockKey = Buffer.from([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);
  const derived = fit(pwHash(h, blockKey), pwKeyBytes, 0x36);
  const secret = aesCbc(derived, pwSalt.subarray(0, 16), encKey).subarray(0, keyBytes);

  const data = Buffer.from(pkg as Uint8Array);
  const size = Number(data.readBigUInt64LE(0));
  const body = data.subarray(8);
  const parts: Buffer[] = [];
  for (let i = 0, off = 0; off < body.length; i++, off += 4096) {
    const iv = fit(keyHash(keySalt, u32(i)), blockSize, 0x36);
    parts.push(aesCbc(secret, iv, body.subarray(off, Math.min(off + 4096, body.length))));
  }
  const out = Buffer.concat(parts).subarray(0, size);
  if (out[0] !== 0x50 || out[1] !== 0x4b) throw new ImportError("Senha incorreta para o arquivo Excel.");
  return out;
}

// ---------------------------------------------------------------- Leitura da planilha

type Cell = string | number | null;

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  return [...letters].reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
}

/** Primeira aba do .xlsx: nome e células (texto ou número). */
function readFirstSheet(xlsx: Buffer): { name: string; cells: Cell[][] } {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(xlsx));
  } catch {
    throw new ImportError("Não foi possível abrir o arquivo Excel.");
  }
  const wb = files["xl/workbook.xml"] ? strFromU8(files["xl/workbook.xml"]) : "";
  const name = decodeXml(/<sheet\b[^>]*\bname="([^"]*)"/.exec(wb)?.[1] ?? "");
  const rels = files["xl/_rels/workbook.xml.rels"] ? strFromU8(files["xl/_rels/workbook.xml.rels"]) : "";
  const rid = /<sheet\b[^>]*\br:id="([^"]*)"/.exec(wb)?.[1];
  const target = rid ? new RegExp(`Id="${rid}"[^>]*Target="([^"]*)"`).exec(rels)?.[1] : undefined;
  const sheetPath = target ? `xl/${target.replace(/^\/?xl\//, "")}` : "xl/worksheets/sheet1.xml";
  const sheetXml = files[sheetPath] ? strFromU8(files[sheetPath]) : "";
  if (!sheetXml) throw new ImportError("A planilha está vazia ou num formato inesperado.");

  const shared: string[] = [];
  if (files["xl/sharedStrings.xml"]) {
    for (const si of strFromU8(files["xl/sharedStrings.xml"]).match(/<si>[\s\S]*?<\/si>/g) ?? []) {
      shared.push(decodeXml((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")));
    }
  }

  const cells: Cell[][] = [];
  for (const row of sheetXml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
    const out: Cell[] = [];
    for (const c of row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
      const ref = /\br="([A-Z]+\d+)"/.exec(c)?.[1] ?? "";
      const type = /\bt="([^"]+)"/.exec(c)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
      let value: Cell = null;
      if (type === "s" && v !== undefined) value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = decodeXml((c.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join(""));
      else if (type === "str" && v !== undefined) value = decodeXml(v);
      else if (v !== undefined) value = Number(v);
      out[colIndex(ref)] = value;
    }
    cells.push(Array.from({ length: out.length }, (_, i) => out[i] ?? null));
  }
  return { name, cells };
}

/** Lê um .xlsx, com ou sem senha. */
export function xlsxFirstSheet(bytes: Buffer, password: string | null): { name: string; cells: Cell[][] } {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) return readFirstSheet(bytes);
  if (!password) throw new ImportError("Este arquivo Excel tem senha. Informe a senha para importar.");
  return readFirstSheet(decryptAgile(bytes, password));
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
