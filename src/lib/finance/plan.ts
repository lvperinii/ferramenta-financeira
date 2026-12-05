/**
 * Planejamento mensal (puro, sem banco). Cada linha tem um valor previsto que
 * vale a partir de um mês; o realizado vem das faturas (linhas pagas no
 * cartão, pela categoria) ou é o previsto/valor digitado (linhas pagas fora).
 * Meses no formato "AAAA-MM"; valores em centavos inteiros.
 */
import { type Entry, INSTALLMENT_IN_TEXT, type MonthlyValue, valueForMonth } from "./core.ts";

export const PLAN_GROUPS = [
  { key: "fixas", label: "Despesas fixas" },
  { key: "lazer", label: "Lazer" },
  { key: "compras", label: "Compras e aquisições" },
  { key: "investimentos", label: "Investimentos" },
] as const;

export type PlanGroup = (typeof PLAN_GROUPS)[number]["key"];
export type PlanPayment = "card" | "outside";

export type PlanLine = {
  id: string;
  group: PlanGroup;
  section: string;
  name: string;
  position: number;
  payment: PlanPayment;
  /** Categoria dos gastos no cartão (obrigatória quando `payment` = "card"). */
  category: string | null;
  dueDay: number | null;
  startMonth: string;
  endMonth: string | null;
  amounts: MonthlyValue[];
  /** Realizado digitado à mão: mês -> centavos. */
  actuals: Map<string, number>;
};

export function isPlanGroup(v: string): v is PlanGroup {
  return PLAN_GROUPS.some((g) => g.key === v);
}

export function isActive(line: PlanLine, month: string): boolean {
  return line.startMonth <= month && (!line.endMonth || month <= line.endMonth);
}

export function plannedCents(line: PlanLine, month: string): number {
  return valueForMonth(line.amounts, month);
}

/** Categoria usada para os lançamentos de uma linha paga fora do cartão. */
export function outsideCategory(line: PlanLine): string {
  return line.category ?? line.name;
}

function lastDay(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Linhas pagas fora do cartão viram lançamentos do mês (como as antigas
 * contas fixas): realizado digitado, senão o previsto.
 */
export function planFixedEntries(lines: PlanLine[], months: string[]): Entry[] {
  const out: Entry[] = [];
  for (const month of months) {
    for (const l of lines) {
      if (l.payment !== "outside" || !isActive(l, month)) continue;
      const cents = l.actuals.get(month) ?? plannedCents(l, month);
      if (cents === 0) continue;
      const day = Math.min(l.dueDay ?? 1, lastDay(month));
      out.push({
        id: `plan:${l.id}:${month}`,
        origin: "fixed",
        cardId: null,
        date: `${month}-${String(day).padStart(2, "0")}`,
        month,
        description: l.name,
        category: outsideCategory(l),
        cents,
        installment: null,
        totalInstallments: null,
        originDate: null,
      });
    }
  }
  return out;
}

/** Limite por categoria para os gastos no cartão: soma do previsto das linhas "card". */
export function planBudgets(lines: PlanLine[], month: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    if (l.payment !== "card" || !l.category || !isActive(l, month)) continue;
    out.set(l.category, (out.get(l.category) ?? 0) + plannedCents(l, month));
  }
  return out;
}

// ---------------------------------------------------------------- Compras do cartão -> linhas

/** Chave da transação de origem: parcelas projetadas ("<id>#p3") usam a da compra. */
export function txKeyOf(entryId: string): string {
  const i = entryId.indexOf("#p");
  return i === -1 ? entryId : entryId.slice(0, i);
}

/**
 * Estabelecimento normalizado, para reconhecer a mesma loja em meses diferentes:
 * sem acentos, maiúsculas, sem parcela ("PARC 02/10", "3/6") nem números soltos.
 */
export function merchantKey(description: string): string {
  return description
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(INSTALLMENT_IN_TEXT, " ")
    .replace(/\bPARC(ELA)?\.?\b/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !/^\d+$/.test(w))
    .join(" ")
    .slice(0, 80);
}

const tokens = (key: string) => key.split(" ").filter((w) => w.length >= 3);

/** Parecença entre duas chaves (0 a 1): palavras em comum; a primeira palavra igual pesa. */
export function merchantSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const sa = new Set(ta);
  const sb = new Set(tb);
  let common = 0;
  for (const w of sa) if (sb.has(w)) common++;
  const jaccard = common / (sa.size + sb.size - common);
  const sameFirst = ta[0] === tb[0] && ta[0].length >= 4;
  return sameFirst ? Math.max(jaccard, 0.6) : jaccard;
}

export const SUGGESTION_THRESHOLD = 0.5;

export type PlanMemory = { key: string; lineId: string };
export type PlanAssignments = { manual: Map<string, string>; memory: PlanMemory[] };

/**
 * De onde veio a linha de uma compra:
 * manual = você escolheu nesta compra; memory = mesmo estabelecimento que você já
 * escolheu; suggested = estabelecimento parecido (confira); category = linha do
 * cartão com a mesma categoria; none = fora do planejamento.
 */
export type AssignmentSource = "manual" | "memory" | "suggested" | "category" | "none";
export type Assignment = { lineId: string | null; source: AssignmentSource };

/** Linha do planejamento de cada compra do cartão no mês (por id do lançamento). */
export function assignEntries(entries: Entry[], lines: PlanLine[], month: string, assign: PlanAssignments): Map<string, Assignment> {
  const active = new Map(lines.filter((l) => isActive(l, month)).map((l) => [l.id, l]));
  const byCategory = new Map<string, string>();
  for (const l of active.values()) if (l.payment === "card" && l.category && !byCategory.has(l.category)) byCategory.set(l.category, l.id);
  const exact = new Map<string, string>();
  for (const m of assign.memory) if (active.has(m.lineId)) exact.set(m.key, m.lineId);
  const out = new Map<string, Assignment>();
  for (const e of entries) {
    if (e.month !== month || e.origin === "fixed") continue;
    const manual = assign.manual.get(txKeyOf(e.id));
    if (manual && active.has(manual)) {
      out.set(e.id, { lineId: manual, source: "manual" });
      continue;
    }
    const key = merchantKey(e.description);
    const remembered = exact.get(key);
    if (remembered) {
      out.set(e.id, { lineId: remembered, source: "memory" });
      continue;
    }
    let best: { lineId: string; score: number } | null = null;
    for (const [k, lineId] of exact) {
      const score = merchantSimilarity(key, k);
      if (score >= SUGGESTION_THRESHOLD && (!best || score > best.score)) best = { lineId, score };
    }
    if (best) {
      out.set(e.id, { lineId: best.lineId, source: "suggested" });
      continue;
    }
    const byCat = byCategory.get(e.category);
    out.set(e.id, byCat ? { lineId: byCat, source: "category" } : { lineId: null, source: "none" });
  }
  return out;
}

export type PlanRow = {
  line: PlanLine;
  plannedCents: number;
  actualCents: number;
  /** De onde veio o realizado. */
  source: "card" | "manual" | "planned";
  /** Compras do cartão ligadas a esta linha no mês. */
  purchases: number;
};

export type PlanSection = { name: string; rows: PlanRow[]; plannedCents: number; actualCents: number };

export type PlanGroupView = {
  key: PlanGroup;
  label: string;
  sections: PlanSection[];
  plannedCents: number;
  actualCents: number;
  /** Previsto do grupo sobre a renda do mês, em % com uma casa (null sem renda). */
  incomePercent: number | null;
};

export type PlanView = {
  month: string;
  incomeCents: number;
  groups: PlanGroupView[];
  plannedCents: number;
  actualCents: number;
  /** Gastos no cartão em categorias que não estão em nenhuma linha. */
  unplannedCardCents: number;
};

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : null);

export function planForMonth(
  lines: PlanLine[],
  entries: Entry[],
  month: string,
  incomeCents: number,
  assign: PlanAssignments = { manual: new Map(), memory: [] },
): PlanView {
  const active = lines.filter((l) => isActive(l, month)).sort((a, b) => a.position - b.position);
  const assigned = assignEntries(entries, lines, month, assign);
  const cardByLine = new Map<string, number>();
  const countByLine = new Map<string, number>();
  let unplannedCardCents = 0;
  for (const e of entries) {
    const a = assigned.get(e.id);
    if (!a) continue;
    if (a.lineId === null) unplannedCardCents += e.cents;
    else {
      cardByLine.set(a.lineId, (cardByLine.get(a.lineId) ?? 0) + e.cents);
      countByLine.set(a.lineId, (countByLine.get(a.lineId) ?? 0) + 1);
    }
  }

  const rowFor = (l: PlanLine): PlanRow => {
    const p = plannedCents(l, month);
    const purchases = countByLine.get(l.id) ?? 0;
    const manual = l.actuals.get(month);
    if (manual !== undefined) return { line: l, plannedCents: p, actualCents: manual, source: "manual", purchases };
    // Linha do cartão: soma das compras ligadas a ela. Linha paga fora: o previsto,
    // a não ser que compras do cartão tenham sido ligadas a ela.
    if (l.payment === "card" || purchases > 0) return { line: l, plannedCents: p, actualCents: cardByLine.get(l.id) ?? 0, source: "card", purchases };
    return { line: l, plannedCents: p, actualCents: p, source: "planned", purchases };
  };

  const groups: PlanGroupView[] = PLAN_GROUPS.map((g) => {
    const sections: PlanSection[] = [];
    for (const l of active.filter((x) => x.group === g.key)) {
      let s = sections.find((x) => x.name === l.section);
      if (!s) {
        s = { name: l.section, rows: [], plannedCents: 0, actualCents: 0 };
        sections.push(s);
      }
      const r = rowFor(l);
      s.rows.push(r);
      s.plannedCents += r.plannedCents;
      s.actualCents += r.actualCents;
    }
    const p = sections.reduce((a, s) => a + s.plannedCents, 0);
    return {
      key: g.key,
      label: g.label,
      sections,
      plannedCents: p,
      actualCents: sections.reduce((a, s) => a + s.actualCents, 0),
      incomePercent: pct(p, incomeCents),
    };
  });

  return {
    month,
    incomeCents,
    groups,
    plannedCents: groups.reduce((a, g) => a + g.plannedCents, 0),
    actualCents: groups.reduce((a, g) => a + g.actualCents, 0) + unplannedCardCents,
    unplannedCardCents,
  };
}
