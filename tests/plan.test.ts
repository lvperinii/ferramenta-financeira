import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Entry } from "../src/lib/finance/core.ts";
import { type PlanLine, planBudgets, planFixedEntries, planForMonth } from "../src/lib/finance/plan.ts";

// Dados FICTÍCIOS.

const line = (over: Partial<PlanLine>): PlanLine => ({
  id: "l",
  group: "fixas",
  section: "Casa",
  name: "Linha",
  position: 1,
  payment: "outside",
  category: null,
  dueDay: null,
  startMonth: "2026-12",
  endMonth: null,
  amounts: [{ month: "2026-12", cents: 10000 }],
  actuals: new Map(),
  ...over,
});

const entry = (month: string, category: string, cents: number, origin: Entry["origin"] = "card"): Entry => ({
  id: `${month}${category}${cents}`,
  origin,
  cardId: origin === "fixed" ? null : "c",
  date: `${month}-10`,
  month,
  description: "x",
  category,
  cents,
  installment: null,
  totalInstallments: null,
  originDate: null,
});

const lines = [
  line({ id: "aluguel", name: "Moradia", position: 1, dueDay: 31, amounts: [{ month: "2026-12", cents: 400000 }, { month: "2027-03", cents: 420000 }] }),
  line({ id: "mercado", name: "Mercado", position: 2, payment: "card", category: "Mercado", amounts: [{ month: "2026-12", cents: 200000 }] }),
  line({ id: "rest", group: "lazer", section: "Momentos", name: "Restaurantes", position: 3, payment: "card", category: "Restaurantes", amounts: [{ month: "2026-12", cents: 100000 }] }),
  line({ id: "inv", group: "investimentos", section: "Futuro", name: "Carteira", position: 4, amounts: [{ month: "2026-12", cents: 150000 }], endMonth: "2027-01" }),
];

describe("planejamento", () => {
  it("valor previsto vale a partir do mês até a próxima mudança", () => {
    const e = planFixedEntries(lines, ["2026-12", "2027-02", "2027-03"]).filter((x) => x.description === "Moradia");
    assert.deepEqual(
      e.map((x) => [x.month, x.cents, x.date]),
      [
        ["2026-12", 400000, "2026-12-31"],
        ["2027-02", 400000, "2027-02-28"],
        ["2027-03", 420000, "2027-03-31"],
      ],
    );
  });
  it("linha encerrada some depois do mês final; não começa antes do início", () => {
    const months = (id: string) => planFixedEntries(lines, ["2026-11", "2026-12", "2027-01", "2027-02"]).filter((x) => x.id.includes(id)).map((x) => x.month);
    assert.deepEqual(months("inv"), ["2026-12", "2027-01"]);
    assert.deepEqual(months("aluguel"), ["2026-12", "2027-01", "2027-02"]);
  });
  it("linhas no cartão viram limite da categoria, não lançamento", () => {
    assert.deepEqual([...planBudgets(lines, "2026-12")], [["Mercado", 200000], ["Restaurantes", 100000]]);
    assert.equal(planFixedEntries(lines, ["2026-12"]).some((x) => x.description === "Mercado"), false);
  });
  it("realizado: cartão pela categoria, fora pelo previsto ou pelo digitado", () => {
    const withManual = lines.map((l) => (l.id === "aluguel" ? { ...l, actuals: new Map([["2026-12", 410000]]) } : l));
    const entries = [entry("2026-12", "Mercado", 150000), entry("2026-12", "Mercado", -5000), entry("2026-12", "Uber", 3000), entry("2026-11", "Mercado", 99999)];
    const v = planForMonth(withManual, entries, "2026-12", 1000000);
    const rows = v.groups.flatMap((g) => g.sections.flatMap((s) => s.rows.map((r) => [r.line.id, r.plannedCents, r.actualCents, r.source])));
    assert.deepEqual(rows, [
      ["aluguel", 400000, 410000, "manual"],
      ["mercado", 200000, 145000, "card"],
      ["rest", 100000, 0, "card"],
      ["inv", 150000, 150000, "planned"],
    ]);
    assert.equal(v.unplannedCardCents, 3000);
    assert.equal(v.plannedCents, 850000);
    assert.equal(v.actualCents, 410000 + 145000 + 0 + 150000 + 3000);
    assert.deepEqual(v.groups.map((g) => [g.key, g.plannedCents, g.incomePercent]), [
      ["fixas", 600000, 60],
      ["lazer", 100000, 10],
      ["compras", 0, 0],
      ["investimentos", 150000, 15],
    ]);
  });
  it("lançamentos fixos não contam como gasto no cartão", () => {
    const v = planForMonth(lines, [entry("2026-12", "Mercado", 1000, "fixed")], "2026-12", 0);
    assert.equal(v.groups[0].sections[0].rows[1].actualCents, 0);
    assert.equal(v.groups[0].incomePercent, null);
  });
});
