/**
 * Leitura de faturas fechadas enviadas por arquivo (cartões sem Open Finance).
 * Módulo PURO: recebe linhas de texto (PDF) ou células (planilha) já extraídas
 * e devolve a fatura normalizada. Testado com dados fictícios.
 *
 * Convenção dos valores: `cents` positivo = gasto; negativo = crédito
 * (pagamento de fatura, estorno).
 */

export type ImportedRow = {
  /** Data original da compra, "AAAA-MM-DD". */
  purchaseDate: string;
  description: string;
  cents: number;
  installment: number | null;
  totalInstallments: number | null;
  /** Final do cartão (titular ou adicional), quando a fatura informa. */
  cardFinal: string | null;
  /** Categoria que o banco enviou, quando houver. */
  bankCategory: string | null;
};

export type ParsedBill = {
  issuer: "c6" | "mercadopago";
  dueDate: string;
  closingDate: string | null;
  /** Total a pagar informado pelo banco (se o arquivo trouxer). */
  totalCents: number | null;
  rows: ImportedRow[];
  /** Avisos de leitura para mostrar na tela (nunca contêm valores de terceiros). */
  warnings: string[];
};

export class ImportError extends Error {}

/** "1.234,56" ou "-1.234,56" -> centavos. */
export function brlToCents(text: string): number {
  const t = text.replace(/R\$\s*/i, "").replace(/\s/g, "");
  const m = /^(-)?(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/.exec(t);
  if (!m) throw new ImportError(`Valor em formato inesperado: ${text}`);
  const cents = Number(m[2].replace(/\./g, "")) * 100 + Number(m[3]);
  return m[1] ? -cents : cents;
}

/** "dd/mm/aaaa" -> "aaaa-mm-dd" */
export function dmyToIso(text: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!m) throw new ImportError(`Data em formato inesperado: ${text}`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/**
 * "dd/mm" sem ano: a compra é sempre anterior ao vencimento, então usa o ano do
 * vencimento e volta um ano se a data cair depois dele.
 */
export function ddmmBefore(ddmm: string, dueIso: string): string {
  const m = /^(\d{2})\/(\d{2})$/.exec(ddmm.trim());
  if (!m) throw new ImportError(`Data em formato inesperado: ${ddmm}`);
  const year = Number(dueIso.slice(0, 4));
  const candidate = `${year}-${m[2]}-${m[1]}`;
  return candidate > dueIso ? `${year - 1}-${m[2]}-${m[1]}` : candidate;
}

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, "março": 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

function pad(n: number) {
  return String(n).padStart(2, "0");
}

// ---------------------------------------------------------------- Mercado Pago (PDF)

/**
 * Fatura do Mercado Pago em PDF, já convertida em linhas de texto (células da
 * mesma linha separadas por " | "). Lê vencimento, fechamento, total e os
 * lançamentos de cada "Cartão Visa [****1234]". Lançamentos da seção
 * "Movimentações na fatura" (pagamentos e créditos) entram como negativos.
 */
export function parseMercadoPago(lines: string[]): ParsedBill {
  const warnings: string[] = [];
  const all = lines.map((l) => l.trim()).filter(Boolean);

  const dueLine = all.find((l) => /^Vencimento:\s*\d{2}\/\d{2}\/\d{4}/.test(l));
  const dueMatch = dueLine?.match(/(\d{2}\/\d{2}\/\d{4})/);
  if (!dueMatch) throw new ImportError("Não encontrei a data de vencimento. Confira se o arquivo é a fatura do Mercado Pago em PDF.");
  const dueDate = dmyToIso(dueMatch[1]);

  const closingLine = all.find((l) => /^Fechamento da fatura\s*\|/.test(l));
  const closingMatch = closingLine?.match(/(\d{2}\/\d{2}\/\d{4})/);
  const closingDate = closingMatch ? dmyToIso(closingMatch[1]) : null;

  // Total da fatura: primeira linha "Total | R$ x" (resumo da 1ª página).
  const totalLine = all.find((l) => /^Total\s*\|\s*R\$/.test(l));
  const totalCents = totalLine ? brlToCents(totalLine.split("|")[1]) : null;

  const rows: ImportedRow[] = [];
  let section: "credits" | "card" | null = null;
  let cardFinal: string | null = null;
  const rowRe = /^(\d{2}\/\d{2})\s*\|\s*(.+?)\s*\|\s*(?:Parcela\s+(\d+)\s+de\s+(\d+)\s*\|\s*)?(-?R\$\s*[\d.]+,\d{2})$/;

  for (const line of all) {
    if (/^Movimentações na fatura/.test(line)) {
      section = "credits";
      continue;
    }
    const card = line.match(/^Cartão .*\[\**(\d{4})\]/);
    if (card) {
      section = "card";
      cardFinal = card[1];
      continue;
    }
    if (/^Total\s*\|/.test(line) && section === "card") continue;
    const m = rowRe.exec(line);
    if (!m || !section) continue;
    const cents = brlToCents(m[5]);
    rows.push({
      purchaseDate: ddmmBefore(m[1], dueDate),
      description: m[2],
      cents: section === "credits" ? -Math.abs(cents) : cents,
      installment: m[3] ? Number(m[3]) : null,
      totalInstallments: m[4] ? Number(m[4]) : null,
      cardFinal: section === "card" ? cardFinal : null,
      bankCategory: null,
    });
  }

  if (rows.length === 0) throw new ImportError("Nenhum lançamento encontrado no PDF. O layout da fatura pode ter mudado.");
  const spent = rows.filter((r) => r.cents > 0).reduce((a, r) => a + r.cents, 0);
  if (totalCents !== null && spent !== totalCents) {
    warnings.push("A soma dos lançamentos lidos não bate com o total da fatura. Confira a prévia antes de confiar nos números.");
  }
  return { issuer: "mercadopago", dueDate, closingDate, totalCents, rows, warnings };
}

// ---------------------------------------------------------------- C6 (planilha)

type Cell = string | number | null;

function cellText(c: Cell): string {
  return c === null ? "" : String(c).trim();
}

/** Converte número de planilha (serial do Excel) ou texto "dd/mm/aaaa" em ISO. */
function cellDate(c: Cell): string {
  if (typeof c === "number") {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(c) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  return dmyToIso(cellText(c));
}

function cellCents(c: Cell): number {
  if (typeof c === "number") return Math.round(c * 100);
  const t = cellText(c);
  if (/^-?\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 100);
  return brlToCents(t);
}

/**
 * Fatura do C6 em planilha: aba com o nome do vencimento ("20 de Novembro") e
 * colunas "Data de compra | Nome no cartão | Final do Cartão | Categoria |
 * Descrição | Parcela | Valor (em US$) | Cotação (em R$) | Valor (em R$)".
 * O ano do vencimento vem da compra mais recente.
 */
export function parseC6(sheetName: string, cells: Cell[][]): ParsedBill {
  const warnings: string[] = [];
  const headerIdx = cells.findIndex((r) => r.some((c) => /^Data de compra$/i.test(cellText(c))));
  if (headerIdx < 0) throw new ImportError("Não encontrei a linha de títulos (Data de compra, Descrição, Parcela…). Confira se é a fatura do C6 em Excel.");
  const header = cells[headerIdx].map((c) => cellText(c).toLowerCase());
  const col = (re: RegExp) => header.findIndex((h) => re.test(h));
  const iDate = col(/^data de compra$/);
  const iFinal = col(/^final do cart/);
  const iCat = col(/^categoria$/);
  const iDesc = col(/^descri/);
  const iInst = col(/^parcela$/);
  const iBrl = col(/^valor \(em r\$\)$/);
  if ([iDate, iDesc, iInst, iBrl].some((i) => i < 0)) {
    throw new ImportError("A planilha não tem as colunas esperadas (Data de compra, Descrição, Parcela, Valor em R$).");
  }

  const rows: ImportedRow[] = [];
  for (const r of cells.slice(headerIdx + 1)) {
    const dateText = r[iDate];
    if (dateText === null || cellText(dateText) === "") continue;
    const inst = cellText(r[iInst] ?? null);
    const im = /^(\d+)\s*\/\s*(\d+)$/.exec(inst);
    const cat = iCat >= 0 ? cellText(r[iCat] ?? null) : "";
    rows.push({
      purchaseDate: cellDate(dateText),
      description: cellText(r[iDesc] ?? null),
      cents: cellCents(r[iBrl] ?? null),
      installment: im ? Number(im[1]) : null,
      totalInstallments: im ? Number(im[2]) : null,
      cardFinal: iFinal >= 0 ? cellText(r[iFinal] ?? null) || null : null,
      bankCategory: cat && cat !== "-" ? cat : null,
    });
  }
  if (rows.length === 0) throw new ImportError("Nenhum lançamento encontrado na planilha.");

  // Vencimento: "20 de Novembro" + ano. O vencimento é o primeiro dia/mês
  // indicado que não seja anterior à compra mais recente.
  const sm = /(\d{1,2})\s+de\s+([a-zçã]+)/i.exec(sheetName.normalize("NFC"));
  const month = sm ? MONTHS[sm[2].toLowerCase()] : undefined;
  if (!sm || !month) throw new ImportError(`Não entendi o vencimento pelo nome da aba ("${sheetName}"). Informe o vencimento manualmente.`);
  const latest = rows.reduce((m, r) => (r.purchaseDate > m ? r.purchaseDate : m), rows[0].purchaseDate);
  let year = Number(latest.slice(0, 4));
  let dueDate = `${year}-${pad(month)}-${pad(Number(sm[1]))}`;
  if (dueDate < latest) {
    year += 1;
    dueDate = `${year}-${pad(month)}-${pad(Number(sm[1]))}`;
  }

  const totalCents = rows.filter((r) => r.cents > 0).reduce((a, r) => a + r.cents, 0);
  return { issuer: "c6", dueDate, closingDate: null, totalCents, rows, warnings };
}

// ---------------------------------------------------------------- Anti-duplicação

function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
}

/**
 * Chave de cada lançamento importado. A mesma compra na mesma parcela gera a
 * mesma chave, mesmo vinda de outro arquivo (fatura baixada de novo); a parcela
 * seguinte, no mês seguinte, gera outra. `occurrence` diferencia lançamentos
 * idênticos dentro da mesma fatura (duas compras iguais no mesmo dia).
 */
export function rowKeyParts(cardId: string, r: ImportedRow, occurrence: number): string {
  return [cardId, r.purchaseDate, norm(r.description), r.cents, r.installment ?? 0, r.totalInstallments ?? 0, r.cardFinal ?? "", occurrence].join("|");
}

/** Numera repetições idênticas dentro da mesma fatura (0, 1, 2…). */
export function withOccurrences(cardId: string, rows: ImportedRow[]): { row: ImportedRow; key: string }[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = rowKeyParts(cardId, row, 0);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { row, key: rowKeyParts(cardId, row, n) };
  });
}
