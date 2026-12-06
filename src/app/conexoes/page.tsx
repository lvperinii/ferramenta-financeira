import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { and, desc, eq, inArray, isNotNull, max } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, connections, transactions, webhookEvents } from "@/db/schema";
import { invertsTransaction } from "@/lib/finance/core";
import { cardSignInversion } from "@/lib/finance/load";
import { getServerEnv } from "@/lib/env";
import { formatBRL } from "@/lib/money";
import { pluggyWebhookUrl } from "@/lib/pluggy";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";
import { AppHeader } from "../components/AppHeader";
import { ConnectBank } from "../components/ConnectBank";
import { ConnectionActions } from "../components/ConnectionActions";
import ui from "../ui.module.css";
import { translateCategory } from "@/lib/finance/categories-pt";

const STATUS_LABEL: Record<string, string> = {
  UPDATED: "Atualizado",
  UPDATING: "Atualizando…",
  MERGING: "Atualizando…",
  WAITING_USER_INPUT: "Aguardando sua confirmação no banco",
  WAITING_USER_ACTION: "Aguardando uma ação sua no banco",
  LOGIN_ERROR: "A conexão expirou: reconecte",
  OUTDATED: "A última atualização falhou: reconecte ou tente de novo",
};
const NEEDS_RECONNECT = new Set(["LOGIN_ERROR", "WAITING_USER_INPUT", "WAITING_USER_ACTION", "OUTDATED"]);

const dateTime = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
const dateOnly = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });

async function Conexoes() {
  // Depende da requisição (sessão e banco): nada é pré-renderizado.
  await connection();
  // Verificação definitiva no servidor (o proxy é só uma pré-checagem).
  const email = await getSessionEmail();
  if (!email) redirect("/login");

  const env = getServerEnv();
  // Só indica se há URL de webhook; nunca exibe a URL (ela contém o segredo).
  const webhookConfigured = pluggyWebhookUrl() !== undefined;
  const userId = await getOrCreateUserId(email);
  const db = getDb();

  // Todas as consultas filtram pelo usuário logado.
  const myConnections = await db.select().from(connections).where(eq(connections.userId, userId)).orderBy(connections.createdAt);

  const myAccounts = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      balance: accounts.balance,
      currencyCode: accounts.currencyCode,
      connectorName: connections.connectorName,
      connectionId: accounts.connectionId,
    })
    .from(accounts)
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(eq(connections.userId, userId))
    .orderBy(connections.connectorName, accounts.name);

  // Nome de cada conexão pelos cartões/contas dela ("MeuPluggy" sozinho não diz qual banco é).
  const namesByConnection = new Map<string, string[]>();
  for (const a of myAccounts) namesByConnection.set(a.connectionId, [...(namesByConnection.get(a.connectionId) ?? []), a.name]);

  // Último aviso (webhook) recebido de cada conexão do usuário.
  const itemIds = myConnections.map((c) => c.pluggyItemId);
  const lastWebhook = new Map(
    itemIds.length === 0
      ? []
      : (
          await db
            .select({ itemId: webhookEvents.itemId, at: max(webhookEvents.receivedAt) })
            .from(webhookEvents)
            .where(and(isNotNull(webhookEvents.itemId), inArray(webhookEvents.itemId, itemIds)))
            .groupBy(webhookEvents.itemId)
        ).map((r) => [r.itemId, r.at]),
  );

  const recent = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      amount: transactions.amount,
      currencyCode: transactions.currencyCode,
      category: transactions.pluggyCategory,
      accountId: accounts.id,
      accountType: accounts.type,
      totalInstallments: transactions.totalInstallments,
      accountName: accounts.name,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(eq(connections.userId, userId))
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
    .limit(20);

  // Cartões: compra aparece positiva (aumenta a dívida) e estorno negativo,
  // já corrigindo bancos que mandam o sinal invertido.
  const inverted = await cardSignInversion(userId);
  const shown = recent.map((t) => {
    if (t.accountType !== "CREDIT") return { ...t, display: t.amount, good: !t.amount.startsWith("-") };
    const flip = !invertsTransaction(inverted.get(t.accountId), t.totalInstallments);
    const display = flip ? (t.amount.startsWith("-") ? t.amount.slice(1) : `-${t.amount}`) : t.amount;
    return { ...t, display, good: display.startsWith("-") };
  });

  return (
    <>
      <div className={ui.pageHead}>
        <div>
          <h1>Conexões</h1>
          <p className={ui.lede}>
            Os bancos e cartões ligados via Open Finance. A Pluggy coleta os dados de cada banco periodicamente; Sincronizar agora busca aqui o que ela já tem.
          </p>
        </div>
        <ConnectBank includeSandbox={env.PLUGGY_INCLUDE_SANDBOX} />
      </div>

      <p className={`${ui.small} ${webhookConfigured ? ui.muted : ui.warn}`}>
        {webhookConfigured
          ? "Atualização automática ativa: quando a Pluggy coletar dados novos, o app busca sozinho."
          : "Atualização automática desligada. Cadastre APP_URL (https://…) e PLUGGY_WEBHOOK_SECRET na Vercel; até lá, use Sincronizar agora."}
      </p>

      <section className={ui.section} aria-labelledby="bancos">
        <div className={ui.sectionHead}>
          <h2 id="bancos">Bancos</h2>
          <p className={ui.note}>
            {myConnections.length} {myConnections.length === 1 ? "banco conectado" : "bancos conectados"}
          </p>
        </div>
        {myConnections.length === 0 ? (
          <p className={ui.empty}>Nenhum banco conectado. Use Conectar banco e escolha MeuPluggy para trazer seus bancos.</p>
        ) : (
          <div>
            {myConnections.map((c) => (
              <div key={c.id} className={ui.bankRow}>
                <div>
                  <strong>{namesByConnection.get(c.id)?.join(", ") ?? c.connectorName ?? "Banco"}</strong>
                  {namesByConnection.has(c.id) && c.connectorName && <span className={ui.cellSub}>via {c.connectorName}</span>}
                  <span className={`${ui.cellSub} ${NEEDS_RECONNECT.has(c.status) ? ui.warn : ""}`}>{STATUS_LABEL[c.status] ?? c.status}</span>
                </div>
                <div className={ui.small}>
                  <span className={ui.muted}>Coletado pela Pluggy em </span>
                  {c.pluggyUpdatedAt ? dateTime.format(c.pluggyUpdatedAt) : "data desconhecida"}
                  <br />
                  <span className={ui.muted}>Sincronizado aqui em </span>
                  {c.lastSyncedAt ? dateTime.format(c.lastSyncedAt) : "nunca"}
                  <details className={ui.diag}>
                    <summary>Diagnóstico da atualização</summary>
                    <ul>
                      <li>
                        Aviso automático (webhook):{" "}
                        {c.webhookRegistered === null
                          ? "ainda não verificado (use Sincronizar agora)"
                          : c.webhookRegistered
                            ? "registrado"
                            : "não registrado nesta conexão (Sincronizar agora registra)"}
                      </li>
                      <li>Último aviso recebido: {lastWebhook.get(c.pluggyItemId) ? dateTime.format(lastWebhook.get(c.pluggyItemId)!) : "nenhum"}</li>
                      <li>Próxima atualização agendada pela Pluggy: {c.nextAutoSyncAt ? dateTime.format(c.nextAutoSyncAt) : "nenhuma"}</li>
                      <li>
                        Último pedido de atualização feito pelo app:{" "}
                        {c.lastUpdateRequestAt
                          ? `${dateTime.format(c.lastUpdateRequestAt)}${c.lastUpdateRequestError ? `, recusado: ${c.lastUpdateRequestError}` : ", aceito"}`
                          : "nenhum ainda"}
                      </li>
                    </ul>
                  </details>
                </div>
                <div className={ui.bankActions}>
                  {NEEDS_RECONNECT.has(c.status) && <ConnectBank includeSandbox={env.PLUGGY_INCLUDE_SANDBOX} connectionId={c.id} label="Reconectar" />}
                  <ConnectionActions connectionId={c.id} connectorName={c.connectorName ?? "este banco"} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className={ui.split}>
        <section className={ui.section} aria-labelledby="contas">
          <div className={ui.sectionHead}>
            <h2 id="contas">Contas e cartões</h2>
          </div>
          {myAccounts.length === 0 ? (
            <p className={ui.empty}>As contas aparecem aqui depois da primeira sincronização.</p>
          ) : (
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Conta</th>
                  <th className={ui.num}>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {myAccounts.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {a.name}
                      <span className={ui.cellSub}>
                        {a.connectorName ?? "—"}
                        {a.type === "CREDIT" ? ", cartão de crédito" : ""}
                      </span>
                    </td>
                    <td className={ui.num}>{formatBRL(a.balance, a.currencyCode)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className={ui.section} aria-labelledby="ultimas">
          <div className={ui.sectionHead}>
            <h2 id="ultimas">Últimos lançamentos</h2>
            <p className={ui.note}>Nos cartões, compras positivas e estornos negativos.</p>
          </div>
          {shown.length === 0 ? (
            <p className={ui.empty}>Nenhum lançamento ainda.</p>
          ) : (
            <table className={ui.table}>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.id}>
                    <td className={ui.num} style={{ textAlign: "left", width: 56 }}>
                      {dateOnly.format(new Date(`${t.date}T00:00:00Z`))}
                    </td>
                    <td>
                      <span className={ui.truncate}>{t.description}</span>
                      <span className={ui.cellSub}>
                        {t.accountName}
                        {t.category ? `, ${translateCategory(t.category)}` : ""}
                      </span>
                    </td>
                    <td className={`${ui.num} ${t.good ? ui.positive : t.accountType === "CREDIT" ? "" : ui.negative}`}>{formatBRL(t.display, t.currencyCode)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}

async function Header() {
  await connection();
  const email = await getSessionEmail();
  return email ? <AppHeader current="/conexoes" email={email} /> : null;
}

export default function Page() {
  return (
    <div className={ui.page}>
      <Suspense fallback={null}>
        <Header />
      </Suspense>
      <main id="conteudo">
        <Suspense fallback={<p className={ui.empty}>Carregando…</p>}>
          <Conexoes />
        </Suspense>
      </main>
    </div>
  );
}
