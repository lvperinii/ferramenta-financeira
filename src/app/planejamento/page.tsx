import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { count, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { budgets, categories, fixedExpenses } from "@/db/schema";
import { addMonths, centsToMoney, monthOf } from "@/lib/finance/core";
import { brlCents, monthLabel, monthShortLabel } from "@/lib/finance/format";
import { translateCategory } from "@/lib/finance/categories-pt";
import { loadFinance } from "@/lib/finance/load";
import { PLAN_GROUPS, type PlanGroupView, type PlanRow, assignEntries, planForMonth } from "@/lib/finance/plan";
import { getSessionEmail } from "@/lib/session";
import { getOrCreateUserId } from "@/lib/users";
import { AppHeader } from "../components/AppHeader";
import { ConfirmSubmit, SubmitButton } from "../components/ConfirmSubmit";
import s from "../painel.module.css";
import ui from "../ui.module.css";
import p from "./planejamento.module.css";
import { adicionarLinha, editarLinha, removerLinha, salvarRealizado, salvarRenda, trazerCadastroAntigo } from "./actions";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "123450" centavos -> "1234,50" para preencher campos. */
const inputValue = (cents: number) => centsToMoney(cents).replace(".", ",");

function Diff({ planned, actual }: { planned: number; actual: number }) {
  const d = planned - actual;
  if (d === 0) return <span className={ui.muted}>—</span>;
  return <span className={d < 0 ? ui.negative : ui.positive}>{d < 0 ? `passou ${brlCents(-d)}` : `sobra ${brlCents(d)}`}</span>;
}

function LineFields({ month, row, sections }: { month: string; row?: PlanRow; sections: string[] }) {
  const l = row?.line;
  return (
    <>
      <input type="hidden" name="month" value={month} />
      <label>
        Lançamento
        <input name="name" required maxLength={80} defaultValue={l?.name ?? ""} placeholder="Ex.: Conta de luz…" />
      </label>
      <label>
        Previsto (R$){row ? ` a partir de ${monthShortLabel(month)}` : ""}
        <input name="amount" required inputMode="decimal" maxLength={20} defaultValue={row ? inputValue(row.plannedCents) : ""} placeholder="Ex.: 300,00…" />
      </label>
      <label>
        Grupo
        <select name="group" defaultValue={l?.group ?? "fixas"}>
          {PLAN_GROUPS.map((g) => (
            <option key={g.key} value={g.key}>
              {g.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Seção
        <input name="section" required maxLength={80} list="secoes" defaultValue={l?.section ?? sections.at(-1) ?? ""} placeholder="Ex.: Casa…" />
      </label>
      <label>
        Como é pago
        <select name="payment" defaultValue={l?.payment ?? "outside"}>
          <option value="outside">Fora do cartão (boleto, Pix, débito)</option>
          <option value="card">No cartão (soma as compras ligadas)</option>
        </select>
      </label>
      <label>
        Categoria no cartão
        <input name="category" maxLength={80} list="lista-categorias" defaultValue={l?.category ?? ""} placeholder="Opcional. Ex.: Supermercado…" />
      </label>
      <label>
        Dia do pagamento
        <input name="dueDay" type="number" inputMode="numeric" min={1} max={31} defaultValue={l?.dueDay ?? ""} placeholder="Opcional" />
      </label>
    </>
  );
}

function sourceLabel(r: PlanRow): string {
  if (r.source === "manual") return "digitado";
  if (r.source === "card") {
    const n = `${r.purchases} ${r.purchases === 1 ? "compra" : "compras"} no cartão`;
    return r.line.category ? `${n} · ${r.line.category}` : n;
  }
  return "previsto";
}

function GroupLines({ group, month, sections }: { group: PlanGroupView; month: string; sections: string[] }) {
  return (
    <div className={p.lines}>
      <div className={p.head} aria-hidden="true">
        <span>Lançamento</span>
        <span>Previsto</span>
        <span>Realizado</span>
        <span>Diferença</span>
        <span />
      </div>
      {group.sections.map((sec) => (
        <div key={sec.name} className={p.block} role="group" aria-label={`Seção ${sec.name}`}>
          <div className={p.blockHead}>
            <span className={p.blockName}>
              {sec.name}
              <span className={p.count}>
                {sec.rows.length} {sec.rows.length === 1 ? "linha" : "linhas"}
              </span>
            </span>
            <span className={p.fig} data-label="Previsto">
              {brlCents(sec.plannedCents)}
            </span>
            <span className={p.fig} data-label="Realizado">
              {brlCents(sec.actualCents)}
            </span>
            <span className={p.fig} data-label="Diferença">
              <Diff planned={sec.plannedCents} actual={sec.actualCents} />
            </span>
            <span />
          </div>
          {sec.rows.map((r) => (
            <details key={r.line.id} id={`linha-${r.line.id}`} className={p.item}>
              <summary className={p.row}>
                <span className={p.name}>
                  {r.line.name}
                  <span className={p.sub}>{sourceLabel(r)}</span>
                </span>
                <span className={p.fig} data-label="Previsto">
                  {brlCents(r.plannedCents)}
                </span>
                <span className={p.fig} data-label="Realizado">
                  {brlCents(r.actualCents)}
                </span>
                <span className={p.fig} data-label="Diferença">
                  <Diff planned={r.plannedCents} actual={r.actualCents} />
                </span>
                <span className={p.chev} aria-hidden="true">
                  ›
                </span>
              </summary>
              <div className={p.editor}>
                <form action={editarLinha} className={ui.form} autoComplete="off">
                  <input type="hidden" name="id" value={r.line.id} />
                  <LineFields month={month} row={r} sections={sections} />
                  <div className={ui.formActions}>
                    <SubmitButton label="Salvar linha" />
                    <span className={p.hint}>Nome, grupo, seção e forma de pagamento valem para todos os meses; o valor, de {monthLabel(month)} em diante.</span>
                  </div>
                </form>
                <div className={p.editorRow}>
                  <form action={salvarRealizado} className={ui.form} autoComplete="off" style={{ flex: "1 1 320px" }}>
                    <input type="hidden" name="id" value={r.line.id} />
                    <input type="hidden" name="month" value={month} />
                    <label>
                      Realizado em {monthLabel(month)} (R$)
                      <input
                        name="amount"
                        inputMode="decimal"
                        maxLength={20}
                        defaultValue={r.source === "manual" ? inputValue(r.actualCents) : ""}
                        placeholder={r.line.payment === "card" ? "Vazio = soma do cartão" : "Vazio = igual ao previsto"}
                      />
                    </label>
                    <div className={ui.formActions}>
                      <SubmitButton label="Salvar realizado" />
                    </div>
                  </form>
                  <form action={removerLinha}>
                    <input type="hidden" name="id" value={r.line.id} />
                    <input type="hidden" name="month" value={month} />
                    <ConfirmSubmit
                      label={`Remover de ${monthShortLabel(month)} em diante`}
                      question={`Remover "${r.line.name}" de ${monthLabel(month)} em diante? Os meses anteriores ficam como estão.`}
                    />
                  </form>
                </div>
              </div>
            </details>
          ))}
        </div>
      ))}
    </div>
  );
}

async function Planejamento({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const email = await getSessionEmail();
  if (!email) redirect("/login");
  const userId = await getOrCreateUserId(email);
  const db = getDb();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);

  const data = await loadFinance(userId);
  const current = monthOf(data.today);
  const month = MONTH_RE.test(one("mes") ?? "") ? (one("mes") as string) : current;
  const income = data.incomeFor(month);
  const view = planForMonth(data.plan, data.entries, month, income, data.planAssign);

  const [[oldFixed], [oldBudgets], myCategories] = await Promise.all([
    db.select({ n: count() }).from(fixedExpenses).where(eq(fixedExpenses.userId, userId)),
    db.select({ n: count() }).from(budgets).where(eq(budgets.userId, userId)),
    db.select({ name: categories.name }).from(categories).where(eq(categories.userId, userId)),
  ]);
  const oldCount = oldFixed.n + oldBudgets.n;

  // Compras do cartão sem linha no mês, por categoria (para ligar em Faturas ou por categoria).
  const assigned = assignEntries(data.entries, data.plan, month, data.planAssign);
  const cardByCat = new Map<string, number>();
  const unplannedByCat = new Map<string, number>();
  for (const e of data.entries) {
    if (e.month !== month || e.origin === "fixed") continue;
    cardByCat.set(e.category, (cardByCat.get(e.category) ?? 0) + e.cents);
    if (assigned.get(e.id)?.lineId === null) unplannedByCat.set(e.category, (unplannedByCat.get(e.category) ?? 0) + e.cents);
  }
  const unplanned = [...unplannedByCat].filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
  const categoryNames = [...new Set([...myCategories.map((c) => translateCategory(c.name)), ...cardByCat.keys()])].sort((a, b) => a.localeCompare(b));
  const sections = [...new Set(data.plan.map((l) => l.section))];
  const hasLines = view.groups.some((g) => g.sections.length > 0);
  const free = income - view.plannedCents;

  const href = (m: string) => (m === current ? "/planejamento" : `/planejamento?mes=${m}`);
  const msg = one("adicionado")
    ? "Linha adicionada."
    : one("salvo")
      ? "Salvo."
      : one("removido")
        ? `Linha removida de ${monthLabel(month)} em diante.`
        : one("trazido")
          ? `${one("trazido")} itens do cadastro antigo viraram linhas do planejamento. Confira o grupo e a seção de cada um.`
          : null;
  const defaults = { group: one("grupo"), section: one("secao"), payment: one("pagamento") };

  return (
    <div className={s.root}>
      <div className={ui.pageHead}>
        <div>
          <h1>Planejamento</h1>
          <p className={ui.lede}>
            Previsto e realizado de {monthLabel(month)}. Linhas pagas no cartão somam as compras ligadas a elas em Faturas (sem escolha, as da categoria) na fatura que vence no mês; as
            pagas fora do cartão contam o previsto, ou o valor que você digitar. Clique numa linha para ajustar.
          </p>
        </div>
        <nav className={s.months} aria-label="Mês do planejamento">
          <Link href={href(addMonths(month, -1))} aria-label={`Ver ${monthLabel(addMonths(month, -1))}`}>
            ‹
          </Link>
          {[addMonths(month, -1), month, addMonths(month, 1)].map((m) =>
            m === month ? (
              <span key={m} className={s.current} aria-current="page">
                {monthShortLabel(m)}
              </span>
            ) : (
              <Link key={m} href={href(m)}>
                {monthShortLabel(m)}
              </Link>
            ),
          )}
          <Link href={href(addMonths(month, 1))} aria-label={`Ver ${monthLabel(addMonths(month, 1))}`}>
            ›
          </Link>
        </nav>
      </div>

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
      {oldCount > 0 && (
        <div className={ui.callout}>
          Você tem {oldFixed.n} contas fixas e {oldBudgets.n} limites por categoria do cadastro antigo; eles não entram mais nas contas.{" "}
          <form action={trazerCadastroAntigo} style={{ display: "inline" }}>
            <input type="hidden" name="month" value={month} />
            <button type="submit" className={ui.linkButton}>
              Trazer para o planejamento
            </button>
          </form>
        </div>
      )}

      <section className={ui.section} aria-labelledby="resumo">
        <div className={ui.sectionHead}>
          <h2 id="resumo">Resumo de {monthLabel(month)}</h2>
          <p className={ui.note}>{income > 0 ? (free >= 0 ? `${brlCents(free)} do salário ainda sem destino` : `Previsto passa o salário em ${brlCents(-free)}`) : "Informe o salário líquido"}</p>
        </div>
        <div className={ui.scrollX}>
          <table className={p.summary}>
            <thead>
              <tr>
                <th scope="col">Grupo</th>
                <th scope="col">Previsto</th>
                <th scope="col">% do salário</th>
                <th scope="col">Realizado</th>
                <th scope="col">Diferença</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>Salário líquido</strong>
                </td>
                <td>{brlCents(income)}</td>
                <td>{income > 0 ? "100%" : "—"}</td>
                <td />
                <td />
              </tr>
              {view.groups.map((g) => (
                <tr key={g.key}>
                  <td>
                    <span className={`${p.swatch} ${p[`g-${g.key}`]}`} aria-hidden="true" />
                    <a href={`#g-${g.key}`}>{g.label}</a>
                  </td>
                  <td>{brlCents(g.plannedCents)}</td>
                  <td>{g.incomePercent === null ? "—" : `${g.incomePercent.toLocaleString("pt-BR")}%`}</td>
                  <td>{brlCents(g.actualCents)}</td>
                  <td>
                    <Diff planned={g.plannedCents} actual={g.actualCents} />
                  </td>
                </tr>
              ))}
              {view.unplannedCardCents !== 0 && (
                <tr>
                  <td>
                    <a href="#fora">No cartão, fora do planejamento</a>
                  </td>
                  <td>—</td>
                  <td />
                  <td>{brlCents(view.unplannedCardCents)}</td>
                  <td />
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <td>Total gastos</td>
                <td>{brlCents(view.plannedCents)}</td>
                <td>{income > 0 ? `${(Math.round((1000 * view.plannedCents) / income) / 10).toLocaleString("pt-BR")}%` : "—"}</td>
                <td>{brlCents(view.actualCents)}</td>
                <td>
                  <Diff planned={view.plannedCents} actual={view.actualCents} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <details className={p.item} style={{ marginTop: 12 }}>
          <summary className={ui.linkButton}>Alterar salário líquido</summary>
          <form action={salvarRenda} className={ui.form} autoComplete="off" style={{ paddingTop: 12 }}>
            <input type="hidden" name="month" value={month} />
            <label>
              Salário líquido (R$) a partir de {monthShortLabel(month)}
              <input name="amount" required inputMode="decimal" maxLength={20} defaultValue={income ? inputValue(income) : ""} placeholder="Ex.: 10.000,00…" />
            </label>
            <label className={ui.check}>
              <input name="oneOff" type="checkbox" /> Só neste mês (13º, bônus)
            </label>
            <div className={ui.formActions}>
              <SubmitButton label="Salvar salário" />
            </div>
          </form>
        </details>
      </section>

      {!hasLines && (
        <p className={ui.empty}>
          Nenhuma linha em {monthLabel(month)} ainda. Comece pelo salário e depois adicione as linhas em <a href="#nova-linha">Nova linha</a>.
        </p>
      )}

      {view.groups
        .filter((g) => g.sections.length > 0)
        .map((g) => (
          <section key={g.key} className={`${p.group} ${p[`g-${g.key}`]}`} aria-labelledby={`g-${g.key}`}>
            <header className={p.groupHead}>
              <h2 id={`g-${g.key}`}>{g.label}</h2>
              <dl className={p.groupStats}>
                <div>
                  <dt>Previsto</dt>
                  <dd>{brlCents(g.plannedCents)}</dd>
                </div>
                <div>
                  <dt>Do salário</dt>
                  <dd>{g.incomePercent === null ? "—" : `${g.incomePercent.toLocaleString("pt-BR")}%`}</dd>
                </div>
                <div>
                  <dt>Realizado</dt>
                  <dd>{brlCents(g.actualCents)}</dd>
                </div>
                <div>
                  <dt>Diferença</dt>
                  <dd>
                    <Diff planned={g.plannedCents} actual={g.actualCents} />
                  </dd>
                </div>
              </dl>
              <div
                className={p.groupMeter}
                role="img"
                aria-label={`Realizado ${brlCents(g.actualCents)} de ${brlCents(g.plannedCents)} previstos`}
              >
                <span style={{ width: `${g.plannedCents > 0 ? Math.min(100, (100 * Math.max(g.actualCents, 0)) / g.plannedCents) : 0}%` }} />
              </div>
            </header>
            <GroupLines group={g} month={month} sections={sections} />
          </section>
        ))}

      {unplanned.length > 0 && (
        <section className={ui.section} aria-labelledby="fora">
          <div className={ui.sectionHead}>
            <h2 id="fora">No cartão, fora do planejamento</h2>
            <p className={ui.note}>
              Compras de {monthLabel(month)} sem linha, por categoria. Ligue cada compra a uma linha em{" "}
              <Link href={month === current ? "/faturas" : `/faturas?mes=${month}`}>Faturas</Link>; o sistema aprende para os próximos meses.
            </p>
          </div>
          <table className={p.summary}>
            <tbody>
              {unplanned.map(([cat, cents]) => (
                <tr key={cat}>
                  <td>{cat}</td>
                  <td>{brlCents(cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className={ui.section} aria-labelledby="nova-linha">
        <div className={ui.sectionHead}>
          <h2 id="nova-linha">Nova linha</h2>
          <p className={ui.note}>Vale de {monthLabel(month)} em diante. Linhas no cartão somam as compras ligadas a elas em Faturas (e, sem escolha, as da categoria).</p>
        </div>
        <form action={adicionarLinha} className={ui.form} autoComplete="off" key={`${one("adicionado") ?? ""}${one("erro") ?? ""}${month}`}>
          <input type="hidden" name="month" value={month} />
          <label>
            Lançamento
            <input name="name" required maxLength={80} placeholder="Ex.: Conta de luz…" autoFocus={one("adicionado") !== null} />
          </label>
          <label>
            Previsto (R$)
            <input name="amount" required inputMode="decimal" maxLength={20} placeholder="Ex.: 300,00…" />
          </label>
          <label>
            Grupo
            <select name="group" defaultValue={defaults.group ?? "fixas"}>
              {PLAN_GROUPS.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Seção
            <input name="section" required maxLength={80} list="secoes" defaultValue={defaults.section ?? ""} placeholder="Ex.: Casa…" />
          </label>
          <label>
            Como é pago
            <select name="payment" defaultValue={defaults.payment ?? "outside"}>
              <option value="outside">Fora do cartão (boleto, Pix, débito)</option>
              <option value="card">No cartão (soma as compras ligadas)</option>
            </select>
          </label>
          <label>
            Categoria no cartão
            <input name="category" maxLength={80} list="lista-categorias" placeholder="Opcional. Ex.: Supermercado…" />
          </label>
          <label>
            Dia do pagamento
            <input name="dueDay" type="number" inputMode="numeric" min={1} max={31} placeholder="Opcional" />
          </label>
          <div className={ui.formActions}>
            <SubmitButton label="Adicionar linha" />
          </div>
        </form>
      </section>

      <datalist id="secoes">
        {sections.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      <datalist id="lista-categorias">
        {categoryNames.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
    </div>
  );
}

async function Header() {
  await connection();
  const email = await getSessionEmail();
  return email ? <AppHeader current="/planejamento" email={email} /> : null;
}

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className={ui.page}>
      <Suspense fallback={null}>
        <Header />
      </Suspense>
      <main id="conteudo">
        <Suspense fallback={<p className={ui.empty}>Carregando…</p>}>
          <Planejamento searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
