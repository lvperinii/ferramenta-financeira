import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Entry } from "../src/lib/finance/core.ts";
import { type PlanLine, SUGGESTION_THRESHOLD, assignEntries, merchantKey, merchantSimilarity, planBudgets, planFixedEntries, planForMonth } from "../src/lib/finance/plan.ts";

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

describe("memória das compras", () => {
  it("chave do estabelecimento ignora acentos, parcela e números", () => {
    assert.equal(merchantKey("Padaria São João PARC 02/10"), "PADARIA SAO JOAO");
    assert.equal(merchantKey("IFOOD *RESTAURANTE 123"), "IFOOD RESTAURANTE");
    assert.equal(merchantKey("Loja X Parcela 3 de 6"), "LOJA X");
  });
  it("parecença: mesma primeira palavra ou muitas palavras em comum", () => {
    assert.ok(merchantSimilarity("IFOOD RESTAURANTE A", "IFOOD RESTAURANTE B") >= SUGGESTION_THRESHOLD);
    assert.ok(merchantSimilarity("POSTO SHELL CENTRO", "MERCADO CENTRO") < SUGGESTION_THRESHOLD);
  });
  const e = (id: string, description: string, category: string, cents: number) => ({ ...entry("2026-12", category, cents), id, description });
  const entries = [
    e("t1", "PADARIA BOA", "Outros", 1000),
    e("t2", "IFOOD *PIZZA NOVA", "Delivery de comida", 5000),
    e("t3", "MERCADO PERTO", "Mercado", 20000),
    e("t4", "LOJA SEM REGRA", "Eletrônicos", 7000),
    e("t5#p2", "CURSO ONLINE 02/06", "Educação", 3000),
  ];
  const assign = {
    manual: new Map([["t5", "inv"]]),
    memory: [
      { key: "PADARIA BOA", lineId: "mercado" },
      { key: "IFOOD PIZZA VELHA", lineId: "rest" },
    ],
  };
  it("escolha manual, memória exata, sugestão, categoria e fora do plano", () => {
    const a = assignEntries(entries, lines, "2026-12", assign);
    assert.deepEqual(
      ["t1", "t2", "t3", "t4", "t5#p2"].map((id) => [id, a.get(id)?.lineId, a.get(id)?.source]),
      [
        ["t1", "mercado", "memory"],
        ["t2", "rest", "suggested"],
        ["t3", "mercado", "category"],
        ["t4", null, "none"],
        ["t5#p2", "inv", "manual"],
      ],
    );
  });
  it("realizado das linhas segue as compras ligadas a elas", () => {
    const v = planForMonth(lines, entries, "2026-12", 0, assign);
    const row = (id: string) => v.groups.flatMap((g) => g.sections.flatMap((s) => s.rows)).find((r) => r.line.id === id);
    assert.equal(row("mercado")?.actualCents, 21000);
    assert.equal(row("rest")?.actualCents, 5000);
    // Linha paga fora com compra do cartão ligada: vale a compra.
    assert.equal(row("inv")?.actualCents, 3000);
    assert.equal(v.unplannedCardCents, 7000);
  });
});

describe("memória com parcela grudada na descrição", () => {
  it("todas as parcelas têm a mesma chave de estabelecimento", () => {
    assert.equal(merchantKey("GASAN MOVELARIAITA01/12"), merchantKey("GASAN MOVELARIAITA03/12"));
    assert.equal(merchantKey("NUV*URBANSOFASAO P04/10"), merchantKey("NUV*URBANSOFASAO P05/10"));
    assert.equal(merchantKey("ARTISTI TRANSPLANT18/21"), "ARTISTI TRANSPLANT");
    assert.equal(merchantKey("LOJA 04/10"), "LOJA");
  });
});
