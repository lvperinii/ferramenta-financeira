import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { and, count, desc, eq, gte, isNotNull, max, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, billImports, budgets, cards, categories, categoryRules, connections, creditCardBills, fixedExpenses, incomes, transactions } from "@/db/schema";
import { addDays, invertsTransaction, isBillPayment, matchesBillTotal, monthOf, parseCents } from "@/lib/finance/core";
import { brlCents, dayLabel, monthLabel } from "@/lib/finance/format";
import { cardSignInversion, todaySaoPaulo } from "@/lib/finance/load";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";
import { AppHeader } from "../components/AppHeader";
import { ConfirmSubmit, SubmitButton } from "../components/ConfirmSubmit";
import ui from "../ui.module.css";
import c from "./configuracoes.module.css";
import {
  removerCartao,
  removerContaFixa,
  removerOrcamento,
  removerRegra,
  removerRenda,
  salvarCartao,
  salvarContaFixa,
  salvarOrcamento,
  salvarRegra,
  salvarRenda,
} from "./actions";
import { importarFatura, removerImportacao } from "./importar";

function signLabel(sign: { single: boolean; installment: boolean } | undefined): string {
  if (!sign || (!sign.single && !sign.installment)) return "normal";
  if (sign.single && sign.installment) return "invertido (corrigido)";
  return sign.single ? "à vista invertido (corrigido)" : "parcelas invertidas (corrigido)";
}

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;
type CardRow = typeof cards.$inferSelect;

const stampFmt = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const SECTIONS = [
  { id: "cartoes", label: "Cartões" },
  { id: "importar", label: "Importar fatura" },
  { id: "renda", label: "Renda" },
  { id: "fixas", label: "Contas fixas" },
  { id: "orcamento", label: "Orçamento" },
  { id: "categorias", label: "Categorias" },
  { id: "diagnostico", label: "Diagnóstico" },
] as const;

function Remove({ action, id, what }: { action: (f: FormData) => Promise<void>; id: string; what: string }) {
  return (
    <form action={action} className={c.inline}>
      <input type="hidden" name="id" value={id} />
      <ConfirmSubmit label="Remover" question={`Remover ${what}? Isso não pode ser desfeito.`} />
    </form>
  );
}

function CardForm({ card, creditAccounts }: { card?: CardRow; creditAccounts: { id: string; name: string; connectorName: string | null }[] }) {
  return (
    <form action={salvarCartao} className={ui.form} autoComplete="off">
      <input type="hidden" name="id" value={card?.id ?? ""} />
      <label>
        Nome
        <input name="name" required maxLength={80} defaultValue={card?.name ?? ""} placeholder="Ex.: Itaú Black…" />
      </label>
      <label>
        Conta vinda do banco
        <select name="accountId" defaultValue={card?.accountId ?? ""}>
          <option value="">Não ligar agora</option>
          {creditAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.connectorName ? ` (${a.connectorName})` : ""}
            </option>
          ))}
        </select>
      </label>
      <label>
        Dia do fechamento
        <input name="closingDay" type="number" inputMode="numeric" min={1} max={31} required defaultValue={card?.closingDay ?? ""} placeholder="Ex.: 25…" />
      </label>
      <label>
        Dia do vencimento
        <input name="dueDay" type="number" inputMode="numeric" min={1} max={31} required defaultValue={card?.dueDay ?? ""} placeholder="Ex.: 5…" />
      </label>
      <label>
        Banco
        <input name="bank" maxLength={80} defaultValue={card?.bank ?? ""} />
      </label>
      <label>
        Bandeira
        <input name="issuer" maxLength={80} defaultValue={card?.issuer ?? ""} />
      </label>
      <label>
        Limite total (R$)
        <input
          name="creditLimit"
          inputMode="decimal"
          maxLength={20}
          defaultValue={card?.creditLimit ? card.creditLimit.replace(".", ",") : ""}
          placeholder="Ex.: 10.000,00…"
        />
      </label>
      <label>
        Pontos ou cashback
        <input name="rewards" maxLength={120} defaultValue={card?.rewards ?? ""} placeholder="Ex.: 2,2 pontos por dólar…" />
      </label>
      <label className={ui.check}>
        <input name="reserve" type="checkbox" defaultChecked={card?.reserve ?? false} /> Cartão reserva (uso de vez em quando)
      </label>
      <details className={c.advanced}>
        <summary>Ajustes finos (só se os valores não baterem com a fatura)</summary>
        <div className={ui.form} style={{ marginTop: 12 }}>
          <label>
            Compra feita no dia do fechamento
            <select name="closingDayGoesTo" defaultValue={card?.closingDayGoesTo ?? "next"}>
              <option value="next">Vai para a próxima fatura</option>
              <option value="current">Entra na fatura que fecha</option>
            </select>
          </label>
          <label>
            Data das parcelas enviada pelo banco
            <select name="installmentDateMode" defaultValue={card?.installmentDateMode ?? "purchase"}>
              <option value="purchase">Data da compra original</option>
              <option value="posting">Data do mês em que caiu</option>
            </select>
          </label>
          <label>
            Sinal das compras
            <select name="signMode" defaultValue={card?.signMode ?? "auto"}>
              <option value="auto">Detectar automaticamente</option>
              <option value="normal">Banco manda compras como débito</option>
              <option value="inverted">Banco manda compras como crédito</option>
            </select>
          </label>
        </div>
      </details>
      <div className={ui.formActions}>
        <SubmitButton label={card ? "Salvar cartão" : "Adicionar cartão"} />
      </div>
    </form>
  );
}

async function Configuracoes({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const email = await getSessionEmail();
  if (!email) redirect("/login");
  const userId = await getOrCreateUserId(email);
  const db = getDb();
  const erro = (await searchParams).erro;
  const currentMonth = monthOf(todaySaoPaulo());

  const [myCards, creditAccounts, fixed, myIncomes, myBudgets, rules, pluggyCats] = await Promise.all([
    db.select().from(cards).where(eq(cards.userId, userId)).orderBy(cards.createdAt, cards.id),
    db
      .select({ id: accounts.id, name: accounts.name, connectorName: connections.connectorName })
      .from(accounts)
      .innerJoin(connections, eq(accounts.connectionId, connections.id))
      .where(and(eq(connections.userId, userId), eq(accounts.type, "CREDIT")))
      .orderBy(accounts.name),
    db
      .select({ id: fixedExpenses.id, name: fixedExpenses.name, amount: fixedExpenses.amount, dueDay: fixedExpenses.dueDay, startMonth: fixedExpenses.startMonth, endMonth: fixedExpenses.endMonth, category: categories.name })
      .from(fixedExpenses)
      .leftJoin(categories, eq(fixedExpenses.categoryId, categories.id))
      .where(eq(fixedExpenses.userId, userId))
      .orderBy(fixedExpenses.dueDay),
    db.select().from(incomes).where(eq(incomes.userId, userId)).orderBy(desc(incomes.month)),
    db
      .select({ id: budgets.id, month: budgets.month, amount: budgets.limitAmount, category: categories.name })
      .from(budgets)
      .innerJoin(categories, eq(budgets.categoryId, categories.id))
      .where(eq(budgets.userId, userId))
      .orderBy(categories.name, desc(budgets.month)),
    db
      .select({ id: categoryRules.id, matchType: categoryRules.matchType, pattern: categoryRules.pattern, category: categories.name })
      .from(categoryRules)
      .innerJoin(categories, eq(categoryRules.categoryId, categories.id))
      .where(eq(categoryRules.userId, userId))
      .orderBy(categoryRules.createdAt),
    db
      .selectDistinct({ name: transactions.pluggyCategory })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      .innerJoin(connections, eq(accounts.connectionId, connections.id))
      .where(and(eq(connections.userId, userId), isNotNull(transactions.pluggyCategory)))
      .orderBy(transactions.pluggyCategory),
  ]);

  // ---- Diagnóstico das conexões (só contagens, datas e status; nenhum valor) ----
  const myConnections = await db
    .select({ id: connections.id, connectorName: connections.connectorName, status: connections.status, executionStatus: connections.executionStatus, statusDetail: connections.statusDetail, lastSyncedAt: connections.lastSyncedAt, pluggyUpdatedAt: connections.pluggyUpdatedAt })
    .from(connections)
    .where(eq(connections.userId, userId))
    .orderBy(connections.createdAt);
  const accountStats = await db
    .select({
      id: accounts.id,
      connectionId: accounts.connectionId,
      name: accounts.name,
      type: accounts.type,
      txCount: count(transactions.id),
      lastTx: max(transactions.date),
      bills: sql<number>`(select count(*) from ${creditCardBills} where ${creditCardBills.accountId} = ${accounts.id})`.mapWith(Number),
    })
    .from(accounts)
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .leftJoin(transactions, eq(transactions.accountId, accounts.id))
    .where(eq(connections.userId, userId))
    .groupBy(accounts.id)
    .orderBy(accounts.name);
  const inverted = await cardSignInversion(userId);
  const cardByAccount = new Map(myCards.filter((c) => c.accountId).map((c) => [c.accountId, c.name]));
  const productLabel: Record<string, string> = { creditCards: "cartões", transactions: "transações" };

  // Maiores créditos (estornos ou pagamentos) por cartão nos últimos 90 dias,
  // já com a correção de sinal: mostra o que o app ignora e o que desconta.
  const creditRows = await db
    .select({
      accountId: transactions.accountId,
      date: transactions.date,
      description: transactions.description,
      amount: transactions.amount,
      totalInstallments: transactions.totalInstallments,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(and(eq(connections.userId, userId), eq(accounts.type, "CREDIT"), gte(transactions.date, addDays(todaySaoPaulo(), -90))));
  const billTotalsRows = await db
    .select({ accountId: creditCardBills.accountId, total: creditCardBills.totalAmount })
    .from(creditCardBills)
    .innerJoin(accounts, eq(creditCardBills.accountId, accounts.id))
    .innerJoin(connections, eq(accounts.connectionId, connections.id))
    .where(eq(connections.userId, userId));
  const billTotalsByAccount = new Map<string, number[]>();
  for (const b of billTotalsRows) {
    if (b.total === null) continue;
    const list = billTotalsByAccount.get(b.accountId) ?? [];
    list.push(Math.abs(parseCents(b.total)));
    billTotalsByAccount.set(b.accountId, list);
  }
  const creditsByAccount = new Map<string, { date: string; description: string; cents: number; payment: boolean }[]>();
  for (const r of creditRows) {
    const raw = parseCents(r.amount);
    const cents = invertsTransaction(inverted.get(r.accountId), r.totalInstallments) ? -raw : raw;
    if (cents <= 0) continue; // positivo depois da correção = crédito no cartão
    const list = creditsByAccount.get(r.accountId) ?? [];
    list.push({
      date: r.date,
      description: r.description,
      cents,
      payment: isBillPayment(r.description) || matchesBillTotal(cents, billTotalsByAccount.get(r.accountId) ?? []),
    });
    creditsByAccount.set(r.accountId, list);
  }
  for (const list of creditsByAccount.values()) list.sort((a, b) => b.cents - a.cents);

  const linkedName = (accountId: string | null) => creditAccounts.find((a) => a.id === accountId)?.name;
  const imports = await db
    .select({
      id: billImports.id,
      cardId: billImports.cardId,
      issuer: billImports.issuer,
      dueDate: billImports.dueDate,
      total: billImports.totalAmount,
      fileName: billImports.fileName,
      inserted: billImports.rowsInserted,
      skipped: billImports.rowsSkipped,
      createdAt: billImports.createdAt,
    })
    .from(billImports)
    .where(eq(billImports.userId, userId))
    .orderBy(desc(billImports.dueDate), desc(billImports.createdAt));
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);
  const importMsg = one("importado") === "0"
    ? `Nada novo nesta fatura: os ${one("ignorado")} lançamentos já estavam no sistema.`
    : one("importado")
    ? `Fatura de vencimento ${dayLabel(one("vencimento") ?? "")} importada: ${one("importado")} lançamentos novos${Number(one("ignorado")) > 0 ? `, ${one("ignorado")} já existiam e foram ignorados` : ""}.`
    : one("removido")
      ? "Importação desfeita: a fatura e os lançamentos dela foram removidos."
      : null;
  const cardName = (id: string) => myCards.find((x) => x.id === id)?.name ?? "Cartão";

  return (
    <>
      <div className={ui.pageHead}>
        <div>
          <h1>Cartões e orçamento</h1>
          <p className={ui.lede}>O que o painel precisa saber: quando cada cartão fecha e vence, quanto entra por mês, o que você paga fora do cartão e quanto quer gastar por categoria.</p>
        </div>
      </div>
      {typeof erro === "string" && (
        <p className={`${ui.callout} ${ui.calloutError}`} role="alert">
          {erro}
        </p>
      )}

      <div className={c.layout}>
        <nav className={c.toc} aria-label="Seções desta página">
          {SECTIONS.map((x) => (
            <a key={x.id} href={`#${x.id}`}>
              {x.label}
            </a>
          ))}
        </nav>

        <div className={c.content}>
          <section id="cartoes" className={c.block} aria-labelledby="h-cartoes">
            <div className={ui.sectionHead}>
              <h2 id="h-cartoes">Cartões</h2>
              <p className={ui.note}>O fechamento e o vencimento decidem em que mês cada compra é paga.</p>
            </div>
            {myCards.length === 0 && <p className={ui.empty}>Nenhum cartão cadastrado ainda. Comece pelo cartão que você mais usa.</p>}
            {myCards.map((card) => (
              <div key={card.id} className={c.item}>
                <div className={c.itemHead}>
                  <div>
                    <strong>{card.name}</strong>
                    <span className={ui.cellSub}>
                      Fecha dia {card.closingDay} e vence dia {card.dueDay}.{card.reserve ? " Cartão reserva." : ""}{" "}
                      {card.accountId ? (
                        `Ligado a ${linkedName(card.accountId) ?? "uma conta do banco"}.`
                      ) : imports.some((i) => i.cardId === card.id) ? (
                        "Faturas importadas por arquivo."
                      ) : (
                        <span className={ui.warn}>Sem conexão com o banco: importe as faturas abaixo.</span>
                      )}
                    </span>
                  </div>
                  <Remove action={removerCartao} id={card.id} what={`o cartão ${card.name}`} />
                </div>
                <details className={c.edit}>
                  <summary>Editar</summary>
                  <CardForm card={card} creditAccounts={creditAccounts} />
                </details>
              </div>
            ))}
            <details className={c.add} open={myCards.length === 0}>
              <summary>Adicionar cartão</summary>
              <CardForm creditAccounts={creditAccounts} />
            </details>
          </section>

          <section id="importar" className={c.block} aria-labelledby="h-importar">
            <div className={ui.sectionHead}>
              <h2 id="h-importar">Importar fatura fechada</h2>
              <p className={ui.note}>Para cartões sem conexão com o banco. Hoje: Mercado Pago (PDF) e C6 (Excel).</p>
            </div>
            {importMsg && (
              <p className={ui.callout} role="status">
                {importMsg}
              </p>
            )}
            {one("aviso") && (
              <p className={ui.callout} role="status">
                {one("aviso")}
              </p>
            )}
            {one("erroImportacao") && (
              <p className={`${ui.callout} ${ui.calloutError}`} role="alert">
                {one("erroImportacao")}
              </p>
            )}
            {myCards.length === 0 ? (
              <p className={ui.empty}>Cadastre o cartão primeiro, em Cartões, e depois importe a fatura dele.</p>
            ) : (
              <form action={importarFatura} className={`${ui.form} ${c.inlineForm}`} autoComplete="off">
                <label>
                  Cartão
                  <select name="cardId" required defaultValue="">
                    <option value="" disabled>
                      Escolha o cartão…
                    </option>
                    {myCards.map((card) => (
                      <option key={card.id} value={card.id}>
                        {card.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Arquivo da fatura
                  <input name="file" type="file" required accept=".pdf,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
                </label>
                <label>
                  Senha do arquivo (se tiver)
                  <input name="password" type="password" autoComplete="off" spellCheck={false} placeholder="Só para Excel com senha…" />
                </label>
                <div>
                  <SubmitButton label="Importar fatura" pendingLabel="Importando…" />
                </div>
              </form>
            )}
            <p className={ui.note} style={{ marginTop: 10 }}>
              Pode importar a mesma fatura de novo sem medo: lançamentos que já existem são ignorados, e as parcelas novas de cada mês entram sozinhas. O arquivo e a senha não são guardados.
            </p>
            {imports.length > 0 && (
              <div className={ui.scrollX} style={{ marginTop: 14 }}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Fatura</th>
                      <th className={ui.num}>Total</th>
                      <th className={ui.num}>Novos</th>
                      <th className={ui.num}>Já existiam</th>
                      <th aria-label="Ações" />
                    </tr>
                  </thead>
                  <tbody>
                    {imports.map((imp) => (
                      <tr key={imp.id}>
                        <td>
                          {cardName(imp.cardId)}, vence {dayLabel(imp.dueDate)}
                          <span className={ui.cellSub}>
                            {imp.fileName}, importado em {stampFmt.format(imp.createdAt)}
                          </span>
                        </td>
                        <td className={ui.num}>{imp.total ? brlCents(parseCents(imp.total)) : "—"}</td>
                        <td className={ui.num}>{imp.inserted}</td>
                        <td className={ui.num}>{imp.skipped}</td>
                        <td className={c.actionCell}>
                          <form action={removerImportacao} className={c.inline}>
                            <input type="hidden" name="id" value={imp.id} />
                            <ConfirmSubmit label="Desfazer" question="Desfazer esta importação? A fatura e os lançamentos que entraram com ela serão removidos." />
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section id="renda" className={c.block} aria-labelledby="h-renda">
            <div className={ui.sectionHead}>
              <h2 id="h-renda">Renda</h2>
              <p className={ui.note}>Vale do mês informado em diante. Para 13º ou bônus, marque só neste mês.</p>
            </div>
            {myIncomes.length > 0 && (
              <table className={ui.table}>
                <tbody>
                  {myIncomes.map((i) => (
                    <tr key={i.id}>
                      <td>
                        {i.oneOff ? "Só em " : "A partir de "}
                        {monthLabel(monthOf(i.month))}
                      </td>
                      <td className={ui.num}>{brlCents(parseCents(i.amount))}</td>
                      <td className={c.actionCell}>
                        <Remove action={removerRenda} id={i.id} what="esta renda" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <form action={salvarRenda} className={`${ui.form} ${c.inlineForm}`} autoComplete="off">
              <label>
                Mês
                <input name="month" type="month" pattern="\d{4}-\d{2}" placeholder="AAAA-MM…" required defaultValue={currentMonth} />
              </label>
              <label>
                Valor em reais
                <input name="amount" inputMode="decimal" required placeholder="Ex.: 15.000,00…" />
              </label>
              <label className={ui.check}>
                <input name="oneOff" type="checkbox" /> Só neste mês
              </label>
              <div>
                <SubmitButton label="Salvar renda" />
              </div>
            </form>
          </section>

          <section id="fixas" className={c.block} aria-labelledby="h-fixas">
            <div className={ui.sectionHead}>
              <h2 id="h-fixas">Contas fixas</h2>
              <p className={ui.note}>O que você paga fora do cartão todo mês.</p>
            </div>
            {fixed.length > 0 && (
              <table className={ui.table}>
                <tbody>
                  {fixed.map((f) => (
                    <tr key={f.id}>
                      <td>
                        {f.name}
                        <span className={ui.cellSub}>
                          {f.category ?? "Contas fixas"}, vence dia {f.dueDay}
                          {f.startMonth ? `, de ${monthLabel(monthOf(f.startMonth))}` : ""}
                          {f.endMonth ? ` até ${monthLabel(monthOf(f.endMonth))}` : ""}
                        </span>
                      </td>
                      <td className={ui.num}>{brlCents(parseCents(f.amount))}</td>
                      <td className={c.actionCell}>
                        <Remove action={removerContaFixa} id={f.id} what={`a conta ${f.name}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <details className={c.add} open={fixed.length === 0}>
              <summary>Adicionar conta fixa</summary>
              <form action={salvarContaFixa} className={ui.form} autoComplete="off">
                <label>
                  Nome
                  <input name="name" required maxLength={80} placeholder="Ex.: Aluguel…" />
                </label>
                <label>
                  Valor em reais
                  <input name="amount" inputMode="decimal" required placeholder="Ex.: 3.500,00…" />
                </label>
                <label>
                  Dia do vencimento
                  <input name="dueDay" type="number" inputMode="numeric" min={1} max={31} required />
                </label>
                <label>
                  Categoria
                  <input name="category" required maxLength={80} list="categorias" placeholder="Ex.: Moradia…" />
                </label>
                <label>
                  Começa em (opcional)
                  <input name="startMonth" type="month" pattern="\d{4}-\d{2}" placeholder="AAAA-MM…" />
                </label>
                <label>
                  Termina em (opcional)
                  <input name="endMonth" type="month" pattern="\d{4}-\d{2}" placeholder="AAAA-MM…" />
                </label>
                <div className={ui.formActions}>
                  <SubmitButton label="Adicionar conta fixa" />
                </div>
              </form>
            </details>
          </section>

          <section id="orcamento" className={c.block} aria-labelledby="h-orcamento">
            <div className={ui.sectionHead}>
              <h2 id="h-orcamento">Orçamento por categoria</h2>
              <p className={ui.note}>Cada limite vale do mês informado até você definir outro.</p>
            </div>
            {myBudgets.length > 0 && (
              <table className={ui.table}>
                <tbody>
                  {myBudgets.map((b) => (
                    <tr key={b.id}>
                      <td>
                        {b.category}
                        <span className={ui.cellSub}>a partir de {monthLabel(monthOf(b.month))}</span>
                      </td>
                      <td className={ui.num}>{brlCents(parseCents(b.amount))}</td>
                      <td className={c.actionCell}>
                        <Remove action={removerOrcamento} id={b.id} what={`o limite de ${b.category}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <form action={salvarOrcamento} className={`${ui.form} ${c.inlineForm}`} autoComplete="off">
              <label>
                Categoria
                <input name="category" required maxLength={80} list="categorias" placeholder="Ex.: Restaurantes…" />
              </label>
              <label>
                Limite por mês em reais
                <input name="amount" inputMode="decimal" required placeholder="Ex.: 1.200,00…" />
              </label>
              <label>
                A partir de
                <input name="month" type="month" pattern="\d{4}-\d{2}" placeholder="AAAA-MM…" required defaultValue={currentMonth} />
              </label>
              <div>
                <SubmitButton label="Salvar limite" />
              </div>
            </form>
          </section>

          <section id="categorias" className={c.block} aria-labelledby="h-categorias">
            <div className={ui.sectionHead}>
              <h2 id="h-categorias">Categorias automáticas</h2>
              <p className={ui.note}>Um trecho da descrição vale mais que a categoria do banco. Sem regra, fica a categoria que o banco enviou.</p>
            </div>
            {rules.length > 0 && (
              <table className={ui.table}>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.matchType === "pluggy_category" ? "Categoria do banco é " : "Descrição contém "}“{r.pattern}”
                      </td>
                      <td>vai para {r.category}</td>
                      <td className={c.actionCell}>
                        <Remove action={removerRegra} id={r.id} what="esta regra" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <form action={salvarRegra} className={`${ui.form} ${c.inlineForm}`} autoComplete="off">
              <label>
                Quando
                <select name="matchType" defaultValue="description">
                  <option value="description">A descrição contém</option>
                  <option value="pluggy_category">A categoria do banco é</option>
                </select>
              </label>
              <label>
                Texto
                <input name="pattern" required maxLength={80} list="categorias-pluggy" placeholder="Ex.: IFOOD…" />
              </label>
              <label>
                Sua categoria
                <input name="category" required maxLength={80} list="categorias" placeholder="Ex.: Restaurantes…" />
              </label>
              <div>
                <SubmitButton label="Adicionar regra" />
              </div>
            </form>
            {pluggyCats.length > 0 && <p className={ui.note} style={{ marginTop: 10 }}>Categorias que os bancos enviaram: {pluggyCats.map((x) => x.name).join(", ")}.</p>}
          </section>

          <section id="diagnostico" className={c.block} aria-labelledby="h-diagnostico">
            <div className={ui.sectionHead}>
              <h2 id="h-diagnostico">Diagnóstico</h2>
              <p className={ui.note}>Para entender por que um banco ou cartão mostra um valor estranho ou não mostra nada.</p>
            </div>
            {myConnections.length === 0 && (
              <p className={ui.empty}>
                Nenhum banco conectado. <Link href="/conexoes">Conectar um banco</Link>
              </p>
            )}
            {myConnections.map((conn) => {
              const detail = (conn.statusDetail ?? null) as Record<string, { isUpdated?: boolean; warnings?: { message?: string }[] } | null> | null;
              const problems = detail
                ? Object.entries(productLabel)
                    .map(([k, label]) => {
                      const d = detail[k];
                      if (!d || d.isUpdated) return null;
                      const msg = d.warnings?.map((w) => w.message).filter(Boolean).join("; ");
                      return `${label} não foram coletados na última atualização${msg ? ` (${msg})` : ""}`;
                    })
                    .filter(Boolean)
                : [];
              const accs = accountStats.filter((a) => a.connectionId === conn.id);
              return (
                <div key={conn.id} className={c.item}>
                  <strong>{conn.connectorName ?? "Banco"}</strong>
                  <span className={ui.cellSub}>
                    Situação na Pluggy: {conn.status}
                    {conn.executionStatus ? `, última execução ${conn.executionStatus}` : ""}. Coletado pela Pluggy em{" "}
                    {conn.pluggyUpdatedAt ? stampFmt.format(conn.pluggyUpdatedAt) : "data desconhecida"}; sincronizado aqui em{" "}
                    {conn.lastSyncedAt ? stampFmt.format(conn.lastSyncedAt) : "nunca"}.
                  </span>
                  {problems.map((p) => (
                    <p key={p} className={`${ui.callout} ${ui.calloutError} ${ui.small}`}>
                      {p}
                    </p>
                  ))}
                  <div className={ui.scrollX} style={{ marginTop: 10 }}>
                    <table className={ui.table}>
                      <thead>
                        <tr>
                          <th>Conta</th>
                          <th className={ui.num}>Lançamentos</th>
                          <th>Último</th>
                          <th className={ui.num}>Faturas</th>
                          <th>Cartão cadastrado</th>
                          <th>Sinal</th>
                        </tr>
                      </thead>
                      <tbody>
                        {accs.map((a) => (
                          <tr key={a.id}>
                            <td>
                              {a.name}
                              {a.type === "CREDIT" && <span className={ui.cellSub}>cartão de crédito</span>}
                            </td>
                            <td className={`${ui.num} ${a.type === "CREDIT" && a.txCount === 0 ? ui.negative : ""}`}>{a.txCount}</td>
                            <td>{a.lastTx ? dayLabel(a.lastTx) : "—"}</td>
                            <td className={ui.num}>{a.type === "CREDIT" ? a.bills : "—"}</td>
                            <td className={a.type === "CREDIT" && !cardByAccount.has(a.id) ? ui.warn : undefined}>
                              {a.type === "CREDIT" ? (cardByAccount.get(a.id) ?? <a href="#cartoes">Não ligado: cadastre</a>) : "—"}
                            </td>
                            <td>{a.type === "CREDIT" ? signLabel(inverted.get(a.id)) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {accs
                    .filter((a) => a.type === "CREDIT" && (creditsByAccount.get(a.id)?.length ?? 0) > 0)
                    .map((a) => (
                      <details key={a.id} className={c.edit}>
                        <summary>Maiores créditos de {a.name} nos últimos 90 dias</summary>
                        <div className={ui.scrollX}>
                          <table className={ui.table}>
                            <thead>
                              <tr>
                                <th>Data</th>
                                <th>Descrição</th>
                                <th className={ui.num}>Valor</th>
                                <th>Como entra na conta</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(creditsByAccount.get(a.id) ?? []).slice(0, 6).map((cr, i) => (
                                <tr key={`${cr.date}-${i}`}>
                                  <td>{dayLabel(cr.date)}</td>
                                  <td>{cr.description}</td>
                                  <td className={ui.num}>{brlCents(cr.cents)}</td>
                                  <td>{cr.payment ? "Pagamento de fatura, ignorado" : "Estorno, desconta do gasto"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    ))}
                </div>
              );
            })}
          </section>
        </div>
      </div>

      <datalist id="categorias">
        {[...new Set([...myBudgets.map((b) => b.category), ...fixed.map((f) => f.category ?? ""), ...rules.map((r) => r.category)])]
          .filter(Boolean)
          .map((x) => (
            <option key={x} value={x} />
          ))}
      </datalist>
      <datalist id="categorias-pluggy">
        {pluggyCats.map((x) => (
          <option key={x.name} value={x.name ?? ""} />
        ))}
      </datalist>
    </>
  );
}

async function Header() {
  await connection();
  const email = await getSessionEmail();
  return email ? <AppHeader current="/configuracoes" email={email} /> : null;
}

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className={ui.page}>
      <Suspense fallback={null}>
        <Header />
      </Suspense>
      <main id="conteudo">
        <Suspense fallback={<p className={ui.empty}>Carregando…</p>}>
          <Configuracoes searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
