/**
 * Planejamento mensal (puro, sem banco). Cada linha tem um valor previsto que
 * vale a partir de um mês; o realizado vem das faturas (linhas pagas no
 * cartão, pela categoria) ou é o previsto/valor digitado (linhas pagas fora).
 * Meses no formato "AAAA-MM"; valores em centavos inteiros.
 */
import { type Entry, type MonthlyValue, valueForMonth } from "./core.ts";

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

export type PlanRow = {
  line: PlanLine;
  plannedCents: number;
  actualCents: number;
  /** De onde veio o realizado. */
  source: "card" | "manual" | "planned";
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

export function planForMonth(lines: PlanLine[], entries: Entry[], month: string, incomeCents: number): PlanView {
  const active = lines.filter((l) => isActive(l, month)).sort((a, b) => a.position - b.position);
  const cardByCategory = new Map<string, number>();
  for (const e of entries) {
    if (e.month !== month || e.origin === "fixed") continue;
    cardByCategory.set(e.category, (cardByCategory.get(e.category) ?? 0) + e.cents);
  }
  const planned = new Set(active.filter((l) => l.payment === "card" && l.category).map((l) => l.category as string));

  const rowFor = (l: PlanLine): PlanRow => {
    const p = plannedCents(l, month);
    const manual = l.actuals.get(month);
    if (manual !== undefined) return { line: l, plannedCents: p, actualCents: manual, source: "manual" };
    if (l.payment === "card") return { line: l, plannedCents: p, actualCents: l.category ? (cardByCategory.get(l.category) ?? 0) : 0, source: "card" };
    return { line: l, plannedCents: p, actualCents: p, source: "planned" };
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

  let unplannedCardCents = 0;
  for (const [cat, cents] of cardByCategory) if (!planned.has(cat)) unplannedCardCents += cents;

  return {
    month,
    incomeCents,
    groups,
    plannedCents: groups.reduce((a, g) => a + g.plannedCents, 0),
    actualCents: groups.reduce((a, g) => a + g.actualCents, 0) + unplannedCardCents,
    unplannedCardCents,
  };
}
