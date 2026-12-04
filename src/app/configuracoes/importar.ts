"use server";

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { billImports, cards, importedTransactions } from "@/db/schema";
import { centsToMoney } from "@/lib/finance/core";
import { pdfLines, sha256, xlsxFirstSheet } from "@/lib/finance/imports/extract";
import { ImportError, type ParsedBill, parseC6, parseMercadoPago, withOccurrences } from "@/lib/finance/imports/parse";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";

const MAX_BYTES = 4 * 1024 * 1024;

async function requireUserId(): Promise<string> {
  const email = await getSessionEmail();
  if (!email) throw new Error("Não autenticado");
  return getOrCreateUserId(email);
}

function back(params: Record<string, string>): never {
  redirect(`/configuracoes?${new URLSearchParams(params).toString()}#importar`);
}

const formSchema = z.object({
  cardId: z.uuid("Escolha o cartão desta fatura."),
  password: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v ? v : null)),
});

/** Detecta o formato pelo conteúdo, não pelo nome do arquivo. */
async function readBill(bytes: Buffer, password: string | null): Promise<ParsedBill> {
  const head = bytes.subarray(0, 8);
  if (head.subarray(0, 4).toString("latin1") === "%PDF") return parseMercadoPago(await pdfLines(new Uint8Array(bytes)));
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isCfb = head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  if (isZip || isCfb) {
    const sheet = xlsxFirstSheet(bytes, password);
    return parseC6(sheet.name, sheet.cells);
  }
  throw new ImportError("Formato não reconhecido. Envie a fatura do Mercado Pago em PDF ou a do C6 em Excel (.xlsx).");
}

/**
 * Importa uma fatura fechada. Só entram os lançamentos que ainda não existem:
 * a mesma compra na mesma parcela nunca é gravada duas vezes, e o mesmo
 * arquivo enviado de novo é recusado.
 */
export async function importarFatura(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const parsed = formSchema.safeParse({ cardId: formData.get("cardId"), password: formData.get("password") ?? undefined });
  if (!parsed.success) back({ erroImportacao: parsed.error.issues[0]?.message ?? "Dados inválidos." });
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) back({ erroImportacao: "Escolha o arquivo da fatura." });
  if (file.size > MAX_BYTES) back({ erroImportacao: "Arquivo grande demais (máximo de 4 MB)." });

  const db = getDb();
  const [card] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.id, parsed.data.cardId), eq(cards.userId, userId)))
    .limit(1);
  if (!card) back({ erroImportacao: "Cartão não encontrado." });

  const bytes = Buffer.from(await file.arrayBuffer());
  const fileHash = sha256(bytes);
  const [already] = await db
    .select({ id: billImports.id, dueDate: billImports.dueDate })
    .from(billImports)
    .where(and(eq(billImports.userId, userId), eq(billImports.fileHash, fileHash)))
    .limit(1);
  if (already) back({ erroImportacao: "Este arquivo já foi importado. Nada foi duplicado." });

  let bill: ParsedBill;
  try {
    bill = await readBill(bytes, parsed.data.password);
  } catch (error) {
    // Nunca registra o conteúdo do arquivo nem a senha.
    if (error instanceof ImportError) back({ erroImportacao: error.message });
    console.error("importarFatura: falha ao ler", error instanceof Error ? error.name : "unknown");
    back({ erroImportacao: "Não foi possível ler o arquivo. Confira se é a fatura original do banco." });
  }

  const keyed = withOccurrences(card.id, bill.rows).map(({ row, key }) => ({
    row,
    dedupeKey: createHash("sha256").update(`${userId}|${key}`).digest("hex"),
  }));

  const result = await db.transaction(async (tx) => {
    const [imp] = await tx
      .insert(billImports)
      .values({
        userId,
        cardId: card.id,
        issuer: bill.issuer,
        dueDate: bill.dueDate,
        closingDate: bill.closingDate,
        totalAmount: bill.totalCents === null ? null : centsToMoney(bill.totalCents),
        fileName: file.name.slice(0, 200),
        fileHash,
        rowsInserted: 0,
        rowsSkipped: 0,
      })
      .returning({ id: billImports.id });
    const inserted = await tx
      .insert(importedTransactions)
      .values(
        keyed.map(({ row, dedupeKey }) => ({
          userId,
          cardId: card.id,
          importId: imp.id,
          dueDate: bill.dueDate,
          purchaseDate: row.purchaseDate,
          description: row.description.slice(0, 200),
          // Mesma convenção de `transactions`: negativo = gasto.
          amount: centsToMoney(-row.cents),
          installmentNumber: row.installment,
          totalInstallments: row.totalInstallments,
          cardFinal: row.cardFinal,
          bankCategory: row.bankCategory,
          dedupeKey,
        })),
      )
      .onConflictDoNothing({ target: [importedTransactions.userId, importedTransactions.dedupeKey] })
      .returning({ id: importedTransactions.id });
    const skipped = keyed.length - inserted.length;
    if (inserted.length === 0) {
      // Nada novo (ex.: a mesma fatura baixada de novo): não registra outra importação.
      await tx.delete(billImports).where(eq(billImports.id, imp.id));
    } else {
      await tx.update(billImports).set({ rowsInserted: inserted.length, rowsSkipped: skipped }).where(eq(billImports.id, imp.id));
    }
    return { inserted: inserted.length, skipped };
  });

  refresh();
  back({
    importado: String(result.inserted),
    ignorado: String(result.skipped),
    vencimento: bill.dueDate,
    ...(bill.warnings.length ? { aviso: bill.warnings.join(" ") } : {}),
  });
}

const idOnly = z.object({ id: z.uuid("Registro inválido.") });

/** Desfaz uma importação: apaga a fatura importada e os lançamentos que vieram dela. */
export async function removerImportacao(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const r = idOnly.safeParse({ id: formData.get("id") });
  if (!r.success) back({ erroImportacao: "Registro inválido." });
  await getDb()
    .delete(billImports)
    .where(and(eq(billImports.id, r.data.id), eq(billImports.userId, userId)));
  refresh();
  back({ removido: "1" });
}
