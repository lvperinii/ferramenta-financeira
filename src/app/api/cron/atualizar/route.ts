import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { getDb } from "@/db";
import { connections } from "@/db/schema";
import { getServerEnv } from "@/lib/env";
import { requestBankUpdate, syncConnection } from "@/lib/sync";

export const maxDuration = 60;

/** Compara segredos em tempo constante (hash antes, para tamanhos iguais). */
function secretMatches(received: string, expected: string): boolean {
  const a = createHash("sha256").update(received).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Rotina diária (Vercel Cron, ver vercel.json). A Vercel chama com
 * "Authorization: Bearer <CRON_SECRET>"; sem o segredo configurado a rota não existe.
 * Para cada conexão: lê o que a Pluggy já tem e, em seguida, pede uma nova
 * coleta no banco (o resultado chega pelo webhook ou na leitura do dia seguinte).
 */
export async function GET(request: Request) {
  // Sempre na hora da chamada: nunca pré-gerada no build.
  await connection();
  const expected = getServerEnv().CRON_SECRET;
  const auth = request.headers.get("authorization") ?? "";
  if (!expected || !secretMatches(auth, `Bearer ${expected}`)) {
    return new Response(null, { status: 404 });
  }

  const all = await getDb().select({ id: connections.id }).from(connections);
  let read = 0;
  let requested = 0;
  let failed = 0;
  for (const c of all) {
    try {
      const r = await syncConnection(c.id);
      if (r.status === "deleted") continue;
      if (r.status === "synced") read++;
    } catch (error) {
      failed++;
      console.error("cron: falha ao ler conexão", error instanceof Error ? error.name : "unknown");
    }
    const u = await requestBankUpdate(c.id);
    if (u.ok) requested++;
    else failed++;
  }
  // Só contagens: nenhum dado financeiro na resposta nem no log.
  return Response.json({ connections: all.length, read, requested, failed }, { headers: { "Cache-Control": "no-store" } });
}
