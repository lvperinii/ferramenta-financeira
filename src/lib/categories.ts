import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { categories } from "@/db/schema";

/** Id da categoria do usuário com esse nome, criando-a se ainda não existir. */
export async function ensureCategoryId(userId: string, name: string): Promise<string> {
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
