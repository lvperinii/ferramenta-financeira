import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { categories } from "@/db/schema";
import { translateCategory } from "@/lib/finance/categories-pt";

/** Id da categoria do usuário com esse nome, criando-a se ainda não existir. */
export async function ensureCategoryId(userId: string, typed: string): Promise<string> {
  // Categorias sempre em português.
  const name = translateCategory(typed);
  const db = getDb();
  const [inserted] = await db
    .insert(categories)
    .values({ userId, name })
    .onConflictDoNothing({ target: [categories.userId, categories.name] })
    .returning({ id: categories.id });
  if (inserted) return inserted.id;
  const [existing] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.name, name)))
    .limit(1);
  if (!existing) throw new Error("Categoria não encontrada");
  return existing.id;
}
