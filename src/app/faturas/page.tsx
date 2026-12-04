import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { addMonths, dueDateInMonth, monthOf } from "@/lib/finance/core";
import {
  brlCents,
  dayLabel,
  monthLabel,
  monthShortLabel,
} from "@/lib/finance/format";
import { loadFinance } from "@/lib/finance/load";
import {
  type AssignmentSource,
  PLAN_GROUPS,
  assignEntries,
  isActive,
} from "@/lib/finance/plan";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";
import { AppHeader } from "../components/AppHeader";
import { SubmitButton } from "../components/ConfirmSubmit";
import s from "../painel.module.css";
import ui from "../ui.module.css";
import f from "./faturas.module.css";
import { LinePicker } from "./LinePicker";
import { confirmarSugestoes, criarLinha, escolherLinha } from "./actions";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SLOTS = 6;

const SOURCE: Record<AssignmentSource, { label: string; className: string }> = {
  manual: { label: "escolhido por você", className: f.ok },
  memory: { label: "memória", className: f.ok },
  suggested: { label: "sugestão · confira", className: f.review },
  category: { label: "pela categoria", className: f.quiet },
  none: { label: "sem linha", className: f.missing },
};

const FILTERS = [
  { key: "todas", label: "Todas" },
  { key: "revisar", label: "Para revisar" },
  { key: "sem-linha", label: "Sem linha" },
] as const;

async function Faturas({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const email = await getSessionEmail();
  if (!email) redirect("/login");
  const userId = await getOrCreateUserId(email);
  const sp = await searchParams;
  const one = (k: string) =>
    typeof sp[k] === "string" ? (sp[k] as string) : null;

  const data = await loadFinance(userId);
  const current = monthOf(data.today);
  const month = MONTH_RE.test(one("mes") ?? "")
    ? (one("mes") as string)
    : current;
  const filtro = FILTERS.some((x) => x.key === one("filtro"))
    ? (one("filtro") as (typeof FILTERS)[number]["key"])
    : "todas";

  if (data.cards.length === 0) {
    return (
      <p className={ui.empty}>
        Nenhum cartão cadastrado.{" "}
        <Link href="/configuracoes#cartoes">Cadastrar cartões</Link>
      </p>
    );
  }
  const card =
    data.cards.find((c) => c.id === one("cartao")) ??
    data.cards.find((c) => !data.cardInfo.get(c.id)?.reserve) ??
    data.cards[0];
  const color = (id: string) => {
    const slot = data.cardInfo.get(id)?.colorSlot;
    return slot !== undefined && slot < SLOTS
      ? `var(--s${slot + 1})`
      : "var(--neutral)";
  };

  const bill = data.entries
    .filter(
      (e) => e.cardId === card.id && e.month === month && e.origin !== "fixed",
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.cents - a.cents);
  const assigned = assignEntries(bill, data.plan, month, data.planAssign);
  const computed = bill.reduce((a, e) => a + e.cents, 0);
  const official = data.billTotals.get(card.id)?.get(month);
  const toReview = bill.filter((e) =>
    ["suggested", "none"].includes(assigned.get(e.id)?.source ?? "none"),
  );
  const noLine = bill.filter((e) => assigned.get(e.id)?.source === "none");
  const suggested = bill.filter(
    (e) => assigned.get(e.id)?.source === "suggested",
  ).length;
  const shown =
    filtro === "revisar" ? toReview : filtro === "sem-linha" ? noLine : bill;

  // Linhas ativas no mês, agrupadas por grupo e seção para o seletor.
  const active = data.plan
    .filter((l) => isActive(l, month))
    .sort((a, b) => a.position - b.position);
  const optionGroups: {
    label: string;
    lines: { id: string; name: string }[];
  }[] = [];
  for (const g of PLAN_GROUPS) {
    for (const l of active.filter((x) => x.group === g.key)) {
      const label = `${g.label} · ${l.section}`;
      let og = optionGroups.find((x) => x.label === label);
      if (!og) optionGroups.push((og = { label, lines: [] }));
      og.lines.push({ id: l.id, name: l.name });
    }
  }

  // Seções já usadas em cada grupo, para sugerir ao criar uma linha.
  const groupOptions = PLAN_GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    sections: [
      ...new Set(active.filter((l) => l.group === g.key).map((l) => l.section)),
    ],
  }));

  const href = (o: { cartao?: string; mes?: string; filtro?: string }) => {
    const q = new URLSearchParams();
    q.set("cartao", o.cartao ?? card.id);
    const m = o.mes ?? month;
    if (m !== current) q.set("mes", m);
    const fl = o.filtro ?? filtro;
    if (fl !== "todas") q.set("filtro", fl);
    return `/faturas?${q.toString()}`;
  };
  const msg = one("criada")
    ? "Linha criada no planejamento (paga no cartão) e a compra já entrou nela. Ajuste o previsto em Planejamento quando quiser."
    : one("confirmadas")
      ? `${one("confirmadas")} sugestões confirmadas e memorizadas.`
      : one("salvo") === "fora"
        ? "Escolha removida, e o estabelecimento foi esquecido. A compra volta a seguir a regra da categoria, se houver."
        : one("salvo")
          ? "Escolha salva. Compras desse estabelecimento nos próximos meses já entram nessa linha."
          : null;

  return (
    <div className={s.root}>
      <div className={ui.pageHead}>
        <div>
          <h1>Faturas</h1>
          <p className={ui.lede}>
            Escolha em que linha do planejamento entra cada compra. O sistema
            memoriza o estabelecimento: nos próximos meses, a mesma loja já
            entra na linha escolhida, e lojas parecidas chegam como sugestão
            para você conferir.
          </p>
        </div>
        <nav className={s.months} aria-label="Mês da fatura">
          <Link
            href={href({ mes: addMonths(month, -1) })}
            aria-label={`Ver ${monthLabel(addMonths(month, -1))}`}
          >
            ‹
          </Link>
          {[addMonths(month, -1), month, addMonths(month, 1)].map((m) =>
            m === month ? (
              <span key={m} className={s.current} aria-current="page">
                {monthShortLabel(m)}
              </span>
            ) : (
              <Link key={m} href={href({ mes: m })}>
                {monthShortLabel(m)}
              </Link>
            ),
          )}
          <Link
            href={href({ mes: addMonths(month, 1) })}
            aria-label={`Ver ${monthLabel(addMonths(month, 1))}`}
          >
            ›
          </Link>
        </nav>
      </div>

      <nav className={f.tabs} aria-label="Cartões">
        {data.cards.map((c) => (
          <Link
            key={c.id}
            href={href({ cartao: c.id, filtro: "todas" })}
            aria-current={c.id === card.id ? "page" : undefined}
            className={f.tab}
          >
            <span
              className={f.dot}
              style={{ background: color(c.id) }}
              aria-hidden="true"
            />
            {c.name}
          </Link>
        ))}
      </nav>

      {one("erro") && (
        <p className={`${ui.callout} ${ui.calloutError}`} role="alert">
          {one("erro")}
        </p>
      )}
      {msg && (
        <p className={ui.callout} role="status">
          {msg}
        </p>
      )}

      <section className={ui.section} aria-labelledby="fatura">
        <div className={f.billHead}>
          <div>
            <h2 id="fatura">
              {card.name}, fatura de {monthLabel(month)}
            </h2>
            <p className={ui.note}>
              Vence em {dayLabel(dueDateInMonth(month, card))} · {bill.length}{" "}
              {bill.length === 1 ? "lançamento" : "lançamentos"}
            </p>
          </div>
          <div className={f.total}>
            <span className={ui.note}>
              {official !== undefined
                ? "Total da fatura"
                : "Soma dos lançamentos"}
            </span>
            <strong>{brlCents(official ?? computed)}</strong>
          </div>
        </div>

        <div className={f.toolbar}>
          <nav className={f.filters} aria-label="Filtrar compras">
            {FILTERS.map((x) => {
              const n =
                x.key === "revisar"
                  ? toReview.length
                  : x.key === "sem-linha"
                    ? noLine.length
                    : bill.length;
              return (
                <Link
                  key={x.key}
                  href={href({ filtro: x.key })}
                  aria-current={x.key === filtro ? "page" : undefined}
                >
                  {x.label} <span className={f.count}>{n}</span>
                </Link>
              );
            })}
          </nav>
          {suggested > 0 && (
            <form action={confirmarSugestoes}>
              <input type="hidden" name="cardId" value={card.id} />
              <input type="hidden" name="month" value={month} />
              <input type="hidden" name="filtro" value={filtro} />
              <SubmitButton
                label={`Confirmar ${suggested} ${suggested === 1 ? "sugestão" : "sugestões"}`}
                pendingLabel="Confirmando…"
              />
            </form>
          )}
        </div>

        {active.length === 0 && (
          <p className={ui.callout}>
            Seu planejamento de {monthLabel(month)} ainda não tem linhas.{" "}
            <Link href="/planejamento">Crie as linhas</Link> para escolher onde
            cada compra entra.
          </p>
        )}

        {shown.length === 0 ? (
          <p className={ui.empty}>
            {bill.length === 0
              ? "Nenhum lançamento nesta fatura."
              : "Nada para revisar nesta fatura."}
          </p>
        ) : (
          <div className={ui.scrollX}>
            <table className={`${ui.table} ${f.list}`}>
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Compra</th>
                  <th scope="col" className={ui.num}>
                    Valor
                  </th>
                  <th scope="col">Linha do planejamento</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const a = assigned.get(e.id) ?? {
                    lineId: null,
                    source: "none" as const,
                  };
                  const src = SOURCE[a.source];
                  return (
                    <tr key={e.id} id={`c-${e.id}`}>
                      <td className={f.date}>{dayLabel(e.date)}</td>
                      <td>
                        {e.description}
                        <span className={ui.cellSub}>
                          {e.category}
                          {e.installment
                            ? ` · parcela ${e.installment}/${e.totalInstallments}`
                            : ""}
                          {e.origin === "projected" ? " · prevista" : ""}
                        </span>
                      </td>
                      <td
                        className={`${ui.num} ${e.cents < 0 ? ui.positive : ""}`}
                      >
                        {brlCents(e.cents)}
                      </td>
                      <td className={f.pick}>
                        <LinePicker
                          hidden={{
                            cardId: card.id,
                            month,
                            filtro,
                            txKey: e.id,
                          }}
                          description={e.description}
                          current={a.lineId ?? ""}
                          suggested={a.source === "suggested"}
                          options={optionGroups}
                          groups={groupOptions}
                          choose={escolherLinha}
                          create={criarLinha}
                        />
                        <span className={`${f.source} ${src.className}`}>
                          {src.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

async function Header() {
  await connection();
  const email = await getSessionEmail();
  return email ? <AppHeader current="/faturas" email={email} /> : null;
}

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className={ui.page}>
      <Suspense fallback={null}>
        <Header />
      </Suspense>
      <main id="conteudo">
        <Suspense fallback={<p className={ui.empty}>Carregando…</p>}>
          <Faturas searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
