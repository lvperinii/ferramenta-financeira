import Link from "next/link";
import { type CardRules, type Entry, addMonths, daysBetween, dueDateInMonth, monthOf } from "@/lib/finance/core";
import { brlCents, dayLabel, monthLabel } from "@/lib/finance/format";
import type { CardAudit } from "@/lib/finance/load";
import ui from "../ui.module.css";
import f from "./faturas.module.css";

/** Fechamento da fatura que vence em `month`, pelo cadastro do cartão. */
function closingDateFor(month: string, card: CardRules): string {
  const closingMonth = card.dueDay > card.closingDay ? month : addMonths(month, -1);
  const [y, m] = closingMonth.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${closingMonth}-${String(Math.min(card.closingDay, last)).padStart(2, "0")}`;
}

const sum = (list: Entry[]) => list.reduce((a, e) => a + e.cents, 0);

function Row({ label, list, hint }: { label: string; list: Entry[]; hint?: string }) {
  return (
    <tr>
      <th scope="row">
        {label}
        {hint && <span className={ui.cellSub}>{hint}</span>}
      </th>
      <td className={ui.num}>{list.length}</td>
      <td className={ui.num}>{brlCents(sum(list))}</td>
    </tr>
  );
}

/**
 * Conferência da fatura: separa o total pela origem de cada lançamento e
 * mostra o que o banco enviou, para achar onde o cálculo diverge do app do banco.
 */
export function Conferencia({
  card,
  month,
  bill,
  audit,
  today,
}: {
  card: CardRules;
  month: string;
  bill: Entry[];
  audit: CardAudit | undefined;
  today: string;
}) {
  const bankBill = audit?.bills.find((b) => monthOf(b.dueDate) === month);
  const byBill = bill.filter((e) => e.origin === "card" && e.monthBy === "bill");
  const byRule = bill.filter((e) => e.origin === "card" && e.monthBy !== "bill");
  const projected = bill.filter((e) => e.origin === "projected");
  const credits = bill.filter((e) => e.cents < 0);
  const closing = closingDateFor(month, card);
  const nearClosing = byRule.filter((e) => Math.abs(daysBetween(e.date, closing)) <= 3);
  const skipped = (audit?.skipped ?? []).filter((x) => x.month === month);
  const computed = sum(bill);
  const closed = today > closing;
  const sign = audit?.sign;

  return (
    <details className={f.audit} open>
      <summary>Conferir com o banco</summary>
      <div className={f.auditBody}>
        <p className={ui.note}>
          Cadastro do cartão: fecha dia {card.closingDay}, vence dia {card.dueDay} (esta fatura: fecha {dayLabel(closing)}, vence{" "}
          {dayLabel(dueDateInMonth(month, card))}). Parcelas sem data da compra:{" "}
          {card.installmentDateMode === "purchase" ? "a data é a da compra original" : "a data é a do lançamento"}.{" "}
          <Link href="/configuracoes#cartoes">Corrigir cadastro</Link>
        </p>

        <h3>O que o banco enviou</h3>
        {audit === undefined || (audit.balanceCents === null && audit.bills.length === 0) ? (
          <p className={ui.note}>Este cartão não está ligado a uma conta do Open Finance.</p>
        ) : (
          <>
            <p>
              {bankBill ? (
                <>
                  Fatura de {monthLabel(month)}: <strong>{bankBill.totalCents === null ? "sem valor" : brlCents(bankBill.totalCents)}</strong>
                  {bankBill.closingDate ? ` (fechou em ${dayLabel(bankBill.closingDate)})` : ""}. O painel usa este valor.
                </>
              ) : (
                <>
                  <strong>O banco não enviou a fatura de {monthLabel(month)}</strong>
                  {closed ? ", embora ela já devesse ter fechado pelo cadastro" : " (ela ainda não fechou pelo cadastro)"}. O painel mostra a soma calculada
                  abaixo.
                </>
              )}
            </p>
            {audit.balanceCents !== null && (
              <p className={ui.note}>
                Saldo do cartão informado pelo banco: {brlCents(Math.abs(audit.balanceCents))}
                {audit.syncedAt
                  ? `, atualizado em ${audit.syncedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}`
                  : ""}
                .
              </p>
            )}
            {audit.bills.length > 0 && (
              <div className={ui.scrollX}>
                <table className={`${ui.table} ${f.auditTable}`}>
                  <caption className={ui.note}>Últimas faturas recebidas do banco</caption>
                  <thead>
                    <tr>
                      <th scope="col">Vencimento</th>
                      <th scope="col">Fechamento</th>
                      <th scope="col" className={ui.num}>
                        Valor
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.bills.slice(0, 4).map((b) => (
                      <tr key={b.dueDate}>
                        <td>{b.dueDate.split("-").reverse().join("/")}</td>
                        <td>{b.closingDate ? b.closingDate.split("-").reverse().join("/") : "não informado"}</td>
                        <td className={ui.num}>{b.totalCents === null ? "—" : brlCents(b.totalCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        <h3>De onde vem a soma calculada</h3>
        <div className={ui.scrollX}>
          <table className={`${ui.table} ${f.auditTable}`}>
            <thead>
              <tr>
                <th scope="col">Origem</th>
                <th scope="col" className={ui.num}>
                  Qtde.
                </th>
                <th scope="col" className={ui.num}>
                  Valor
                </th>
              </tr>
            </thead>
            <tbody>
              <Row label="Lançados pelo banco nesta fatura" list={byBill} hint="o banco indicou a fatura" />
              <Row label="Colocados nesta fatura pela data" list={byRule} hint="pelo dia de fechamento cadastrado" />
              <Row label="Parcelas previstas pelo sistema" list={projected} hint="o banco ainda não lançou" />
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Soma calculada</th>
                <td />
                <td className={ui.num}>{brlCents(computed)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <ul className={f.auditNotes}>
          {credits.length > 0 && (
            <li>
              Inclui {credits.length} {credits.length === 1 ? "estorno ou crédito, que abate" : "estornos ou créditos, que abatem"} {brlCents(-sum(credits))}.
            </li>
          )}
          {nearClosing.length > 0 && (
            <li>
              {nearClosing.length} {nearClosing.length === 1 ? "lançamento está" : "lançamentos estão"} a até 3 dias do fechamento ({brlCents(sum(nearClosing))}
              ). Se o dia de fechamento cadastrado estiver errado, eles caem na fatura errada.
            </li>
          )}
          {skipped.length > 0 && (
            <li>
              {skipped.length} {skipped.length === 1 ? "crédito foi tratado como pagamento de fatura e não abate" : "créditos foram tratados como pagamento de fatura e não abatem"}:{" "}
              {skipped.map((x) => `${x.description} (${brlCents(x.cents)}, ${dayLabel(x.date)})`).join("; ")}.
            </li>
          )}
          {sign && (sign.single || sign.installment) && (
            <li>
              O banco manda {sign.single && sign.installment ? "as compras" : sign.single ? "as compras à vista" : "as parcelas"} com o sinal invertido; o
              sistema corrige automaticamente (ajustável no cadastro do cartão).
            </li>
          )}
        </ul>
      </div>
    </details>
  );
}
