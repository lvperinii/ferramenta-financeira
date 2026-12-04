import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { categories, planActuals, planAmounts, planAssignments, planLines, planMemory } from "@/db/schema";
import { monthOf, parseCents } from "./core";
import { translateCategory } from "./categories-pt";
import { isPlanGroup, type PlanAssignments, type PlanLine } from "./plan";

/** Todas as linhas do planejamento do usuário, com valores e realizados. Toda consulta filtra por `userId`. */
export async function loadPlanLines(userId: string): Promise<PlanLine[]> {
  const db = getDb();
  const [rows, amounts, actuals] = await Promise.all([
    db
      .select({
        id: planLines.id,
        group: planLines.group,
        section: planLines.section,
        name: planLines.name,
        position: planLines.position,
        payment: planLines.payment,
        category: categories.name,
        dueDay: planLines.dueDay,
        startMonth: planLines.startMonth,
        endMonth: planLines.endMonth,
      })
      .from(planLines)
      .leftJoin(categories, eq(planLines.categoryId, categories.id))
      .where(eq(planLines.userId, userId))
      .orderBy(planLines.position, planLines.createdAt),
    db
      .select({ lineId: planAmounts.lineId, month: planAmounts.month, amount: planAmounts.amount })
      .from(planAmounts)
      .innerJoin(planLines, eq(planAmounts.lineId, planLines.id))
      .where(eq(planLines.userId, userId)),
    db
      .select({ lineId: planActuals.lineId, month: planActuals.month, amount: planActuals.amount })
      .from(planActuals)
      .innerJoin(planLines, eq(planActuals.lineId, planLines.id))
      .where(eq(planLines.userId, userId)),
  ]);
  return rows.map((r) => ({
    id: r.id,
    group: isPlanGroup(r.group) ? r.group : "fixas",
    section: r.section,
    name: r.name,
    position: r.position,
    payment: r.payment === "card" ? "card" : "outside",
    category: r.category ? translateCategory(r.category) : null,
    dueDay: r.dueDay,
    startMonth: monthOf(r.startMonth),
    endMonth: r.endMonth ? monthOf(r.endMonth) : null,
    amounts: amounts.filter((a) => a.lineId === r.id).map((a) => ({ month: monthOf(a.month), cents: parseCents(a.amount) })),
    actuals: new Map(actuals.filter((a) => a.lineId === r.id).map((a) => [monthOf(a.month), parseCents(a.amount)])),
  }));
}

/** Escolhas feitas compra a compra e a memória por estabelecimento. Filtra por `userId`. */
export async function loadPlanAssignments(userId: string): Promise<PlanAssignments> {
  const db = getDb();
  const [manual, memory] = await Promise.all([
    db.select({ txKey: planAssignments.txKey, lineId: planAssignments.lineId }).from(planAssignments).where(eq(planAssignments.userId, userId)),
    db
      .select({ key: planMemory.merchantKey, lineId: planMemory.lineId })
      .from(planMemory)
      .where(eq(planMemory.userId, userId))
      .orderBy(desc(planMemory.updatedAt)),
  ]);
  return { manual: new Map(manual.map((m) => [m.txKey, m.lineId])), memory };
}
