"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { accounts, cards, connections, importedTransactions, planAssignments, planLines, planMemory, transactions } from "@/db/schema";
import { loadFinance } from "@/lib/finance/load";
import { assignEntries, merchantKey, txKeyOf } from "@/lib/finance/plan";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";

/*
 * Server Actions são endpoints públicos: toda ação confere a sessão, e a
 * compra, o cartão e a linha precisam ser do usuário logado.
 */

async function requireUserId(): Promise<string> {
  const email = await getSessionEmail();
  if (!email) throw new Error("Não autenticado");
  return getOrCreateUserId(email);
}

const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const filterInput = z.enum(["todas", "revisar", "sem-linha"]).optional();

function back(v: { cardId: string; month: string; filtro?: string }, extra: Record<string, string> = {}, anchor = ""): never {
  const q = new URLSearchParams({ cartao: v.cardId, mes: v.month, ...(v.filtro && v.filtro !== "todas" ? { filtro: v.filtro } : {}), ...extra });
  redirect(`/faturas?${q.toString()}${anchor}`);
}

/** Descrição da compra, só se ela for do usuário (Pluggy ou fatura importada). */
async function ownDescription(userId: string, txKey: string): Promise<string | null> {
  const db = getDb();
  if (txKey.startsWith("imp:")) {
    const id = txKey.slice(4);
    if (!z.uuid().safeParse(id).success) return null;
    const [row] = await db
      .select({ description: importedTransactions.description })
      .from(importedTransactions)
      .where(and(eq(importedTransactions.id, id), eq(importedTransactions.userId, userId)))
      .limit(1);
    return row?.description ?? null;
  }
  if (!z.uuid().safeParse(txKey).success) return null;
  const [row] = await db
    .select({ description: transactions.description })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(and(eq(transactions.id, txKey), eq(connections.userId, userId)))
    .limit(1);
  return row?.description ?? null;
}

async function ownLine(userId: string, lineId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: planLines.id })
    .from(planLines)
    .where(and(eq(planLines.id, lineId), eq(planLines.userId, userId)))
    .limit(1);
  return Boolean(row);
}

/** Grava a escolha desta compra e ensina o estabelecimento para os próximos meses. */
async function remember(userId: string, txKey: string, description: string, lineId: string) {
  const db = getDb();
  await db
    .insert(planAssignments)
    .values({ userId, txKey, lineId })
    .onConflictDoUpdate({ target: [planAssignments.userId, planAssignments.txKey], set: { lineId } });
  const key = merchantKey(description);
  if (key) {
    await db
      .insert(planMemory)
      .values({ userId, merchantKey: key, lineId })
      .onConflictDoUpdate({ target: [planMemory.userId, planMemory.merchantKey], set: { lineId, updatedAt: new Date() } });
  }
}

const assignSchema = z.object({
  cardId: z.uuid(),
  month: monthInput,
  filtro: filterInput,
  txKey: z.string().min(1).max(80),
  lineId: z.union([z.literal(""), z.uuid()]),
});

/** Escolhe a linha do planejamento de uma compra ("" = fora do planejamento). */
export async function escolherLinha(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const r = assignSchema.safeParse(Object.fromEntries(formData));
  if (!r.success) redirect("/faturas?erro=Dados%20inv%C3%A1lidos.");
  const v = r.data;
  const txKey = txKeyOf(v.txKey);
  const description = await ownDescription(userId, txKey);
  if (description === null) back(v, { erro: "Compra não encontrada." });
  const db = getDb();
  if (v.lineId === "") {
    // Fora do planejamento: esquece a escolha e o estabelecimento.
    await db.delete(planAssignments).where(and(eq(planAssignments.userId, userId), eq(planAssignments.txKey, txKey)));
    const key = merchantKey(description);
    if (key) await db.delete(planMemory).where(and(eq(planMemory.userId, userId), eq(planMemory.merchantKey, key)));
  } else {
    if (!(await ownLine(userId, v.lineId))) back(v, { erro: "Linha não encontrada." });
    await remember(userId, txKey, description, v.lineId);
  }
  refresh();
  back(v, { salvo: v.lineId === "" ? "fora" : "1" }, `#c-${encodeURIComponent(v.txKey)}`);
}

const confirmSchema = z.object({ cardId: z.uuid(), month: monthInput, filtro: filterInput });

/** Confirma de uma vez as sugestões (estabelecimentos parecidos) da fatura aberta. */
export async function confirmarSugestoes(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const r = confirmSchema.safeParse(Object.fromEntries(formData));
  if (!r.success) redirect("/faturas?erro=Dados%20inv%C3%A1lidos.");
  const v = r.data;
  const [card] = await getDb()
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.id, v.cardId), eq(cards.userId, userId)))
    .limit(1);
  if (!card) back(v, { erro: "Cartão não encontrado." });
  // Recalcula no servidor: nada do que veio do formulário decide a linha.
  const data = await loadFinance(userId);
  const entries = data.entries.filter((e) => e.cardId === card.id && e.month === v.month);
  const assigned = assignEntries(entries, data.plan, v.month, data.planAssign);
  let n = 0;
  for (const e of entries) {
    const a = assigned.get(e.id);
    if (a?.source !== "suggested" || !a.lineId) continue;
    await remember(userId, txKeyOf(e.id), e.description, a.lineId);
    n++;
  }
  refresh();
  back(v, { confirmadas: String(n) });
}
