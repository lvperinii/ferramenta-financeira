import type { RulerLane } from "@/lib/finance/core";
import { addDays, daysBetween } from "@/lib/finance/core";
import { brlCents, brlCompact, dayLabel } from "@/lib/finance/format";
import s from "../../painel.module.css";
import type { TipData } from "./TooltipLayer";

type Lane = RulerLane & { color: string };

const W = 1000;
const RIGHT = 28;
const TOP = 34;
const LANE = 52;
/** Largura média de um caractere no rótulo (14px, IBM Plex Sans). */
const CHAR = 7.4;
const LABEL_MAX = 230;

const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });

function lastDayOfMonth(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Quebra o nome em até duas linhas quando ele não cabe numa só. */
function labelLines(name: string, maxChars: number): string[] {
  if (name.length <= maxChars) return [name];
  const words = name.split(" ");
  let first = "";
  while (words.length && `${first} ${words[0]}`.trim().length <= maxChars) first = `${first} ${words.shift()}`.trim();
  const rest = words.join(" ");
  return [first || name.slice(0, maxChars), rest.length > maxChars ? `${rest.slice(0, maxChars - 1)}…` : rest].filter(Boolean);
}

/**
 * Régua do ciclo, só com o mês corrente: em cada cartão, a fatura que vence
 * neste mês (● fechada ou ○ ainda aberta, com o mesmo valor da tabela) e o
 * fechamento do ciclo aberto (◆). A faixa larga mostra até quando uma compra
 * feita hoje ainda entra numa fatura deste mês.
 */
export function CycleRuler({ lanes, today }: { lanes: Lane[]; today: string }) {
  if (lanes.length === 0) return null;
  const longest = Math.max(...lanes.map((l) => l.name.length));
  const left = Math.min(LABEL_MAX, Math.max(130, Math.ceil(longest * CHAR) + 20));
  const maxChars = Math.floor((left - 20) / CHAR);

  const start = addDays(today, -2);
  const lastDue = lanes.reduce((m, l) => (l.monthBill && l.monthBill.dueOn > m ? l.monthBill.dueOn : m), today);
  const end = addDays(lastDue > lastDayOfMonth(today) ? lastDue : lastDayOfMonth(today), 2);
  const span = Math.max(daysBetween(start, end), 1);
  const H = TOP + lanes.length * LANE + 8;
  const x = (d: string) => left + ((W - left - RIGHT) * daysBetween(start, d)) / span;
  const inRange = (d: string) => d >= start && d <= end;

  const months: { x: number; label: string }[] = [];
  const weeks: number[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (d.endsWith("-01")) months.push({ x: x(d), label: monthName.format(new Date(`${d}T00:00:00Z`)) });
    if (daysBetween(today, d) % 7 === 0) weeks.push(x(d));
  }
  const tx = x(today);

  return (
    <div className={s.chartScroll}>
      <svg className={s.ruler} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Régua do ciclo: faturas que vencem neste mês e fechamento de cada cartão">
        {weeks.map((wx) => (
          <line key={wx} className={s.rulerTick} x1={wx} x2={wx} y1={TOP - 6} y2={H - 4} />
        ))}
        {months.map((m) => (
          <g key={m.label}>
            <line className={s.rulerMonth} x1={m.x} x2={m.x} y1={8} y2={H - 4} />
            <text className={s.rulerMonthLabel} x={m.x + 6} y={18}>
              {m.label}
            </text>
          </g>
        ))}

        <rect className={s.rulerToday} x={tx - 2} y={TOP - 10} width={4} height={H - TOP + 6} rx={2} />
        <text className={s.rulerTodayLabel} x={tx} y={TOP - 14} textAnchor="middle">
          hoje
        </text>

        {lanes.map((l, i) => {
          const cy = TOP + i * LANE + LANE / 2;
          const lines = labelLines(l.name, maxChars);
          const closeVisible = inRange(l.closesOn);
          const xClose = x(closeVisible ? l.closesOn : end);
          const bill = l.monthBill;
          const xDue = bill ? x(bill.dueOn) : null;
          // Faixa de compras: de hoje ao fechamento, só se essa fatura vence neste mês.
          const buyUntil = l.openDueInMonth && closeVisible ? xClose : null;
          const tip: TipData = {
            t: l.name,
            r: [
              ...(bill
                ? [[l.color, `${bill.closed ? "fatura fechada" : "fatura aberta"}, vence ${dayLabel(bill.dueOn)}`, `${brlCents(bill.cents)}${bill.closed ? "" : " até agora"}`] as TipData["r"][number]]
                : [[null, "fatura deste mês", "já venceu"] as TipData["r"][number]]),
              [null, `próximo fechamento ${dayLabel(l.closesOn)}`, `em ${daysBetween(today, l.closesOn)} dias`],
            ],
          };
          return (
            <g key={l.cardId}>
              <text className={s.rulerLane} x={0} y={cy + (lines.length > 1 ? -4 : 4)}>
                {lines.map((ln, li) => (
                  <tspan key={li} x={0} dy={li === 0 ? 0 : 16}>
                    {ln}
                  </tspan>
                ))}
              </text>
              <line className={s.rulerTrack} x1={left} x2={W - RIGHT} y1={cy} y2={cy} />
              {buyUntil !== null && <line x1={tx} x2={buyUntil} y1={cy} y2={cy} stroke={l.color} strokeWidth={6} strokeLinecap="round" opacity={0.35} />}
              {bill && xDue !== null && !bill.closed && closeVisible && <line x1={xClose} x2={xDue} y1={cy} y2={cy} stroke={l.color} strokeWidth={2} />}

              <g data-tip={JSON.stringify(tip)} tabIndex={0} className={s.rulerHit} aria-label={`${l.name}: ${bill ? `${brlCents(bill.cents)}, vence ${dayLabel(bill.dueOn)}` : "fatura deste mês já venceu"}; fecha ${dayLabel(l.closesOn)}`}>
                <rect x={left} y={cy - 16} width={W - RIGHT - left} height={32} fill="transparent" />
                {closeVisible && (
                  <>
                    <path d={`M${xClose},${cy - 6}L${xClose + 6},${cy}L${xClose},${cy + 6}L${xClose - 6},${cy}Z`} fill={l.color} className={s.rulerRing} />
                    <text className={s.rulerMeta} x={xClose} y={cy + 20} textAnchor="middle">
                      fecha {dayLabel(l.closesOn)}
                    </text>
                  </>
                )}
                {bill && xDue !== null && (
                  <>
                    {bill.closed ? (
                      <circle cx={xDue} cy={cy} r={6} fill={l.color} className={s.rulerRing} />
                    ) : (
                      <circle cx={xDue} cy={cy} r={5.5} className={s.rulerHollow} stroke={l.color} />
                    )}
                    <text className={bill.closed ? s.rulerAmount : s.rulerAmountMuted} x={xDue} y={cy - 12} textAnchor="middle">
                      {brlCompact(bill.cents)}
                    </text>
                  </>
                )}
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
