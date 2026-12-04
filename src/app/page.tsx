import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  type CardRules,
  activeInstallments,
  addDays,
  addMonths,
  billsByCard,
  cardTimelines,
  cardTotalsForMonth,
  cardsToday,
  cycleProgress,
  dailySpend,
  dueDateInMonth,
  monthOf,
  monthSummary,
  outlook,
  purchasesBetween,
  rulerLanes,
  withBillTotals,
} from "@/lib/finance/core";
import { brlCents, dayLabel, monthLabel, monthShortLabel, percentLabel } from "@/lib/finance/format";
import { type FinanceData, loadFinance } from "@/lib/finance/load";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";
import { AppHeader } from "./components/AppHeader";
import { CycleRuler } from "./components/painel/CycleRuler";
import { Legend, type Series, StackedColumns } from "./components/painel/StackedColumns";
import { TooltipLayer } from "./components/painel/TooltipLayer";
import s from "./painel.module.css";
import ui from "./ui.module.css";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

const SLOTS = 6;
const NEUTRAL = "var(--neutral)";
const stampFmt = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
const stamp = (d: Date) => stampFmt.format(d).replace(",", " às");

/** A cor acompanha o cartão (ordem de cadastro), nunca a posição num ranking. */
function cardColor(data: FinanceData, cardId: string | null): string {
  const slot = cardId ? data.cardInfo.get(cardId)?.colorSlot : undefined;
  return slot !== undefined && slot < SLOTS ? `var(--s${slot + 1})` : NEUTRAL;
}

function tone(p: number | null): "good" | "warn" | "bad" {
  if (p === null || p < 80) return "good";
  return p > 100 ? "bad" : "warn";
}

function Swatch({ color }: { color: string }) {
  return <span className={s.swatch} style={{ background: color }} aria-hidden="true" />;
}

function monthHref(m: string, current: string) {
  return m === current ? "/" : `/?mes=${m}`;
}

async function Painel({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const email = await getSessionEmail();
  if (!email) redirect("/login");
  const userId = await getOrCreateUserId(email);
  const data = await loadFinance(userId);

  const current = monthOf(data.today);
  const requested = (await searchParams).mes;
  const month = typeof requested === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : current;
  const cardById = new Map<string, CardRules>(data.cards.map((c) => [c.id, c]));
  const cardIds = data.cards.map((c) => c.id);

  const rawSummary = monthSummary(data.entries, month, data.incomeFor(month), data.budgetsFor(month));
  // Fatura fechada pelo banco: o total oficial substitui a soma dos lançamentos.
  const cardTotals = cardTotalsForMonth(rawSummary, cardIds, data.billTotals);
  const summary = withBillTotals(rawSummary, cardTotals);
  const mismatched = cardTotals.filter((t) => t.billCents !== null && Math.abs(t.billCents - t.computedCents) >= 100);
  const committedPct = summary.incomeCents > 0 ? Math.round((1000 * summary.totalCents) / summary.incomeCents) / 10 : null;
  // Orçamento do cartão: categorias com limite no planejamento ou com compras no cartão
  // (linhas pagas fora do cartão já aparecem no Planejamento).
  const cardCategories = summary.categories.filter((c) => c.budgetCents > 0 || c.newCents !== 0 || c.pastInstallmentsCents !== 0);
  const next = addMonths(month, 1);
  const rawNext = monthSummary(data.entries, next, 0, new Map());
  const nextSummary = withBillTotals(rawNext, cardTotalsForMonth(rawNext, cardIds, data.billTotals));

  const horizon = 12;
  const bills = billsByCard(data.entries, month, horizon);
  const ahead = outlook(data.entries, month, horizon, data.incomeFor);
  const cardSeries: Series[] = data.cards.map((c) => ({ key: c.id, label: c.name, color: cardColor(data, c.id) }));
  const monthXs = bills.map((b) => ({ key: b.month, label: monthShortLabel(b.month), tipTitle: monthLabel(b.month), highlight: b.month === month }));
  const billValue = (cardId: string, m: string, posted: number, projected: number) => data.billTotals.get(cardId)?.get(m) ?? posted + projected;

  // Régua: só a fatura que vence no mês corrente, com o mesmo valor da tabela do mês.
  const timelines = rulerLanes(cardTimelines(data.cards, data.entries, data.today), current, data.billTotals)
    // Cartão reserva parado não ocupa espaço na régua.
    .filter((t) => !data.cardInfo.get(t.cardId)?.reserve || (t.monthBill !== null && t.monthBill.cents !== 0))
    .map((t) => ({ ...t, color: cardColor(data, t.cardId) }));
  const days = dailySpend(data.entries, addDays(data.today, -29), data.today);
  const daysTotal = days.reduce((a, d) => a + d.cents, 0);
  // Cartões reserva vêm depois dos principais (cada grupo, do maior prazo para o menor).
  const allToday = cardsToday(data.cards, data.entries, data.today);
  const today = [...allToday.filter((c) => !data.cardInfo.get(c.cardId)?.reserve), ...allToday.filter((c) => data.cardInfo.get(c.cardId)?.reserve)];
  const mainCount = allToday.filter((c) => !data.cardInfo.get(c.cardId)?.reserve).length;
  const installments = activeInstallments(data.entries, month);
  const installmentsMonthly = installments.reduce((a, i) => a + i.installmentCents, 0);
  const installmentsRemaining = installments.reduce((a, i) => a + i.remainingCents, 0);
  const endingSoon = installments.filter((i) => i.lastMonth <= addMonths(month, 2));
  const relief = endingSoon.reduce((a, i) => a + i.installmentCents, 0);
  const week = purchasesBetween(data.entries, addDays(data.today, -6), data.today);

  const compSeries: Series[] = [
    { key: "fixed", label: "Contas fixas", color: "var(--c-fixed)" },
    { key: "inst", label: "Parcelas", color: "var(--c-inst)" },
    { key: "single", label: "Compras à vista já feitas", color: "var(--c-single)" },
  ];

  const committedTone = tone(committedPct);

  return (
    <TooltipLayer>
      <div className={ui.pageHead}>
        <div>
          <h1>Painel</h1>
          <p className={ui.lede}>
            Cada compra conta no mês em que a fatura dela vence.{" "}
            {data.dataAsOf.newest
              ? `Dados dos bancos coletados pela Pluggy até ${stamp(data.dataAsOf.newest)}${
                  data.dataAsOf.oldest && data.dataAsOf.oldest.getTime() !== data.dataAsOf.newest.getTime()
                    ? `; o banco mais antigo, até ${stamp(data.dataAsOf.oldest)}`
                    : ""
                }.`
              : "Use Sincronizar agora em Conexões para registrar quando os dados foram coletados."}
          </p>
        </div>
        <nav className={s.months} aria-label="Mês de pagamento">
          <Link href={monthHref(addMonths(month, -1), current)} aria-label={`Ver ${monthLabel(addMonths(month, -1))}`}>
            ‹
          </Link>
          {[addMonths(month, -1), month, next].map((m) =>
            m === month ? (
              <span key={m} className={s.current} aria-current="page">
                {monthShortLabel(m)}
              </span>
            ) : (
              <Link key={m} href={monthHref(m, current)}>
                {monthShortLabel(m)}
              </Link>
            ),
          )}
          <Link href={monthHref(next, current)} aria-label={`Ver ${monthLabel(next)}`}>
            ›
          </Link>
        </nav>
      </div>

      {data.warnings.map((w) => (
        <p key={w} className={ui.callout}>
          {w} <Link href="/configuracoes">Cadastrar agora</Link>
        </p>
      ))}

      {/* Régua do ciclo: o elemento central do painel */}
      <section className={ui.section} aria-labelledby="ciclo">
        <div className={ui.sectionHead}>
          <h2 id="ciclo">Faturas de {monthLabel(current)} e fechamentos</h2>
          <p className={ui.note}>Passe o mouse ou use Tab nos marcadores para ver os valores.</p>
        </div>
        {timelines.length === 0 ? (
          <p className={ui.empty}>
            Cadastre o fechamento e o vencimento dos seus cartões em <Link href="/configuracoes">Cartões</Link> para ver a régua.
          </p>
        ) : (
          <>
            <CycleRuler lanes={timelines} today={data.today} />
            <p className={s.rulerKey}>
              <span>● fatura fechada que vence neste mês</span>
              <span>○ fatura ainda aberta que vence neste mês, valor até agora</span>
              <span>◆ próximo fechamento do cartão</span>
              <span>faixa larga: até quando uma compra de hoje ainda cai neste mês</span>
            </p>
          </>
        )}
      </section>

      {/* Quanto sai no mês escolhido */}
      <section className={s.lead} aria-labelledby="mes">
        <div>
          <div id="mes" className={s.leadLabel}>
            Cartões a pagar em {monthLabel(month)}
          </div>
          <div className={s.leadValue}>{brlCents(summary.cardsCents)}</div>
          <div className={`${ui.muted} ${ui.small}`}>
            {brlCents(summary.pastInstallmentsCents)} em parcelas de compras anteriores e {brlCents(summary.newPurchasesCents)} em compras do ciclo.
          </div>
        </div>
        <div className={s.cardBills}>
          {data.cards.map((c) => {
            const t = cardTotals.find((x) => x.cardId === c.id);
            return (
              <div key={c.id} style={{ display: "contents" }}>
                <span className={s.cardName} style={{ fontWeight: 400 }}>
                  <Swatch color={cardColor(data, c.id)} />
                  <span>{c.name}</span>
                </span>
                <span className={ui.muted}>
                  {t?.billCents !== null && t?.billCents !== undefined ? "fechada, vence " : "vence "}
                  {dayLabel(dueDateInMonth(month, c))}
                </span>
                <span className={s.amount}>{brlCents(t?.totalCents ?? 0)}</span>
              </div>
            );
          })}
        </div>
      </section>
      {mismatched.length > 0 && (
        <p className={`${ui.callout} ${ui.small}`}>
          Em {mismatched.map((t) => data.cardNames.get(t.cardId)).join(" e ")}, o valor mostrado é o da fatura fechada pelo banco. Os lançamentos importados somam{" "}
          {mismatched.map((t) => brlCents(t.computedCents)).join(" e ")}. Para ver a diferença, abra o diagnóstico em{" "}
          <Link href="/configuracoes#diagnostico">Cartões</Link>.
        </p>
      )}

      <div className={s.stats}>
        <div className={s.stat}>
          <div className={s.statLabel}>Renda do mês</div>
          <div className={s.statValue}>{brlCents(summary.incomeCents)}</div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>Contas fixas</div>
          <div className={s.statValue}>{brlCents(summary.fixedCents)}</div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>Sobra prevista</div>
          <div className={`${s.statValue} ${summary.leftoverCents >= 0 ? ui.positive : ui.negative}`}>{brlCents(summary.leftoverCents)}</div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>Renda comprometida</div>
          <div className={`${s.statValue} ${committedTone === "bad" ? ui.negative : committedTone === "warn" ? ui.warn : ""}`}>{percentLabel(committedPct)}</div>
          <div className={`${s.meter} ${s.meterThin}`} role="meter" aria-valuenow={committedPct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="Renda comprometida">
            <span className={committedTone === "bad" ? s.segBad : committedTone === "warn" ? s.segWarn : s.segNow} style={{ width: `${Math.min(committedPct ?? 0, 100)}%` }} />
          </div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>Já lançado em {monthLabel(next)}</div>
          <div className={s.statValue}>{brlCents(nextSummary.cardsCents)}</div>
          <div className={`${ui.muted} ${ui.small}`}>{brlCents(nextSummary.pastInstallmentsCents)} são parcelas</div>
        </div>
      </div>

      <section className={ui.section} aria-labelledby="faturas">
        <div className={ui.sectionHead}>
          <h2 id="faturas">Faturas por cartão nos próximos 12 meses</h2>
          <p className={ui.note}>Meses futuros mostram só o que já foi comprado, com as parcelas que ainda vão cair.</p>
        </div>
        <Legend items={cardSeries} line="Renda menos contas fixas" />
        <StackedColumns
          ariaLabel="Faturas por cartão nos próximos 12 meses"
          xs={monthXs}
          series={cardSeries}
          values={bills.map((b) => data.cards.map((c) => billValue(c.id, b.month, b.byCard.get(c.id)?.postedCents ?? 0, b.byCard.get(c.id)?.projectedCents ?? 0)))}
          reference={{ label: "Renda − fixas", values: ahead.map((a) => a.incomeCents - a.fixedCents) }}
        />
        <details className={s.details}>
          <summary>Ver os valores em tabela</summary>
          <div className={ui.scrollX}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Mês</th>
                  {data.cards.map((c) => (
                    <th key={c.id} className={ui.num}>
                      {c.name}
                    </th>
                  ))}
                  <th className={ui.num}>Total</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((b) => {
                  const vals = data.cards.map((c) => billValue(c.id, b.month, b.byCard.get(c.id)?.postedCents ?? 0, b.byCard.get(c.id)?.projectedCents ?? 0));
                  return (
                    <tr key={b.month}>
                      <td>{monthLabel(b.month)}</td>
                      {vals.map((v, i) => (
                        <td key={data.cards[i].id} className={ui.num}>
                          {brlCents(v)}
                        </td>
                      ))}
                      <td className={ui.num}>{brlCents(vals.reduce((a, v) => a + v, 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <div className={ui.split}>
        <section className={ui.section} aria-labelledby="orcamento">
          <div className={ui.sectionHead}>
            <h2 id="orcamento">Orçamento de {monthLabel(month)}</h2>
            <p className={ui.note}>
              Limite no cartão {brlCents(summary.budgetTotalCents)} · <Link href={month === current ? "/planejamento" : `/planejamento?mes=${month}`}>Ver planejamento</Link>
            </p>
          </div>
          <ul className={s.legend}>
            <li>
              <span className={`${s.swatch} ${s.segPast}`} />
              parcelas de meses anteriores
            </li>
            <li>
              <span className={`${s.swatch} ${s.segNow}`} />
              compras do ciclo e contas fixas
            </li>
          </ul>
          {cardCategories.length === 0 ? (
            <p className={ui.empty}>
              Nenhum gasto no cartão neste mês ainda. Defina quanto quer gastar por categoria no <Link href="/planejamento">Planejamento</Link>.
            </p>
          ) : (
            <div className={s.meterList}>
              {cardCategories.map((c) => {
                const scale = Math.max(c.budgetCents, c.totalCents, 1);
                const t = tone(c.usePercent);
                const nowCents = Math.max(c.newCents + c.fixedCents, 0);
                return (
                  <div key={c.category} className={s.meterRow}>
                    <span>
                      {c.category}
                      {t === "bad" && <span className={ui.negative}> passou</span>}
                      {t === "warn" && <span className={ui.warn}> perto</span>}
                    </span>
                    <div
                      className={s.meter}
                      data-tip={JSON.stringify({
                        t: c.category,
                        r: [
                          [null, "Limite", c.budgetCents ? brlCents(c.budgetCents) : "sem limite"],
                          ["var(--s1-soft)", "Parcelas antigas", brlCents(c.pastInstallmentsCents)],
                          ["var(--s1)", "Ciclo e fixas", brlCents(nowCents)],
                          [null, "Disponível", c.budgetCents ? brlCents(c.availableCents) : "—"],
                        ],
                      })}
                      tabIndex={0}
                      aria-label={`${c.category}: ${brlCents(c.totalCents)} de ${c.budgetCents ? brlCents(c.budgetCents) : "sem limite"}`}
                    >
                      <span className={s.segPast} style={{ width: `${(100 * Math.max(c.pastInstallmentsCents, 0)) / scale}%` }} />
                      <span className={t === "bad" ? s.segBad : s.segNow} style={{ width: `${(100 * nowCents) / scale}%` }} />
                    </div>
                    <span className={s.figures}>
                      {brlCents(c.totalCents)}
                      <span className={ui.muted}>{c.budgetCents ? ` de ${brlCents(c.budgetCents)}` : " sem limite"}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className={ui.section} aria-labelledby="dias">
          <div className={ui.sectionHead}>
            <h2 id="dias">Compras por dia</h2>
            <p className={ui.note}>Últimos 30 dias, {brlCents(daysTotal)}</p>
          </div>
          <StackedColumns
            ariaLabel="Compras por dia nos últimos 30 dias"
            xs={days.map((d) => ({ key: d.date, label: dayLabel(d.date), tipTitle: dayLabel(d.date), highlight: d.date === data.today }))}
            series={[{ key: "d", label: "Compras", color: "var(--s1)" }]}
            values={days.map((d) => [d.cents])}
            labelEvery={7}
            height={300}
            width={460}
          />
          <p className={ui.note}>Pela data da compra, em todos os cartões. Parcelas de compras antigas ficam de fora.</p>
        </section>
      </div>

      <section className={ui.section} aria-labelledby="cartoes">
        <div className={ui.sectionHead}>
          <h2 id="cartoes">Cartões hoje</h2>
          <p className={ui.note}>Do que dá mais prazo para o que dá menos.</p>
        </div>
        {today.length === 0 ? (
          <p className={ui.empty}>
            Nenhum cartão cadastrado. <Link href="/configuracoes#cartoes">Cadastrar cartões</Link>
          </p>
        ) : (
          today.map((c, i) => {
            const card = cardById.get(c.cardId);
            const cycle = card ? cycleProgress(data.today, card) : null;
            const info = data.cardInfo.get(c.cardId);
            const limitPct = info?.creditLimitCents && info.usedCents !== null ? Math.round((100 * info.usedCents) / info.creditLimitCents) : null;
            return (
              <div key={c.cardId} className={s.cardRow}>
                <div>
                  <div className={s.cardName}>
                    <Swatch color={cardColor(data, c.cardId)} />
                    <Link href={`/faturas?cartao=${c.cardId}`}>{c.name}</Link>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    {i === 0 && mainCount > 1 && <span className={ui.badge}>Melhor para comprar hoje</span>}
                    {data.cardInfo.get(c.cardId)?.reserve && <span className={ui.badgeQuiet}>reserva</span>}
                    {data.cardInfo.get(c.cardId)?.imported && <span className={ui.badgeQuiet}>faturas importadas</span>}{" "}
                    {c.rewards && <span className={`${ui.muted} ${ui.small}`}>{c.rewards}</span>}
                  </div>
                </div>
                <div>
                  <span className={s.kvLabel}>Compra de hoje é paga em</span>
                  <span className={s.kvValue}>{c.daysOfCredit} dias</span>
                  <span className={`${ui.muted} ${ui.small}`}> ({dayLabel(c.dueOn)})</span>
                </div>
                <div>
                  <span className={s.kvLabel}>Fatura aberta, fecha {dayLabel(c.closesOn)}</span>
                  <span className={s.kvValue}>{brlCents(c.openBillCents)}</span>
                  {cycle && (
                    <div className={`${s.meter} ${s.meterThin}`} aria-label={`Ciclo: ${cycle.elapsedDays} de ${cycle.totalDays} dias`}>
                      <span className={s.segNow} style={{ width: `${(100 * cycle.elapsedDays) / Math.max(cycle.totalDays, 1)}%` }} />
                    </div>
                  )}
                </div>
                <div>
                  <span className={s.kvLabel}>Limite usado</span>
                  {limitPct !== null && info?.creditLimitCents ? (
                    <>
                      <span className={s.kvValue}>{limitPct}%</span>
                      <span className={`${ui.muted} ${ui.small}`}> de {brlCents(info.creditLimitCents)}</span>
                      {info.usedEstimated && <span className={`${ui.muted} ${ui.small}`}> · estimado pelas faturas</span>}
                      <div className={`${s.meter} ${s.meterThin}`}>
                        <span className={limitPct > 90 ? s.segBad : limitPct >= 70 ? s.segWarn : s.segNow} style={{ width: `${Math.min(limitPct, 100)}%` }} />
                      </div>
                    </>
                  ) : (
                    <span className={ui.muted}>
                      não informado. <Link href="/configuracoes#cartoes">Informar limite</Link>
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </section>

      <div className={ui.split}>
        <section className={ui.section} aria-labelledby="comprometimento">
          <div className={ui.sectionHead}>
            <h2 id="comprometimento">Renda já comprometida nos próximos meses</h2>
            <p className={ui.note}>O piso: compras que você ainda vai fazer não entram.</p>
          </div>
          <Legend items={compSeries} line="Renda" />
          <StackedColumns
            ariaLabel="Renda já comprometida nos próximos 12 meses"
            xs={monthXs}
            series={compSeries}
            values={ahead.map((a) => [a.fixedCents, a.installmentsCents, a.singlePurchasesCents])}
            reference={{ label: "Renda", values: ahead.map((a) => a.incomeCents) }}
            width={560}
            labelEvery={2}
          />
          <details className={s.details}>
            <summary>Ver os valores em tabela</summary>
            <div className={ui.scrollX}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Mês</th>
                    <th className={ui.num}>Renda</th>
                    <th className={ui.num}>Fixas</th>
                    <th className={ui.num}>Parcelas</th>
                    <th className={ui.num}>À vista</th>
                    <th className={ui.num}>Livre</th>
                  </tr>
                </thead>
                <tbody>
                  {ahead.map((a) => (
                    <tr key={a.month}>
                      <td>{monthLabel(a.month)}</td>
                      <td className={ui.num}>{brlCents(a.incomeCents)}</td>
                      <td className={ui.num}>{brlCents(a.fixedCents)}</td>
                      <td className={ui.num}>{brlCents(a.installmentsCents)}</td>
                      <td className={ui.num}>{brlCents(a.singlePurchasesCents)}</td>
                      <td className={`${ui.num} ${a.freeCents < 0 ? ui.negative : ""}`}>{brlCents(a.freeCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>

        <section className={ui.section} aria-labelledby="parcelas">
          <div className={ui.sectionHead}>
            <h2 id="parcelas">Parcelas ativas</h2>
            <p className={ui.note}>{installments.length} compras parceladas</p>
          </div>
          <div className={s.stats} style={{ marginTop: 0 }}>
            <div className={s.stat}>
              <div className={s.statLabel}>Por mês agora</div>
              <div className={s.statValue}>{brlCents(installmentsMonthly)}</div>
            </div>
            <div className={s.stat}>
              <div className={s.statLabel}>Ainda a pagar depois</div>
              <div className={s.statValue}>{brlCents(installmentsRemaining)}</div>
            </div>
          </div>
          {relief > 0 && (
            <p className={ui.small} style={{ margin: "12px 0" }}>
              Até {monthLabel(addMonths(month, 2))} terminam {endingSoon.length} parcelamento{endingSoon.length > 1 ? "s" : ""}, e {brlCents(relief)} por mês voltam para o seu orçamento.
            </p>
          )}
          <div className={ui.scrollX}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Compra</th>
                  <th className={ui.num}>Parcela</th>
                  <th className={ui.num}>Valor</th>
                  <th>Última</th>
                </tr>
              </thead>
              <tbody>
                {installments.slice(0, 10).map((i) => (
                  <tr key={i.key}>
                    <td>
                      <span className={s.cardName} style={{ fontWeight: 400 }}>
                        <Swatch color={cardColor(data, i.cardId)} />
                        <span>{i.description}</span>
                      </span>
                    </td>
                    <td className={ui.num}>
                      {i.currentInstallment} de {i.totalInstallments}
                    </td>
                    <td className={ui.num}>{brlCents(i.installmentCents)}</td>
                    <td>{monthShortLabel(i.lastMonth)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {installments.length > 10 && <p className={ui.note}>Mais {installments.length - 10} parcelamentos menores ou mais longos.</p>}
        </section>
      </div>

      <section className={ui.section} aria-labelledby="compras">
        <div className={ui.sectionHead}>
          <h2 id="compras">Compras dos últimos 7 dias</h2>
          <p className={ui.note}>{brlCents(week.reduce((a, e) => a + e.cents, 0))} no total</p>
        </div>
        {week.length === 0 ? (
          <p className={ui.empty}>Nenhuma compra nos últimos 7 dias.</p>
        ) : (
          <div className={ui.scrollX}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Compra</th>
                  <th>Categoria</th>
                  <th className={ui.num}>Valor</th>
                  <th>Paga em</th>
                </tr>
              </thead>
              <tbody>
                {week.map((e) => (
                  <tr key={e.id}>
                    <td className={ui.num} style={{ textAlign: "left" }}>
                      {dayLabel(e.date)}
                    </td>
                    <td>
                      <span className={s.cardName} style={{ fontWeight: 400 }}>
                        <Swatch color={cardColor(data, e.cardId)} />
                        <span className={ui.truncate}>{e.description}</span>
                      </span>
                      <span className={ui.cellSub}>
                        {data.cardNames.get(e.cardId ?? "") ?? ""}
                        {e.installment ? `, parcela ${e.installment} de ${e.totalInstallments}` : ""}
                      </span>
                    </td>
                    <td>{e.category}</td>
                    <td className={ui.num}>{brlCents(e.cents)}</td>
                    <td>{monthShortLabel(e.month)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </TooltipLayer>
  );
}

async function Header() {
  await connection();
  const email = await getSessionEmail();
  return email ? <AppHeader current="/" email={email} /> : null;
}

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className={`${ui.page} ${s.root}`}>
      <Suspense fallback={null}>
        <Header />
      </Suspense>
      <main id="conteudo">
        <Suspense fallback={<p className={ui.empty}>Carregando o painel…</p>}>
          <Painel searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
