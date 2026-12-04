import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  accounts,
  cards,
  categories,
  categoryRules,
  connections,
  billImports,
  creditCardBills,
  importedTransactions,
  incomes,
  transactions,
} from "@/db/schema";
import {
  BILL_PAYMENT_PATTERNS,
  type CardRules,
  type CardTransaction,
  type CategoryRule,
  type Entry,
  type MonthlyValue,
  addMonths,
  cardEntries,
  categorize,
  monthOf,
  parseCents,
  outstandingCents,
  projectInstallments,
  type CardSign,
  cardSignFor,
  invertsTransaction,
  matchesBillTotal,
  type SignMode,
  type SkippedCredit,
  skippedPayments,
  valueForMonth,
} from "./core";
import { type PlanAssignments, type PlanLine, planBudgets, planFixedEntries } from "./plan";
import { loadPlanAssignments, loadPlanLines } from "./plan-load";

function toSignMode(v: string | null | undefined): SignMode {
  return v === "normal" || v === "inverted" ? v : "auto";
}

/**
 * Para cada conta de cartão do usuário: o banco manda os lançamentos com sinal
 * invertido? Conta positivos x negativos dos últimos 13 meses, fora pagamentos
 * de fatura, separando compras à vista de parcelas, e aplica o ajuste manual.
 */
export async function cardSignInversion(userId: string): Promise<Map<string, CardSign>> {
  const db = getDb();
  const since = `${addMonths(monthOf(todaySaoPaulo()), -13)}-01`;
  // array[...] explícito: o Drizzle expande um array JS como tupla ($1, $2, …).
  const patterns = sql.join(
    BILL_PAYMENT_PATTERNS.map((p) => sql`${`%${p}%`}`),
    sql`, `,
  );
  const notPayment = sql`not (upper(${transactions.description}) like any (array[${patterns}]::text[]))`;
  const inst = sql`coalesce(${transactions.totalInstallments}, 0) > 1`;
  const counter = (cond: ReturnType<typeof sql>) =>
    sql<number>`count(*) filter (where ${cond} and ${notPayment})`.mapWith(Number);
  const rows = await db
    .select({
      accountId: accounts.id,
      singlePositive: counter(sql`${transactions.amount} > 0 and not ${inst}`),
      singleNegative: counter(sql`${transactions.amount} < 0 and not ${inst}`),
      installmentPositive: counter(sql`${transactions.amount} > 0 and ${inst}`),
      installmentNegative: counter(sql`${transactions.amount} < 0 and ${inst}`),
    })
    .from(accounts)
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .leftJoin(transactions, and(eq(transactions.accountId, accounts.id), gte(transactions.date, since)))
    .where(and(eq(connections.userId, userId), eq(accounts.type, "CREDIT")))
    .groupBy(accounts.id);
  const modes = new Map(
    (await db.select({ accountId: cards.accountId, signMode: cards.signMode }).from(cards).where(eq(cards.userId, userId))).map((c) => [
      c.accountId,
      toSignMode(c.signMode),
    ]),
  );
  return new Map(rows.map((r) => [r.accountId, cardSignFor(modes.get(r.accountId) ?? "auto", r)]));
}

/** Hoje no fuso de São Paulo, "AAAA-MM-DD". */
export function todaySaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export type CardInfo = {
  /** Posição fixa na paleta (ordem de cadastro): a cor acompanha o cartão. */
  colorSlot: number;
  bank: string | null;
  /** Cartão reserva: fica discreto no painel quando não tem fatura no mês. */
  reserve: boolean;
  /** Dados vêm de faturas importadas por arquivo. */
  imported: boolean;
  creditLimitCents: number | null;
  /** Valor usado do limite: saldo da Pluggy ou, sem conta ligada, estimativa pelos lançamentos. */
  usedCents: number | null;
  /** `usedCents` foi estimado pelas faturas e parcelas, não informado pelo banco. */
  usedEstimated: boolean;
};

/** Fatura como o banco enviou pelo Open Finance (para conferência). */
export type BankBill = { dueDate: string; closingDate: string | null; totalCents: number | null };

/** O que o banco informou de cada cartão, para conferir com o que o sistema calculou. */
export type CardAudit = {
  bills: BankBill[];
  /** Saldo do cartão informado pelo banco (null sem conta ligada). */
  balanceCents: number | null;
  /** Última coleta da conexão do cartão. */
  syncedAt: Date | null;
  sign: CardSign | null;
  skipped: SkippedCredit[];
};

export type FinanceData = {
  today: string;
  /** Total oficial das faturas fechadas: cartão -> competência -> centavos. */
  billTotals: Map<string, Map<string, number>>;
  /** Coleta mais antiga e mais recente feita pela Pluggy entre as conexões. */
  dataAsOf: { oldest: Date | null; newest: Date | null };
  cardInfo: Map<string, CardInfo>;
  entries: Entry[];
  cards: CardRules[];
  cardNames: Map<string, string>;
  warnings: string[];
  incomeFor: (month: string) => number;
  budgetsFor: (month: string) => Map<string, number>;
  /** Linhas do planejamento (renda vem de `incomeFor`). */
  plan: PlanLine[];
  /** Compras ligadas a linhas do planejamento e memória por estabelecimento. */
  planAssign: PlanAssignments;
  /** Dados do banco por cartão, para a conferência das faturas. */
  audit: Map<string, CardAudit>;
};

/** Carrega tudo do usuário e monta os lançamentos por competência. Toda consulta filtra por `userId`. */
export async function loadFinance(userId: string): Promise<FinanceData> {
  const db = getDb();
  const today = todaySaoPaulo();
  const currentMonth = monthOf(today);

  const myCards = await db.select().from(cards).where(eq(cards.userId, userId)).orderBy(cards.createdAt, cards.id);

  const creditAccounts = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      balance: accounts.balance,
      creditLimit: accounts.creditLimit,
      syncedAt: connections.pluggyUpdatedAt,
    })
    .from(accounts)
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(and(eq(connections.userId, userId), eq(accounts.type, "CREDIT")));

  const ownAccountIds = new Set(creditAccounts.map((a) => a.id));
  const cardByAccount = new Map<string, string>();
  for (const c of myCards) if (c.accountId && ownAccountIds.has(c.accountId)) cardByAccount.set(c.accountId, c.id);

  const warnings: string[] = [];
  for (const a of creditAccounts) {
    if (!cardByAccount.has(a.id)) warnings.push(`O cartão "${a.name}" ainda não tem fechamento/vencimento cadastrados (Configurações).`);
  }


  const rules: CategoryRule[] = (
    await db
      .select({ matchType: categoryRules.matchType, pattern: categoryRules.pattern, category: categories.name })
      .from(categoryRules)
      .innerJoin(categories, eq(categoryRules.categoryId, categories.id))
      .where(eq(categoryRules.userId, userId))
  ).map((r) => ({ ...r, matchType: r.matchType === "pluggy_category" ? "pluggy_category" : "description" }));

  const linkedAccountIds = [...cardByAccount.keys()];
  let cardTxs: CardTransaction[] = [];
  let inverted = new Map<string, CardSign>();
  const bankBills = new Map<string, BankBill[]>();
  if (linkedAccountIds.length > 0) {
    const since = `${addMonths(currentMonth, -13)}-01`;
    const billList = await db
      .select({
        pluggyBillId: creditCardBills.pluggyBillId,
        accountId: creditCardBills.accountId,
        dueDate: creditCardBills.dueDate,
        closingDate: creditCardBills.closingDate,
        total: creditCardBills.totalAmount,
      })
      .from(creditCardBills)
      .where(inArray(creditCardBills.accountId, linkedAccountIds));
    for (const b of billList) {
      const cardId = cardByAccount.get(b.accountId);
      if (!cardId) continue;
      const list = bankBills.get(cardId) ?? [];
      list.push({ dueDate: b.dueDate, closingDate: b.closingDate, totalCents: b.total === null ? null : Math.abs(parseCents(b.total)) });
      bankBills.set(cardId, list);
    }
    const billDue = new Map(billList.map((b) => [b.pluggyBillId, b.dueDate]));
    // Totais das faturas de cada conta: um crédito com esse valor é o pagamento dela.
    const billTotalsByAccount = new Map<string, number[]>();
    for (const b of billList) {
      if (b.total === null) continue;
      const list = billTotalsByAccount.get(b.accountId) ?? [];
      list.push(Math.abs(parseCents(b.total)));
      billTotalsByAccount.set(b.accountId, list);
    }
    const rows = await db
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        date: transactions.date,
        purchaseDate: transactions.purchaseDate,
        description: transactions.description,
        amount: transactions.amount,
        installmentNumber: transactions.installmentNumber,
        totalInstallments: transactions.totalInstallments,
        pluggyBillId: transactions.pluggyBillId,
        pluggyCategory: transactions.pluggyCategory,
        manualCategory: categories.name,
      })
      .from(transactions)
      .leftJoin(categories, and(eq(transactions.categoryId, categories.id), eq(categories.userId, userId)))
      .where(and(inArray(transactions.accountId, linkedAccountIds), gte(transactions.date, since)));
    inverted = await cardSignInversion(userId);
    cardTxs = rows.map((r) => {
      const amountCents = invertsTransaction(inverted.get(r.accountId), r.totalInstallments) ? -parseCents(r.amount) : parseCents(r.amount);
      return {
        id: r.id,
        cardId: cardByAccount.get(r.accountId) ?? "",
        date: r.date,
        purchaseDate: r.purchaseDate,
        description: r.description,
        amountCents,
        installmentNumber: r.installmentNumber,
        totalInstallments: r.totalInstallments,
        billDueDate: r.pluggyBillId ? (billDue.get(r.pluggyBillId) ?? null) : null,
        billPayment: amountCents > 0 && matchesBillTotal(amountCents, billTotalsByAccount.get(r.accountId) ?? []),
        category: categorize(r.description, r.pluggyCategory, rules, r.manualCategory),
      };
    });
  }

  // Faturas importadas por arquivo (cartões sem Open Finance).
  const sinceImported = `${addMonths(currentMonth, -13)}-01`;
  const importedRows = await db
    .select({
      id: importedTransactions.id,
      cardId: importedTransactions.cardId,
      dueDate: importedTransactions.dueDate,
      purchaseDate: importedTransactions.purchaseDate,
      description: importedTransactions.description,
      amount: importedTransactions.amount,
      installmentNumber: importedTransactions.installmentNumber,
      totalInstallments: importedTransactions.totalInstallments,
      bankCategory: importedTransactions.bankCategory,
      manualCategory: categories.name,
    })
    .from(importedTransactions)
    .leftJoin(categories, and(eq(importedTransactions.categoryId, categories.id), eq(categories.userId, userId)))
    .where(and(eq(importedTransactions.userId, userId), gte(importedTransactions.dueDate, sinceImported)));
  for (const r of importedRows) {
    cardTxs.push({
      id: `imp:${r.id}`,
      cardId: r.cardId,
      date: r.purchaseDate,
      purchaseDate: r.purchaseDate,
      description: r.description,
      amountCents: parseCents(r.amount),
      installmentNumber: r.installmentNumber,
      totalInstallments: r.totalInstallments,
      // A fatura de origem é conhecida: a competência é o vencimento dela.
      billDueDate: r.dueDate,
      category: categorize(r.description, r.bankCategory, rules, r.manualCategory),
    });
  }
  const importedBills = await db
    .select({ cardId: billImports.cardId, dueDate: billImports.dueDate, total: billImports.totalAmount })
    .from(billImports)
    .where(eq(billImports.userId, userId))
    .orderBy(billImports.createdAt);
  const cardsWithImports = new Set(importedBills.map((b) => b.cardId));
  for (const c of myCards) {
    if (!c.accountId && !c.reserve && !cardsWithImports.has(c.id)) {
      warnings.push(`O cartão "${c.name}" não está ligado a nenhuma conta da Pluggy nem tem faturas importadas.`);
    }
  }

  const cardRules: CardRules[] = myCards.map((c) => ({
    id: c.id,
    name: c.name,
    closingDay: c.closingDay,
    dueDay: c.dueDay,
    closingDayGoesTo: c.closingDayGoesTo === "current" ? "current" : "next",
    installmentDateMode: c.installmentDateMode === "posting" ? "posting" : "purchase",
    rewards: c.rewards,
  }));
  const rulesMap = new Map(cardRules.map((c) => [c.id, c]));
  const real = cardEntries(cardTxs, rulesMap);
  const skipped = skippedPayments(cardTxs, rulesMap);

  const months = Array.from({ length: 26 }, (_, i) => addMonths(currentMonth, i - 13));
  const [plan, planAssign] = await Promise.all([loadPlanLines(userId), loadPlanAssignments(userId)]);
  const fixed = planFixedEntries(plan, months);

  const incomeValues: MonthlyValue[] = (await db.select().from(incomes).where(eq(incomes.userId, userId))).map((i) => ({
    month: monthOf(i.month),
    cents: parseCents(i.amount),
    oneOff: i.oneOff,
  }));

  const billTotals = new Map<string, Map<string, number>>();
  if (linkedAccountIds.length > 0) {
    const billRows = await db
      .select({ accountId: creditCardBills.accountId, dueDate: creditCardBills.dueDate, total: creditCardBills.totalAmount })
      .from(creditCardBills)
      .where(inArray(creditCardBills.accountId, linkedAccountIds))
      .orderBy(creditCardBills.updatedAt);
    for (const b of billRows) {
      const cardId = cardByAccount.get(b.accountId);
      if (!cardId || b.total === null) continue;
      const m = billTotals.get(cardId) ?? new Map<string, number>();
      m.set(monthOf(b.dueDate), Math.abs(parseCents(b.total)));
      billTotals.set(cardId, m);
    }
  }
  for (const b of importedBills) {
    if (b.total === null) continue;
    const m = billTotals.get(b.cardId) ?? new Map<string, number>();
    m.set(monthOf(b.dueDate), Math.abs(parseCents(b.total)));
    billTotals.set(b.cardId, m);
  }
  const conns = await db
    .select({ at: connections.pluggyUpdatedAt })
    .from(connections)
    .where(eq(connections.userId, userId));
  const stamps = conns.map((c) => c.at).filter((d): d is Date => d instanceof Date);
  const dataAsOf = {
    oldest: stamps.length ? new Date(Math.min(...stamps.map((d) => d.getTime()))) : null,
    newest: stamps.length ? new Date(Math.max(...stamps.map((d) => d.getTime()))) : null,
  };

  const accountById = new Map(creditAccounts.map((a) => [a.id, a]));
  const allEntries = [...real, ...projectInstallments(real)];
  const rulesById = new Map(cardRules.map((r) => [r.id, r]));
  const cardInfo = new Map<string, CardInfo>(
    myCards.map((c, i) => {
      const acc = c.accountId ? accountById.get(c.accountId) : undefined;
      return [
        c.id,
        {
          colorSlot: i,
          bank: c.bank,
          reserve: c.reserve,
          imported: cardsWithImports.has(c.id),
          // O limite digitado no cadastro vale no lugar do informado pela Pluggy.
          creditLimitCents: c.creditLimit ? parseCents(c.creditLimit) : acc?.creditLimit ? parseCents(acc.creditLimit) : null,
          usedCents: acc ? Math.abs(parseCents(acc.balance)) : outstandingCents(allEntries, rulesById.get(c.id)!, today),
          usedEstimated: !acc,
        },
      ];
    }),
  );

  const audit = new Map<string, CardAudit>(
    myCards.map((c) => {
      const acc = c.accountId ? accountById.get(c.accountId) : undefined;
      return [
        c.id,
        {
          bills: (bankBills.get(c.id) ?? []).sort((a, b) => b.dueDate.localeCompare(a.dueDate)),
          balanceCents: acc ? parseCents(acc.balance) : null,
          syncedAt: acc?.syncedAt ?? null,
          sign: acc ? (inverted.get(acc.id) ?? null) : null,
          skipped: skipped.filter((x) => x.cardId === c.id),
        },
      ];
    }),
  );

  return {
    audit,
    today,
    billTotals,
    dataAsOf,
    cardInfo,
    entries: [...allEntries, ...fixed],
    cards: cardRules,
    cardNames: new Map(cardRules.map((c) => [c.id, c.name])),
    warnings,
    incomeFor: (month) => valueForMonth(incomeValues, month),
    budgetsFor: (month) => planBudgets(plan, month),
    plan,
    planAssign,
  };
}
