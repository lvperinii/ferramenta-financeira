/**
 * Regras de orçamento por fatura de cartão. Módulo PURO: sem banco, sem rede,
 * só importa módulos puros — testado com `node --test` (tests/finance-core.test.ts).
 *
 * Conceito central: a COMPETÊNCIA de um gasto é o mês em que a fatura que o
 * contém VENCE (o mês em que o dinheiro sai). Compra em 22/11 num cartão que
 * fecha dia 25 e vence dia 5 entra na fatura de 05/12 -> competência "2026-12".
 *
 * Dinheiro: sempre em CENTAVOS inteiros (`number` inteiro, nunca fração),
 * convertido de/para as strings `numeric(14,2)` do banco por parseCents/centsToMoney.
 * Datas: strings "AAAA-MM-DD"; competências: "AAAA-MM".
 */

import { translateCategory } from "./categories-pt.ts";

// ---------------------------------------------------------------- Dinheiro

/** "-1234.5" -> -123450. Faz a conversão por texto, sem ponto flutuante. */
export function parseCents(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const match = /^\s*(-)?(\d+)(?:\.(\d{1,2})\d*)?\s*$/.exec(value);
  if (!match) throw new Error(`Valor monetário inválido: ${value}`);
  const [, minus, int, frac = ""] = match;
  const cents = Number(int) * 100 + Number(frac.padEnd(2, "0"));
  return minus ? -cents : cents;
}

/**
 * Valor digitado por você: "1.234,56", "1234,56", "1234.56" ou "1234" -> centavos.
 * Retorna null se não for um valor válido (>= 0, até 2 casas).
 */
export function parseUserAmount(input: string): number | null {
  let s = input.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return parseCents(s);
}

/** 123450 -> "1234.50" */
export function centsToMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error("Centavos devem ser inteiros");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- Datas

function pad(n: number, size = 2): string {
  return String(n).padStart(size, "0");
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

type YMD = { y: number; m: number; d: number };

function parseDate(s: string): YMD {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return { y, m, d };
}

function fmtDate({ y, m, d }: YMD): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** Data com o dia limitado ao fim do mês (dia 31 em fevereiro -> 28/29). */
function clampDay(y: number, m: number, d: number): YMD {
  return { y, m, d: Math.min(d, daysInMonth(y, m)) };
}

function addMonthsYM(y: number, m: number, n: number): { y: number; m: number } {
  const total = y * 12 + (m - 1) + n;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const r = addMonthsYM(y, m, n);
  return `${pad(r.y, 4)}-${pad(r.m)}`;
}

/** "2026-11-22" + (-6) -> "2026-11-16" */
export function addDays(date: string, n: number): string {
  const p = parseDate(date);
  return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
}

/** Dias entre duas datas "AAAA-MM-DD" (b - a). */
export function daysBetween(a: string, b: string): number {
  const pa = parseDate(a);
  const pb = parseDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}

function cmp(a: YMD, b: YMD): number {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

// ---------------------------------------------------------------- Ciclo do cartão

export type CardRules = {
  id: string;
  name: string;
  closingDay: number; // 1..31
  dueDay: number; // 1..31
  /** Compra feita NO dia do fechamento: "next" (padrão, mais comum) ou "current". */
  closingDayGoesTo: "next" | "current";
  /**
   * Quando a Pluggy não informa purchaseDate nem a fatura:
   * "purchase" = a data da parcela k/n é a data da compra original (desloca k-1 meses);
   * "posting"  = a data já é a do mês em que a parcela foi lançada.
   */
  installmentDateMode: "purchase" | "posting";
  rewards?: string | null;
};

/** Fechamento da fatura em que entra uma compra feita em `date`. */
export function closingForPurchase(date: string, card: CardRules): string {
  const p = parseDate(date);
  const closing = clampDay(p.y, p.m, card.closingDay);
  const c = cmp(p, closing);
  if (c < 0 || (c === 0 && card.closingDayGoesTo === "current")) return fmtDate(closing);
  const next = addMonthsYM(p.y, p.m, 1);
  return fmtDate(clampDay(next.y, next.m, card.closingDay));
}

/** Vencimento de um fechamento: mesmo mês se o dia de vencimento for maior; senão, mês seguinte. */
export function dueForClosing(closing: string, card: CardRules): string {
  const c = parseDate(closing);
  if (card.dueDay > card.closingDay) return fmtDate(clampDay(c.y, c.m, card.dueDay));
  const next = addMonthsYM(c.y, c.m, 1);
  return fmtDate(clampDay(next.y, next.m, card.dueDay));
}

export function dueForPurchase(date: string, card: CardRules): string {
  return dueForClosing(closingForPurchase(date, card), card);
}

export type CardToday = {
  cardId: string;
  name: string;
  rewards: string | null;
  closesOn: string;
  dueOn: string;
  month: string;
  daysUntilClosing: number;
  /** Dias entre uma compra feita hoje e o pagamento dela. */
  daysOfCredit: number;
  openBillCents: number;
};

// ---------------------------------------------------------------- Lançamentos

export type CardTransaction = {
  id: string;
  cardId: string;
  /** Data informada pela Pluggy. */
  date: string;
  /** creditCardMetadata.purchaseDate, quando houver. */
  purchaseDate: string | null;
  description: string;
  /** Com sinal, como no banco: negativo = gasto; positivo = estorno/crédito. */
  amountCents: number;
  installmentNumber: number | null;
  totalInstallments: number | null;
  /** Vencimento da fatura vinculada (creditCardMetadata.billId -> bills.dueDate), se conhecida. */
  billDueDate: string | null;
  /** Já identificado como pagamento de fatura (ex.: valor igual ao de uma fatura). */
  billPayment?: boolean;
  category: string;
};

export type Entry = {
  id: string;
  origin: "card" | "projected" | "fixed";
  cardId: string | null;
  /** Data da compra (ou do vencimento, para contas fixas). */
  date: string;
  /** Competência: mês em que é pago. */
  month: string;
  description: string;
  category: string;
  /** Positivo = saída; negativo = estorno. */
  cents: number;
  installment: number | null;
  totalInstallments: number | null;
  /** Data que identifica a compra original (igual em todas as parcelas), se conhecida. */
  originDate: string | null;
  /** Como o mês foi decidido: fatura indicada pelo banco ou regra de fechamento do cartão. */
  monthBy?: "bill" | "rule";
};

/** Pagamentos de fatura aparecem como crédito no cartão e não são gasto nem estorno. */
/**
 * Trechos que indicam pagamento de fatura num crédito do cartão. Genéricos de
 * propósito: cada banco escreve de um jeito ("PAGTO DEB AUTOMATICO", "PGTO
 * FATURA"...). Estornos usam outras palavras (ESTORNO, CREDITO, DEVOLUCAO).
 */
export const BILL_PAYMENT_PATTERNS = [
  "PAGAMENTO",
  "PAGTO",
  "PGTO",
  "PAG BOLETO",
  "PAG FAT",
  "PAG DEB",
  "BOLETO",
  "DEB AUT",
  "DEB. AUT",
  "DEBITO AUT",
  "DÉBITO AUT",
];

/**
 * Pagamento reconhecido pelo valor: um crédito no cartão igual (até R$ 1 de
 * diferença) ao total de uma fatura desse cartão é o pagamento dela, seja qual
 * for a descrição que o banco usou.
 */
export function matchesBillTotal(creditCents: number, billTotalsCents: number[]): boolean {
  return billTotalsCents.some((b) => b > 0 && Math.abs(b - creditCents) <= 100);
}

export function isBillPayment(description: string): boolean {
  const d = description.toUpperCase();
  return BILL_PAYMENT_PATTERNS.some((p) => d.includes(p));
}

/** Competência de um lançamento do cartão: a fatura indicada pelo banco ou a regra do ciclo. */
function competence(t: CardTransaction, card: CardRules): { month: string; by: "bill" | "rule"; installment: number | null } {
  const n = t.totalInstallments ?? 0;
  const k = n > 1 && t.installmentNumber ? t.installmentNumber : null;
  if (t.billDueDate) return { month: monthOf(t.billDueDate), by: "bill", installment: k };
  const usePurchase = t.purchaseDate !== null || card.installmentDateMode === "purchase";
  const base = t.purchaseDate ?? t.date;
  const shift = usePurchase && k ? k - 1 : 0;
  return { month: addMonths(monthOf(dueForPurchase(base, card)), shift), by: "rule", installment: k };
}

const skipsAsPayment = (t: CardTransaction) => t.amountCents > 0 && (t.billPayment || isBillPayment(t.description));

export function cardEntries(txs: CardTransaction[], cards: Map<string, CardRules>): Entry[] {
  const out: Entry[] = [];
  for (const t of txs) {
    const card = cards.get(t.cardId);
    if (!card) continue;
    if (skipsAsPayment(t)) continue;
    const c = competence(t, card);
    out.push({
      id: t.id,
      origin: "card",
      cardId: card.id,
      date: t.purchaseDate ?? t.date,
      month: c.month,
      description: t.description,
      category: t.category,
      cents: -t.amountCents,
      installment: c.installment,
      totalInstallments: c.installment ? (t.totalInstallments ?? null) : null,
      originDate: t.purchaseDate ?? (card.installmentDateMode === "purchase" ? t.date : null),
      monthBy: c.by,
    });
  }
  return out;
}

/** Créditos que não entram na fatura por parecerem pagamento dela (para conferência). */
export type SkippedCredit = { id: string; cardId: string; month: string; date: string; description: string; cents: number; reason: "valor" | "descrição" };

export function skippedPayments(txs: CardTransaction[], cards: Map<string, CardRules>): SkippedCredit[] {
  const out: SkippedCredit[] = [];
  for (const t of txs) {
    const card = cards.get(t.cardId);
    if (!card || !skipsAsPayment(t)) continue;
    out.push({
      id: t.id,
      cardId: card.id,
      month: competence(t, card).month,
      date: t.date,
      description: t.description,
      cents: t.amountCents,
      reason: t.billPayment ? "valor" : "descrição",
    });
  }
  return out;
}

/**
 * Número da parcela na descrição, mesmo grudado no nome da loja (o Itaú manda
 * "LOJA01/12" e "LOJA P04/10"): "01/12", "P04/10", "PARC 2/10".
 */
export const INSTALLMENT_IN_TEXT = /(?:\bP(?:ARC(?:ELA)?)?\.?\s*)?\d{1,3}\s*(?:\/|\bDE\b)\s*\d{1,3}(?!\d)/g;

function baseDescription(d: string): string {
  return d
    .toUpperCase()
    .replace(INSTALLMENT_IN_TEXT, " ")
    .replace(/\bPARC(ELA)?\.?/g, " ")
    .replace(/\d+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Diferença de valor aceita entre parcelas da mesma compra (arredondamento de centavos). */
const INSTALLMENT_TOLERANCE_CENTS = 100;

/**
 * A API só traz parcelas já lançadas; aqui projetamos as que faltam.
 * As parcelas de uma compra são reconhecidas por cartão, nº de parcelas, data
 * da compra e descrição; o valor pode variar alguns centavos (a 1ª parcela
 * costuma levar o resto da divisão). Duas parcelas com o mesmo número no mesmo
 * mês são compras diferentes.
 */
export function projectInstallments(entries: Entry[]): Entry[] {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.origin !== "card" || !e.installment || !e.totalInstallments || e.cents <= 0) continue;
    const key = [e.cardId, e.totalInstallments, e.originDate ?? "", baseDescription(e.description)].join("|");
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  const out: Entry[] = [];
  for (const list of groups.values()) {
    // Separa compras distintas dentro do grupo: valor parecido e sem repetir a mesma parcela.
    const series: Entry[][] = [];
    for (const e of [...list].sort((a, b) => (a.installment ?? 0) - (b.installment ?? 0) || a.cents - b.cents)) {
      const fit = series.find(
        (s) => !s.some((x) => x.installment === e.installment) && Math.abs(s[s.length - 1].cents - e.cents) <= INSTALLMENT_TOLERANCE_CENTS,
      );
      if (fit) fit.push(e);
      else series.push([e]);
    }
    for (const s of series) {
      const last = s[s.length - 1];
      const kmax = last.installment ?? 0;
      for (let j = kmax + 1; j <= (last.totalInstallments ?? 0); j++) {
        out.push({ ...last, id: `${last.id}#p${j}`, origin: "projected", month: addMonths(last.month, j - kmax), installment: j, monthBy: undefined });
      }
    }
  }
  return out;
}

export type FixedExpense = {
  id: string;
  name: string;
  cents: number;
  dueDay: number;
  category: string;
  startMonth: string | null; // "AAAA-MM"
  endMonth: string | null;
};

export function fixedEntries(items: FixedExpense[], months: string[]): Entry[] {
  const out: Entry[] = [];
  for (const month of months) {
    const [y, m] = month.split("-").map(Number);
    for (const f of items) {
      if (f.startMonth && month < f.startMonth) continue;
      if (f.endMonth && month > f.endMonth) continue;
      out.push({
        id: `fixed:${f.id}:${month}`,
        origin: "fixed",
        cardId: null,
        date: fmtDate(clampDay(y, m, f.dueDay)),
        month,
        description: f.name,
        category: f.category,
        cents: f.cents,
        installment: null,
        totalInstallments: null,
        originDate: null,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Categorias

export type CategoryRule = { matchType: "description" | "pluggy_category"; pattern: string; category: string };

export function categorize(
  description: string,
  pluggyCategory: string | null,
  rules: CategoryRule[],
  manual: string | null,
  fallback = "Outros",
): string {
  // Tudo sai em português: nomes em inglês (da Pluggy ou digitados) são traduzidos.
  if (manual) return translateCategory(manual);
  const desc = description.toUpperCase();
  for (const r of rules) {
    if (r.matchType === "description" && r.pattern && desc.includes(r.pattern.toUpperCase())) return translateCategory(r.category);
  }
  if (pluggyCategory) {
    const raw = pluggyCategory.toLowerCase();
    const pt = translateCategory(pluggyCategory).toLowerCase();
    for (const r of rules) {
      const pattern = r.pattern.toLowerCase();
      if (r.matchType === "pluggy_category" && (pattern === raw || pattern === pt)) return translateCategory(r.category);
    }
  }
  return translateCategory(pluggyCategory ?? fallback);
}

// ---------------------------------------------------------------- Valores por mês

/** Valor vigente num mês: o registro exato com `oneOff`, senão o mais recente com mês <= alvo. */
export type MonthlyValue = { month: string; cents: number; oneOff?: boolean };

export function valueForMonth(values: MonthlyValue[], month: string): number {
  const exact = values.find((v) => v.oneOff && v.month === month);
  if (exact) return exact.cents;
  let best: MonthlyValue | null = null;
  for (const v of values) {
    if (v.oneOff || v.month > month) continue;
    if (!best || v.month > best.month) best = v;
  }
  return best?.cents ?? 0;
}

// ---------------------------------------------------------------- Relatórios

export type CategoryLine = {
  category: string;
  budgetCents: number;
  newCents: number;
  pastInstallmentsCents: number;
  fixedCents: number;
  totalCents: number;
  availableCents: number;
  usePercent: number | null;
};

export type MonthSummary = {
  month: string;
  incomeCents: number;
  fixedCents: number;
  cardsCents: number;
  pastInstallmentsCents: number;
  newPurchasesCents: number;
  totalCents: number;
  leftoverCents: number;
  budgetTotalCents: number;
  categories: CategoryLine[];
  byCard: { cardId: string; postedCents: number; projectedCents: number }[];
};

const isPastInstallment = (e: Entry) => e.origin !== "fixed" && (e.installment ?? 0) > 1;

export function monthSummary(entries: Entry[], month: string, incomeCents: number, budgets: Map<string, number>): MonthSummary {
  const inMonth = entries.filter((e) => e.month === month);
  const cats = new Map<string, { newCents: number; pastInstallmentsCents: number; fixedCents: number }>();
  const cards = new Map<string, { postedCents: number; projectedCents: number }>();
  for (const e of inMonth) {
    const c = cats.get(e.category) ?? { newCents: 0, pastInstallmentsCents: 0, fixedCents: 0 };
    if (e.origin === "fixed") c.fixedCents += e.cents;
    else if (isPastInstallment(e)) c.pastInstallmentsCents += e.cents;
    else c.newCents += e.cents;
    cats.set(e.category, c);
    if (e.cardId) {
      const k = cards.get(e.cardId) ?? { postedCents: 0, projectedCents: 0 };
      if (e.origin === "projected") k.projectedCents += e.cents;
      else k.postedCents += e.cents;
      cards.set(e.cardId, k);
    }
  }
  const names = new Set([...budgets.keys(), ...cats.keys()]);
  const categories: CategoryLine[] = [...names].map((category) => {
    const c = cats.get(category) ?? { newCents: 0, pastInstallmentsCents: 0, fixedCents: 0 };
    const totalCents = c.newCents + c.pastInstallmentsCents + c.fixedCents;
    const budgetCents = budgets.get(category) ?? 0;
    return {
      category,
      budgetCents,
      ...c,
      totalCents,
      availableCents: budgetCents - totalCents,
      usePercent: budgetCents > 0 ? Math.round((1000 * totalCents) / budgetCents) / 10 : null,
    };
  });
  categories.sort((a, b) => b.totalCents - a.totalCents || a.category.localeCompare(b.category));

  const fixedCents = sum(inMonth.filter((e) => e.origin === "fixed"));
  const cardsCents = sum(inMonth.filter((e) => e.origin !== "fixed"));
  const pastInstallmentsCents = sum(inMonth.filter(isPastInstallment));
  const totalCents = fixedCents + cardsCents;
  return {
    month,
    incomeCents,
    fixedCents,
    cardsCents,
    pastInstallmentsCents,
    newPurchasesCents: cardsCents - pastInstallmentsCents,
    totalCents,
    leftoverCents: incomeCents - totalCents,
    budgetTotalCents: [...budgets.values()].reduce((a, b) => a + b, 0),
    categories,
    byCard: [...cards.entries()].map(([cardId, v]) => ({ cardId, ...v })),
  };
}

function sum(list: Entry[]): number {
  return list.reduce((a, e) => a + e.cents, 0);
}

export type OutlookMonth = {
  month: string;
  incomeCents: number;
  fixedCents: number;
  installmentsCents: number;
  singlePurchasesCents: number;
  committedCents: number;
  committedPercent: number | null;
  freeCents: number;
};

/** Quanto de cada mês futuro JÁ está comprometido (fixas + parcelas + compras já feitas). */
export function outlook(entries: Entry[], start: string, months: number, incomeFor: (month: string) => number): OutlookMonth[] {
  const out: OutlookMonth[] = [];
  for (let i = 0; i < months; i++) {
    const month = addMonths(start, i);
    const inMonth = entries.filter((e) => e.month === month);
    const fixedCents = sum(inMonth.filter((e) => e.origin === "fixed"));
    const installmentsCents = sum(inMonth.filter((e) => e.origin !== "fixed" && e.installment));
    const singlePurchasesCents = sum(inMonth.filter((e) => e.origin !== "fixed" && !e.installment));
    const committedCents = fixedCents + installmentsCents + singlePurchasesCents;
    const incomeCents = incomeFor(month);
    out.push({
      month,
      incomeCents,
      fixedCents,
      installmentsCents,
      singlePurchasesCents,
      committedCents,
      committedPercent: incomeCents > 0 ? Math.round((1000 * committedCents) / incomeCents) / 10 : null,
      freeCents: incomeCents - committedCents,
    });
  }
  return out;
}

/** Compras feitas entre duas datas (inclusive), sem parcelas antigas nem projeções. */
export function purchasesBetween(entries: Entry[], from: string, to: string): Entry[] {
  return entries
    .filter((e) => e.origin === "card" && !isPastInstallment(e) && e.date >= from && e.date <= to)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Situação de cada cartão hoje, do que dá MAIS prazo para o que dá menos. */
export function cardsToday(cards: CardRules[], entries: Entry[], today: string): CardToday[] {
  return cards
    .map((card) => {
      const closesOn = closingForPurchase(today, card);
      const dueOn = dueForClosing(closesOn, card);
      const month = monthOf(dueOn);
      return {
        cardId: card.id,
        name: card.name,
        rewards: card.rewards ?? null,
        closesOn,
        dueOn,
        month,
        daysUntilClosing: daysBetween(today, closesOn),
        daysOfCredit: daysBetween(today, dueOn),
        openBillCents: sum(entries.filter((e) => e.cardId === card.id && e.month === month)),
      };
    })
    .sort((a, b) => b.daysOfCredit - a.daysOfCredit);
}

// ---------------------------------------------------------------- Séries para o painel

export type CardMonth = { month: string; byCard: Map<string, { postedCents: number; projectedCents: number }>; totalCents: number };

/** Fatura de cada cartão em cada mês (lançado + parcelas projetadas). */
export function billsByCard(entries: Entry[], start: string, months: number): CardMonth[] {
  const out: CardMonth[] = [];
  for (let i = 0; i < months; i++) {
    const month = addMonths(start, i);
    const byCard = new Map<string, { postedCents: number; projectedCents: number }>();
    let totalCents = 0;
    for (const e of entries) {
      if (e.month !== month || !e.cardId) continue;
      const v = byCard.get(e.cardId) ?? { postedCents: 0, projectedCents: 0 };
      if (e.origin === "projected") v.projectedCents += e.cents;
      else v.postedCents += e.cents;
      byCard.set(e.cardId, v);
      totalCents += e.cents;
    }
    out.push({ month, byCard, totalCents });
  }
  return out;
}

/** Total comprado por dia (data da compra), sem parcelas antigas nem projeções; inclui dias zerados. */
export function dailySpend(entries: Entry[], from: string, to: string): { date: string; cents: number }[] {
  const totals = new Map<string, number>();
  for (const e of purchasesBetween(entries, from, to)) totals.set(e.date, (totals.get(e.date) ?? 0) + e.cents);
  const out: { date: string; cents: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ date: d, cents: totals.get(d) ?? 0 });
  return out;
}

export type ActiveInstallment = {
  key: string;
  description: string;
  cardId: string | null;
  category: string;
  installmentCents: number;
  /** Parcela que cai no mês de referência (ou a próxima, se nenhuma cair nele). */
  currentInstallment: number;
  totalInstallments: number;
  /** Parcelas que ainda vão cair DEPOIS do mês de referência. */
  remainingAfter: number;
  remainingCents: number;
  lastMonth: string;
};

/** Compras parceladas que ainda têm parcelas no mês de referência ou depois. */
export function activeInstallments(entries: Entry[], refMonth: string): ActiveInstallment[] {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.origin === "fixed" || !e.installment || !e.totalInstallments || e.cents <= 0) continue;
    // Projeções carregam o id da parcela de origem antes do "#p".
    const root = e.origin === "projected" ? e.id.split("#p")[0] : e.id;
    const key = [e.cardId, e.totalInstallments, Math.round(e.cents / 100), e.originDate ?? "", baseDescription(e.description)].join("|");
    const list = groups.get(key) ?? [];
    list.push({ ...e, id: root });
    groups.set(key, list);
  }
  const out: ActiveInstallment[] = [];
  for (const [key, list] of groups) {
    const future = list.filter((e) => e.month >= refMonth).sort((a, b) => (a.month < b.month ? -1 : 1));
    if (future.length === 0) continue;
    const current = future[0];
    const after = future.filter((e) => e.month > refMonth);
    const last = future[future.length - 1];
    out.push({
      key,
      description: current.description,
      cardId: current.cardId,
      category: current.category,
      installmentCents: current.cents,
      currentInstallment: current.installment ?? 0,
      totalInstallments: current.totalInstallments ?? 0,
      remainingAfter: after.length,
      remainingCents: sum(after),
      lastMonth: last.month,
    });
  }
  return out.sort((a, b) => (a.lastMonth < b.lastMonth ? -1 : a.lastMonth > b.lastMonth ? 1 : b.installmentCents - a.installmentCents));
}

/** Ciclo aberto do cartão hoje: do dia seguinte ao fechamento anterior até o próximo fechamento. */
export function cycleProgress(today: string, card: CardRules): { start: string; end: string; elapsedDays: number; totalDays: number } {
  const end = closingForPurchase(today, card);
  const e = parseDate(end);
  const prev = addMonthsYM(e.y, e.m, -1);
  const prevClosing = fmtDate(clampDay(prev.y, prev.m, card.closingDay));
  const start = addDays(prevClosing, 1);
  const totalDays = daysBetween(prevClosing, end);
  return { start, end, elapsedDays: Math.min(totalDays, Math.max(0, daysBetween(prevClosing, today))), totalDays };
}

/** Data de vencimento do cartão numa competência "AAAA-MM". */
export function dueDateInMonth(month: string, card: CardRules): string {
  const [y, m] = month.split("-").map(Number);
  return fmtDate(clampDay(y, m, card.dueDay));
}

/**
 * Quanto do limite está comprometido, estimado pelos lançamentos: soma das
 * faturas que ainda não venceram (a do mês, se o vencimento ainda não passou,
 * e as seguintes, com as parcelas projetadas). Serve para cartões sem dados de
 * saldo do banco, como os de faturas importadas.
 */
export function outstandingCents(entries: Entry[], card: CardRules, today: string): number {
  const current = monthOf(today);
  const firstUnpaid = dueDateInMonth(current, card) >= today ? current : addMonths(current, 1);
  const byMonth = new Map<string, number>();
  for (const e of entries) {
    if (e.cardId !== card.id || e.month < firstUnpaid) continue;
    byMonth.set(e.month, (byMonth.get(e.month) ?? 0) + e.cents);
  }
  let total = 0;
  for (const v of byMonth.values()) total += Math.max(0, v);
  return total;
}

// ---------------------------------------------------------------- Sinal dos lançamentos do cartão

/**
 * Como o banco envia o sinal das compras do cartão:
 * "auto" detecta pelos dados; "normal" = compras como DEBIT (negativas no banco local);
 * "inverted" = compras como CREDIT (positivas) — o app inverte.
 */
export type SignMode = "auto" | "normal" | "inverted";

/**
 * Num cartão, compras são a grande maioria dos lançamentos. Se a maioria dos
 * lançamentos (fora pagamentos de fatura) vier com sinal de entrada, o banco
 * manda as compras invertidas. Empate ou sem dados: não inverte.
 */
export function shouldInvert(positiveCount: number, negativeCount: number): boolean {
  return positiveCount > negativeCount;
}

export function resolveInversion(mode: SignMode, positiveCount: number, negativeCount: number): boolean {
  if (mode === "inverted") return true;
  if (mode === "normal") return false;
  return shouldInvert(positiveCount, negativeCount);
}

/** Correção de sinal de um cartão, separada por tipo de lançamento. */
export type CardSign = { single: boolean; installment: boolean };

export type SignCounts = {
  singlePositive: number;
  singleNegative: number;
  installmentPositive: number;
  installmentNegative: number;
};

/**
 * Alguns bancos (visto no Bradesco) mandam compras à vista e parcelas com
 * sinais opostos. Por isso a maioria é avaliada separadamente em cada grupo.
 * O ajuste manual vale para os dois grupos.
 */
export function cardSignFor(mode: SignMode, c: SignCounts): CardSign {
  return {
    single: resolveInversion(mode, c.singlePositive, c.singleNegative),
    installment: resolveInversion(mode, c.installmentPositive, c.installmentNegative),
  };
}

export function invertsTransaction(sign: CardSign | undefined, totalInstallments: number | null): boolean {
  if (!sign) return false;
  return (totalInstallments ?? 0) > 1 ? sign.installment : sign.single;
}

// ---------------------------------------------------------------- Régua do ciclo

export type BillPoint = { dueOn: string; month: string; cents: number };

export type CardTimeline = {
  cardId: string;
  name: string;
  /** Fatura já fechada que ainda não venceu (se houver). */
  closed: BillPoint | null;
  /** Fechamento do ciclo aberto. */
  closesOn: string;
  /** Fatura em aberto: vencimento e o que já foi lançado nela. */
  open: BillPoint;
};

/** Para a régua do ciclo: em cada cartão, a fatura fechada a vencer e a fatura aberta. */
export function cardTimelines(cards: CardRules[], entries: Entry[], today: string): CardTimeline[] {
  const total = (cardId: string, month: string) =>
    entries.filter((e) => e.cardId === cardId && e.month === month).reduce((a, e) => a + e.cents, 0);
  return cards.map((card) => {
    const cycle = cycleProgress(today, card);
    const openDue = dueForClosing(cycle.end, card);
    const prevClosing = addDays(cycle.start, -1);
    const closedDue = dueForClosing(prevClosing, card);
    const closed =
      closedDue >= today ? { dueOn: closedDue, month: monthOf(closedDue), cents: total(card.id, monthOf(closedDue)) } : null;
    return {
      cardId: card.id,
      name: card.name,
      closed,
      closesOn: cycle.end,
      open: { dueOn: openDue, month: monthOf(openDue), cents: total(card.id, monthOf(openDue)) },
    };
  });
}
// ---------------------------------------------------------------- Fatura oficial do banco

/**
 * Quando o banco já fechou a fatura, o total dela (vindo da Pluggy) é a
 * referência: substitui a soma calculada daquele cartão no mês. A diferença é
 * guardada para o painel avisar quando os lançamentos não batem com a fatura.
 */
export type CardMonthTotal = { cardId: string; computedCents: number; billCents: number | null; totalCents: number };

export function cardTotalsForMonth(s: MonthSummary, cardIds: string[], billTotals: Map<string, Map<string, number>>): CardMonthTotal[] {
  return cardIds.map((cardId) => {
    const v = s.byCard.find((b) => b.cardId === cardId);
    const computedCents = (v?.postedCents ?? 0) + (v?.projectedCents ?? 0);
    const billCents = billTotals.get(cardId)?.get(s.month) ?? null;
    return { cardId, computedCents, billCents, totalCents: billCents ?? computedCents };
  });
}

/** Resumo do mês com os totais de cartão ajustados pelas faturas oficiais. */
export function withBillTotals(s: MonthSummary, totals: CardMonthTotal[]): MonthSummary {
  const delta = totals.reduce((a, t) => a + (t.totalCents - t.computedCents), 0);
  if (delta === 0) return s;
  return {
    ...s,
    cardsCents: s.cardsCents + delta,
    newPurchasesCents: s.newPurchasesCents + delta,
    totalCents: s.totalCents + delta,
    leftoverCents: s.leftoverCents - delta,
  };
}

/** Faixa da régua: só a fatura que vence no mês corrente, com o mesmo valor da tabela. */
export type RulerLane = {
  cardId: string;
  name: string;
  closesOn: string;
  /** O ciclo aberto vence no mês corrente (a faixa de compras leva até ele). */
  openDueInMonth: boolean;
  /** Fatura que vence no mês corrente; null se ela já venceu ou não existe. */
  monthBill: { dueOn: string; cents: number; closed: boolean; official: boolean } | null;
};

export function rulerLanes(timelines: CardTimeline[], month: string, billTotals: Map<string, Map<string, number>>): RulerLane[] {
  return timelines.map((t) => {
    const official = billTotals.get(t.cardId)?.get(month);
    let monthBill: RulerLane["monthBill"] = null;
    if (t.closed && t.closed.month === month) {
      monthBill = { dueOn: t.closed.dueOn, cents: official ?? t.closed.cents, closed: true, official: official !== undefined };
    } else if (t.open.month === month) {
      monthBill = { dueOn: t.open.dueOn, cents: official ?? t.open.cents, closed: false, official: official !== undefined };
    }
    return { cardId: t.cardId, name: t.name, closesOn: t.closesOn, openDueInMonth: t.open.month === month, monthBill };
  });
}
