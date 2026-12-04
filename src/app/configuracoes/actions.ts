"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { accounts, cards, categoryRules, connections } from "@/db/schema";
import { centsToMoney, parseUserAmount } from "@/lib/finance/core";
import { ensureCategoryId } from "@/lib/categories";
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

function fail(message: string): never {
  redirect(`/configuracoes?erro=${encodeURIComponent(message)}`);
}

const text = (max = 80) => z.string().trim().min(1).max(max);
const optionalText = (max = 80) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v));
const day = z.coerce.number().int().min(1).max(31);
const amount = z.string().transform((v, ctx) => {
  const cents = parseUserAmount(v);
  if (cents === null) {
    ctx.addIssue({ code: "custom", message: "Valor inválido (use, por exemplo, 1.234,56)" });
    return z.NEVER;
  }
  return centsToMoney(cents);
});

function parse<T extends z.ZodType>(schema: T, formData: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(formData));
  if (!r.success) fail(r.error.issues[0]?.message ?? "Dados inválidos.");
  return r.data;
}

const uuid = () => z.uuid("Registro inválido.");
const idOnly = z.object({ id: uuid() });

// ---------------------------------------------------------------- Cartões

const cardSchema = z.object({
  id: z.union([z.literal(""), uuid()]),
  accountId: z.union([z.literal(""), uuid()]),
  name: text(),
  bank: optionalText(),
  issuer: optionalText(),
  closingDay: day,
  dueDay: day,
  closingDayGoesTo: z.enum(["next", "current"]),
  installmentDateMode: z.enum(["purchase", "posting"]),
  signMode: z.enum(["auto", "normal", "inverted"]),
  reserve: z.literal("on").optional(),
  creditLimit: z
    .union([z.literal(""), amount])
    .optional()
    .transform((v) => (v ? v : null)),
  rewards: optionalText(120),
});

export async function salvarCartao(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(cardSchema, formData);
  const db = getDb();

  let accountId: string | null = null;
  if (v.accountId) {
    // A conta precisa ser um cartão de uma conexão sua.
    const [own] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .innerJoin(connections, eq(accounts.connectionId, connections.id))
      .where(and(eq(accounts.id, v.accountId), eq(connections.userId, userId), eq(accounts.type, "CREDIT")))
      .limit(1);
    if (!own) fail("Conta de cartão não encontrada.");
    accountId = own.id;
  }

  const values = {
    userId,
    accountId,
    name: v.name,
    bank: v.bank,
    issuer: v.issuer,
    closingDay: v.closingDay,
    dueDay: v.dueDay,
    closingDayGoesTo: v.closingDayGoesTo,
    installmentDateMode: v.installmentDateMode,
    signMode: v.signMode,
    reserve: v.reserve === "on",
    creditLimit: v.creditLimit,
    rewards: v.rewards,
  };
  try {
    if (v.id) {
      await db.update(cards).set(values).where(and(eq(cards.id, v.id), eq(cards.userId, userId)));
    } else {
      await db.insert(cards).values(values);
    }
  } catch {
    fail("Essa conta da Pluggy já está ligada a outro cartão.");
  }
  refresh();
}

export async function removerCartao(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const { id } = parse(idOnly, formData);
  await getDb().delete(cards).where(and(eq(cards.id, id), eq(cards.userId, userId)));
  refresh();
}

// ---------------------------------------------------------------- Regras de categoria

const ruleSchema = z.object({ matchType: z.enum(["description", "pluggy_category"]), pattern: text(), category: text() });

export async function salvarRegra(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const v = parse(ruleSchema, formData);
  await getDb()
    .insert(categoryRules)
    .values({ userId, matchType: v.matchType, pattern: v.pattern, categoryId: await ensureCategoryId(userId, v.category) });
  refresh();
}

export async function removerRegra(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const { id } = parse(idOnly, formData);
  await getDb().delete(categoryRules).where(and(eq(categoryRules.id, id), eq(categoryRules.userId, userId)));
  refresh();
}
