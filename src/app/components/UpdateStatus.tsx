import "server-only";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, connections } from "@/db/schema";
import { dayInSaoPaulo, freshness } from "@/lib/finance/freshness";
import { getOrCreateUserId } from "@/lib/users";
import st from "./UpdateStatus.module.css";

const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
const dayTime = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

/** Selo no cabeçalho: os dados dos bancos de hoje já chegaram? Só lê as conexões do usuário logado. */
export async function UpdateStatus({ email }: { email: string }) {
  const userId = await getOrCreateUserId(email);
  const db = getDb();
  const rows = await db
    .select({ id: connections.id, name: connections.connectorName, status: connections.status, collectedAt: connections.pluggyUpdatedAt, syncedAt: connections.lastSyncedAt })
    .from(connections)
    .where(eq(connections.userId, userId));
  // Nome pelos cartões/contas da conexão ("MeuPluggy" sozinho não diz qual banco é).
  const accs = await db
    .select({ connectionId: accounts.connectionId, name: accounts.name })
    .from(accounts)
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(eq(connections.userId, userId));
  const names = new Map<string, string[]>();
  for (const a of accs) names.set(a.connectionId, [...(names.get(a.connectionId) ?? []), a.name]);
  const f = freshness(
    rows.map((r) => ({ ...r, name: names.get(r.id)?.join(", ") ?? r.name ?? "Banco" })),
    dayInSaoPaulo(new Date()),
  );
  if (f.level === "none") return null;

  const label =
    f.level === "ok"
      ? `Atualizado hoje${f.latestToday ? ` às ${time.format(f.latestToday)}` : ""}`
      : f.level === "problem"
        ? "Conexão precisa de atenção"
        : f.updatedToday === 0
          ? "Ainda não atualizou hoje"
          : `${f.updatedToday} de ${f.total} bancos atualizados hoje`;

  return (
    <details className={`${st.status} ${st[f.level]}`}>
      <summary aria-label={`Atualização dos dados: ${label}`}>
        <span className={st.dot} aria-hidden="true" />
        {label}
      </summary>
      <div className={st.panel}>
        <p className={st.note}>Os bancos enviam dados novos uma vez por dia; o app busca sozinho quando chegam.</p>
        <ul>
          {f.items.map((i, n) => (
            <li key={`${i.name}-${n}`}>
              <span className={st.mark} aria-hidden="true">
                {i.problem ? "!" : i.today ? "✓" : "…"}
              </span>
              <span>
                <strong>{i.name}</strong>
                <span className={st.sub}>
                  {i.problem
                    ? "precisa reconectar ou confirmar no banco"
                    : i.at
                      ? `${i.today ? "hoje" : "último"}: ${i.today ? time.format(i.at) : dayTime.format(i.at)}${i.basis === "leitura" ? " (o banco não informa a hora da coleta; é a hora em que o app leu)" : ""}`
                      : "ainda sem dados"}
                </span>
              </span>
            </li>
          ))}
        </ul>
        <Link href="/conexoes">Ver conexões</Link>
      </div>
    </details>
  );
}
