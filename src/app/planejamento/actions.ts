"use server";

import { and, eq, gte, isNull, max, ne, or } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { budgets, categories, fixedExpenses, incomes, planActuals, planAmounts, planLines } from "@/db/schema";
import { ensureCategoryId } from "@/lib/categories";
import { translateCategory } from "@/lib/finance/categories-pt";
import { addMonths, centsToMoney, monthOf, parseUserAmount } from "@/lib/finance/core";
import { PLAN_GROUPS } from "@/lib/finance/plan";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";

/*
 * Server Actions são endpoints públicos: toda ação confere a sessão e
 * toda escrita/remoção filtra pelo usuário logado.
 */

async function requireUserId(): Promise<string> {
  const email = await getSessionEmail();
  if (!email) throw new Error("Não autenticado");
  return getOrCreateUserId(email);
}

/**
 * Volta para a página com a mensagem de erro. Grupo, seção e forma de pagamento
 * voltam preenchidos na nova linha; valores digitados nunca vão para a URL.
 */
function fail(month: string | null, message: string, keep?: Record<string, unknown>): never {
  const q = new URLSearchParams({ ...(month ? { mes: month } : {}), erro: message });
  for (const [from, to] of [["group", "grupo"], ["section", "secao"], ["payment", "pagamento"]] as const) {
    const v = keep?.[from];
    if (typeof v === "string" && v.length <= 80) q.set(to, v);
  }
  redirect(`/planejamento?${q.toString()}#nova-linha`);
}

const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido.");
const money = z.string().transform((v, ctx) => {
  const cents = parseUserAmount(v);
  if (cents === null) {
    ctx.addIssue({ code: "custom", message: "Valor inválido (use, por exemplo, 1.234,56)." });
    return z.NEVER;
  }
  return centsToMoney(cents);
});
const text = (max = 80) => z.string().trim().min(1, "Preencha todos os campos.").max(max);
const groupKey = z.enum(PLAN_GROUPS.map((g) => g.key) as [string, ...string[]], "Grupo inválido.");
const optionalDay = z
  .union([z.literal(""), z.coerce.number().int().min(1).max(31)])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v));
const optionalCategory = z
  .string()
  .trim()
  .max(80)
  .optional()
  .transform((v) => (v ? v : null));

function parse<T extends z.ZodType>(schema: T, formData: FormData): z.infer<T> {
  const raw = Object.fromEntries(formData);
  const r = schema.safeParse(raw);
  if (!r.success) {
    const m = typeof raw.month === "string" && /^\d{4}-\d{2}$/.test(raw.month) ? raw.month : null;
    fail(m, r.error.issues[0]?.message ?? "Dados inválidos.", raw);
  }
  return r.data;
}

const first = (month: string) => `${month}-01`;

const lineFields = {
  month: monthInput,
  group: groupKey,
  section: text(),
  name: text(),
  amount: money,
  payment: z.enum(["card", "outside"], "Escolha como é pago."),
  category: optionalCategory,
  dueDay: optionalDay,
};

/**
 * Categoria da linha. No cartão é obrigatória e não pode estar em outra linha
 * do cartão no mesmo período, senão o mesmo gasto contaria duas vezes.
 */
async function resolveCategory(
  userId: string,
  v: { month: string; payment: string; category: string | null; group: string; section: string },
  exceptLineId: string | null,
): Promise<string | null> {
  if (v.payment === "card" && !v.category) fail(v.month, "Linhas pagas no cartão precisam de uma categoria.", v);
  if (!v.category) return null;
  const catId = await ensureCategoryId(userId, v.category);
  if (v.payment === "card") {
    // Compara pelo nome em português: "Groceries" e "Supermercado" são a mesma categoria.
    const wanted = translateCategory(v.category).toLowerCase();
    const others = await getDb()
      .select({ name: planLines.name, category: categories.name })
      .from(planLines)
      .innerJoin(categories, eq(planLines.categoryId, categories.id))
      .where(
        and(
          eq(planLines.userId, userId),
          eq(planLines.payment, "card"),
          or(isNull(planLines.endMonth), gte(planLines.endMonth, first(v.month))),
          exceptLineId ? ne(planLines.id, exceptLineId) : undefined,
        ),
      );
    const clash = others.find((o) => translateCategory(o.category).toLowerCase() === wanted);
    if (clash) fail(v.month, `A categoria "${translateCategory(v.category)}" já está na linha "${clash.name}". Use outra categoria.`, v);
  }
  return catId;
}

export async function adicionarLinha(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(z.object(lineFields), formData);
  const categoryId = await resolveCategory(userId, v, null);
  const db = getDb();
  const [{ top }] = await db.select({ top: max(planLines.position) }).from(planLines).where(eq(planLines.userId, userId));
  await db.transaction(async (tx) => {
    const [line] = await tx
      .insert(planLines)
      .values({
        userId,
        group: v.group,
        section: v.section,
        name: v.name,
        position: (top ?? 0) + 1,
        payment: v.payment,
        categoryId,
        dueDay: v.dueDay,
        startMonth: first(v.month),
      })
      .returning({ id: planLines.id });
    await tx.insert(planAmounts).values({ lineId: line.id, month: first(v.month), amount: v.amount });
  });
  refresh();
  // Volta com grupo, seção e pagamento já escolhidos, para lançar a próxima linha rápido.
  const q = new URLSearchParams({ mes: v.month, adicionado: submitMarker(), grupo: v.group, secao: v.section, pagamento: v.payment });
  redirect(`/planejamento?${q.toString()}#nova-linha`);
}

async function ownLine(userId: string, id: string, month: string) {
  const [line] = await getDb()
    .select({ id: planLines.id, startMonth: planLines.startMonth })
    .from(planLines)
    .where(and(eq(planLines.id, id), eq(planLines.userId, userId)))
    .limit(1);
  if (!line) fail(month, "Linha não encontrada.");
  return line;
}

/** Nome, grupo, seção e forma de pagamento valem para todos os meses; o valor, a partir do mês aberto. */
export async function editarLinha(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(z.object({ id: z.uuid("Linha inválida."), ...lineFields }), formData);
  const line = await ownLine(userId, v.id, v.month);
  const categoryId = await resolveCategory(userId, v, v.id);
  const db = getDb();
  // Mudar o valor num mês anterior ao início da linha antecipa o início.
  const start = first(v.month) < line.startMonth ? first(v.month) : line.startMonth;
  await db.transaction(async (tx) => {
    await tx
      .update(planLines)
      .set({ group: v.group, section: v.section, name: v.name, payment: v.payment, categoryId, dueDay: v.dueDay, startMonth: start })
      .where(and(eq(planLines.id, v.id), eq(planLines.userId, userId)));
    await tx
      .insert(planAmounts)
      .values({ lineId: v.id, month: first(v.month), amount: v.amount })
      .onConflictDoUpdate({ target: [planAmounts.lineId, planAmounts.month], set: { amount: v.amount } });
  });
  refresh();
  redirect(`/planejamento?mes=${v.month}&salvo=1#linha-${v.id}`);
}

/** Realizado digitado para o mês; vazio volta ao automático. */
export async function salvarRealizado(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(
    z.object({ id: z.uuid("Linha inválida."), month: monthInput, amount: z.union([z.literal(""), money]) }),
    formData,
  );
  await ownLine(userId, v.id, v.month);
  const db = getDb();
  if (v.amount === "") {
    await db.delete(planActuals).where(and(eq(planActuals.lineId, v.id), eq(planActuals.month, first(v.month))));
  } else {
    await db
      .insert(planActuals)
      .values({ lineId: v.id, month: first(v.month), amount: v.amount })
      .onConflictDoUpdate({ target: [planActuals.lineId, planActuals.month], set: { amount: v.amount } });
  }
  refresh();
  redirect(`/planejamento?mes=${v.month}&salvo=1#linha-${v.id}`);
}

/** Remove a linha do mês aberto em diante; os meses anteriores ficam como estavam. */
export async function removerLinha(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(z.object({ id: z.uuid("Linha inválida."), month: monthInput }), formData);
  const line = await ownLine(userId, v.id, v.month);
  const db = getDb();
  if (line.startMonth >= first(v.month)) {
    await db.delete(planLines).where(and(eq(planLines.id, v.id), eq(planLines.userId, userId)));
  } else {
    await db.transaction(async (tx) => {
      await tx
        .update(planLines)
        .set({ endMonth: first(addMonths(v.month, -1)) })
        .where(and(eq(planLines.id, v.id), eq(planLines.userId, userId)));
      await tx.delete(planAmounts).where(and(eq(planAmounts.lineId, v.id), gte(planAmounts.month, first(v.month))));
      await tx.delete(planActuals).where(and(eq(planActuals.lineId, v.id), gte(planActuals.month, first(v.month))));
    });
  }
  refresh();
  redirect(`/planejamento?mes=${v.month}&removido=1`);
}

/** Salário líquido: vale a partir do mês (ou só nele, para 13º e bônus). */
export async function salvarRenda(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(z.object({ month: monthInput, amount: money, oneOff: z.literal("on").optional() }), formData);
  const oneOff = v.oneOff === "on";
  await getDb()
    .insert(incomes)
    .values({ userId, month: first(v.month), amount: v.amount, oneOff })
    .onConflictDoUpdate({ target: [incomes.userId, incomes.month, incomes.oneOff], set: { amount: v.amount } });
  refresh();
  redirect(`/planejamento?mes=${v.month}&salvo=1`);
}

/**
 * Leva as contas fixas e os limites por categoria cadastrados antes do
 * planejamento para linhas do plano, e apaga os registros antigos.
 */
export async function trazerCadastroAntigo(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(z.object({ month: monthInput }), formData);
  const db = getDb();
  const fixed = await db
    .select({
      id: fixedExpenses.id,
      name: fixedExpenses.name,
      amount: fixedExpenses.amount,
      dueDay: fixedExpenses.dueDay,
      categoryId: fixedExpenses.categoryId,
      startMonth: fixedExpenses.startMonth,
      endMonth: fixedExpenses.endMonth,
    })
    .from(fixedExpenses)
    .where(eq(fixedExpenses.userId, userId));
  const limits = await db
    .select({ categoryId: budgets.categoryId, category: categories.name, month: budgets.month, amount: budgets.limitAmount })
    .from(budgets)
    .innerJoin(categories, eq(budgets.categoryId, categories.id))
    .where(eq(budgets.userId, userId))
    .orderBy(budgets.month);
  const [{ top }] = await db.select({ top: max(planLines.position) }).from(planLines).where(eq(planLines.userId, userId));
  let position = top ?? 0;

  await db.transaction(async (tx) => {
    for (const f of fixed) {
      const start = f.startMonth ? first(monthOf(f.startMonth)) : first(v.month);
      const [line] = await tx
        .insert(planLines)
        .values({
          userId,
          group: "fixas",
          section: "Contas fixas",
          name: f.name,
          position: ++position,
          payment: "outside",
          categoryId: f.categoryId,
          dueDay: f.dueDay,
          startMonth: start,
          endMonth: f.endMonth ? first(monthOf(f.endMonth)) : null,
        })
        .returning({ id: planLines.id });
      await tx.insert(planAmounts).values({ lineId: line.id, month: start, amount: f.amount });
    }
    const byCategory = new Map<string, typeof limits>();
    for (const b of limits) byCategory.set(b.categoryId, [...(byCategory.get(b.categoryId) ?? []), b]);
    for (const list of byCategory.values()) {
      const start = first(monthOf(list[0].month));
      const [line] = await tx
        .insert(planLines)
        .values({
          userId,
          group: "fixas",
          section: "Cartão",
          name: translateCategory(list[0].category),
          position: ++position,
          payment: "card",
          categoryId: list[0].categoryId,
          startMonth: start,
        })
        .returning({ id: planLines.id });
      await tx.insert(planAmounts).values(list.map((b) => ({ lineId: line.id, month: first(monthOf(b.month)), amount: b.amount })));
    }
    await tx.delete(fixedExpenses).where(eq(fixedExpenses.userId, userId));
    await tx.delete(budgets).where(eq(budgets.userId, userId));
  });
  refresh();
  redirect(`/planejamento?mes=${v.month}&trazido=${fixed.length + byCategoryCount(limits)}`);
}

/** Muda a cada envio, para o formulário de nova linha recomeçar vazio. */
function submitMarker(): string {
  return Date.now().toString(36);
}

function byCategoryCount(rows: { categoryId: string }[]): number {
  return new Set(rows.map((r) => r.categoryId)).size;
}
