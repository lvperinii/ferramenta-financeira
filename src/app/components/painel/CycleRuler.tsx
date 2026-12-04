import type { CardTimeline } from "@/lib/finance/core";
import { addDays, daysBetween } from "@/lib/finance/core";
import { brlCents, brlCompact, dayLabel } from "@/lib/finance/format";
import s from "../../painel.module.css";
import type { TipData } from "./TooltipLayer";

type Lane = CardTimeline & { color: string };

const W = 1000;
const LEFT = 150;
const RIGHT = 24;
const TOP = 34;
const LANE = 52;

const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });

/**
 * Régua do ciclo: uma faixa por cartão, de hoje até o vencimento da fatura
 * aberta. ● fatura fechada a vencer (valor cheio), ◆ fechamento do ciclo aberto,
 * ○ vencimento da fatura aberta (valor parcial). A faixa grossa é o período em
 * que uma compra ainda entra na fatura aberta.
 */
export function CycleRuler({ lanes, today }: { lanes: Lane[]; today: string }) {
  if (lanes.length === 0) return null;
  const start = addDays(today, -2);
  const lastDue = lanes.reduce((m, l) => (l.open.dueOn > m ? l.open.dueOn : m), today);
  const end = addDays(lastDue, 4);
  const span = Math.max(daysBetween(start, end), 1);
  const H = TOP + lanes.length * LANE + 8;
  const x = (d: string) => LEFT + ((W - LEFT - RIGHT) * daysBetween(start, d)) / span;

  // Divisões de mês e marcas semanais no eixo de cima.
  const months: { x: number; label: string }[] = [];
  const weeks: number[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (d.endsWith("-01")) months.push({ x: x(d), label: monthName.format(new Date(`${d}T00:00:00Z`)) });
    if (daysBetween(today, d) % 7 === 0) weeks.push(x(d));
  }

  const tx = x(today);

  return (
    <div className={s.chartScroll}>
      <svg className={s.ruler} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Régua do ciclo: fechamento e vencimento de cada cartão a partir de hoje">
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

        {/* Hoje: o traço de marca-texto */}
        <rect className={s.rulerToday} x={tx - 2} y={TOP - 10} width={4} height={H - TOP + 6} rx={2} />
        <text className={s.rulerTodayLabel} x={tx} y={TOP - 14} textAnchor="middle">
          hoje
        </text>

        {lanes.map((l, i) => {
          const cy = TOP + i * LANE + LANE / 2;
          const xClose = x(l.closesOn);
          const xOpenDue = x(l.open.dueOn);
          const closedTip: TipData | null = l.closed
            ? { t: `${l.name}: fatura fechada`, r: [[l.color, `vence ${dayLabel(l.closed.dueOn)}`, brlCents(l.closed.cents)]] }
            : null;
          const openTip: TipData = {
            t: `${l.name}: fatura aberta`,
            r: [
              [null, `fecha ${dayLabel(l.closesOn)}`, `em ${daysBetween(today, l.closesOn)} dias`],
              [l.color, `vence ${dayLabel(l.open.dueOn)}`, `${brlCents(l.open.cents)} até agora`],
            ],
          };
          return (
            <g key={l.cardId}>
              <text className={s.rulerLane} x={0} y={cy + 4}>
                {l.name.length > 18 ? `${l.name.slice(0, 17)}…` : l.name}
              </text>
              <line className={s.rulerTrack} x1={LEFT} x2={W - RIGHT} y1={cy} y2={cy} />
              {/* Período em que uma compra ainda entra na fatura aberta */}
              <line x1={tx} x2={xClose} y1={cy} y2={cy} stroke={l.color} strokeWidth={6} strokeLinecap="round" opacity={0.35} />
              <line x1={xClose} x2={xOpenDue} y1={cy} y2={cy} stroke={l.color} strokeWidth={2} />

              {l.closed && closedTip && (
                <g data-tip={JSON.stringify(closedTip)} tabIndex={0} className={s.rulerHit} aria-label={`${l.name}: fatura fechada de ${brlCents(l.closed.cents)}, vence ${dayLabel(l.closed.dueOn)}`}>
                  <circle cx={x(l.closed.dueOn)} cy={cy} r={12} fill="transparent" />
                  <circle cx={x(l.closed.dueOn)} cy={cy} r={6} fill={l.color} className={s.rulerRing} />
                  <text className={s.rulerAmount} x={x(l.closed.dueOn)} y={cy - 12} textAnchor="middle">
                    {brlCompact(l.closed.cents)}
                  </text>
                </g>
              )}

              <g data-tip={JSON.stringify(openTip)} tabIndex={0} className={s.rulerHit} aria-label={`${l.name}: fecha ${dayLabel(l.closesOn)}, fatura aberta de ${brlCents(l.open.cents)} vence ${dayLabel(l.open.dueOn)}`}>
                <rect x={xClose - 12} y={cy - 12} width={xOpenDue - xClose + 24} height={24} fill="transparent" />
                <path d={`M${xClose},${cy - 6}L${xClose + 6},${cy}L${xClose},${cy + 6}L${xClose - 6},${cy}Z`} fill={l.color} className={s.rulerRing} />
                <circle cx={xOpenDue} cy={cy} r={5.5} className={s.rulerHollow} stroke={l.color} />
                <text className={s.rulerMeta} x={xClose} y={cy + 20} textAnchor="middle">
                  fecha {dayLabel(l.closesOn)}
                </text>
                <text className={s.rulerAmountMuted} x={xOpenDue} y={cy - 12} textAnchor="middle">
                  {brlCompact(l.open.cents)}
                </text>
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
