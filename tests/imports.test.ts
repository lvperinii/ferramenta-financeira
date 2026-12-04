import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { brlToCents, ddmmBefore, parseC6, parseMercadoPago, withOccurrences } from "../src/lib/finance/imports/parse.ts";

// Todos os dados abaixo são FICTÍCIOS, só imitam o formato dos arquivos.

describe("conversões", () => {
  it("valores em reais", () => {
    assert.equal(brlToCents("R$ 1.234,56"), 123456);
    assert.equal(brlToCents("-R$ 10,00".replace("-R$", "R$ -")), -1000);
    assert.equal(brlToCents("98,00"), 9800);
    assert.throws(() => brlToCents("abc"));
  });
  it("dd/mm sem ano fica antes do vencimento", () => {
    assert.equal(ddmmBefore("05/04", "2026-11-17"), "2026-04-05");
    assert.equal(ddmmBefore("20/12", "2027-01-10"), "2026-12-20");
  });
});

describe("Mercado Pago (PDF)", () => {
  const lines = [
    "Essa é sua fatura de novembro",
    "Total | R$ 300,00",
    "Vencimento: 17/11/2026",
    "Movimentações na fatura",
    "Data | Movimentações | Valor em R$",
    "15/10 | Pagamento da fatura de outubro/2026 | R$ 999,99",
    "Cartão Visa [************1111]",
    "Data | Movimentações | Valor em R$",
    "05/04 | LOJA TESTE | Parcela 8 de 24 | R$ 100,00",
    "Total | R$ 100,00",
    "Cartão Visa [************2222]",
    "14/10 | MERCADO FICTICIO | R$ 150,00",
    "17/10 | OUTRA LOJA | Parcela 1 de 3 | R$ 50,00",
    "Total | R$ 200,00",
    "Fechamento da fatura | 12/11/2026",
  ];
  const bill = parseMercadoPago(lines);

  it("cabeçalho da fatura", () => {
    assert.equal(bill.dueDate, "2026-11-17");
    assert.equal(bill.closingDate, "2026-11-12");
    assert.equal(bill.totalCents, 30000);
    assert.deepEqual(bill.warnings, []);
  });
  it("lançamentos, parcelas, finais e pagamento como crédito", () => {
    assert.deepEqual(
      bill.rows.map((r) => [r.purchaseDate, r.description, r.cents, r.installment, r.totalInstallments, r.cardFinal]),
      [
        ["2026-10-15", "Pagamento da fatura de outubro/2026", -99999, null, null, null],
        ["2026-04-05", "LOJA TESTE", 10000, 8, 24, "1111"],
        ["2026-10-14", "MERCADO FICTICIO", 15000, null, null, "2222"],
        ["2026-10-17", "OUTRA LOJA", 5000, 1, 3, "2222"],
      ],
    );
  });
  it("avisa quando a soma não bate com o total", () => {
    const b = parseMercadoPago(lines.map((l) => (l === "Total | R$ 300,00" ? "Total | R$ 310,00" : l)));
    assert.equal(b.warnings.length, 1);
  });
  it("recusa arquivo que não é a fatura", () => {
    assert.throws(() => parseMercadoPago(["qualquer coisa"]));
  });
});

describe("C6 (planilha)", () => {
  const cells = [
    ["Nome: FULANO DE TAL     Cartão C6", null, null, null, null, null, null, null, null],
    ["Data de compra", "Nome no cartão", "Final do Cartão", "Categoria", "Descrição", "Parcela", "Valor (em US$)", "Cotação (em R$)", "Valor (em R$)"],
    ["13/06/2026", "FULANO", "1234", "Departamento", "LOJA A", "5/5", 0, 0, 99.18],
    ["15/10/2026", "FULANO", "1234", "-", "Pag Fatura Boleto", "Única", 0, 0, -1449.89],
    ["09/11/2026", "FULANO", "9999", "Transporte", "APP DE CORRIDA", "Única", 0, 0, 13.98],
  ];
  const bill = parseC6("20 de Novembro", cells);

  it("vencimento pela aba e ano pela compra mais recente", () => {
    assert.equal(bill.dueDate, "2026-11-20");
    assert.equal(bill.totalCents, 9918 + 1398);
  });
  it("linhas com parcela, categoria e crédito negativo", () => {
    assert.deepEqual(
      bill.rows.map((r) => [r.purchaseDate, r.description, r.cents, r.installment, r.totalInstallments, r.cardFinal, r.bankCategory]),
      [
        ["2026-06-13", "LOJA A", 9918, 5, 5, "1234", "Departamento"],
        ["2026-10-15", "Pag Fatura Boleto", -144989, null, null, "1234", null],
        ["2026-11-09", "APP DE CORRIDA", 1398, null, null, "9999", "Transporte"],
      ],
    );
  });
  it("vencimento em janeiro com compras de dezembro vai para o ano seguinte", () => {
    const b = parseC6("10 de Janeiro", [cells[1], ["20/12/2026", "F", "1", "x", "Y", "Única", 0, 0, 10]]);
    assert.equal(b.dueDate, "2027-01-10");
  });
  it("recusa planilha sem as colunas", () => {
    assert.throws(() => parseC6("20 de Novembro", [["a", "b"]]));
  });
});

describe("anti-duplicação", () => {
  const row = { purchaseDate: "2026-10-14", description: "Mercado  X", cents: 1000, installment: null, totalInstallments: null, cardFinal: "1", bankCategory: null };
  it("mesma compra gera a mesma chave; repetição na fatura é numerada", () => {
    const a = withOccurrences("card", [row, row]);
    const b = withOccurrences("card", [{ ...row, description: "MERCADO X" }]);
    assert.notEqual(a[0].key, a[1].key);
    assert.equal(a[0].key, b[0].key);
  });
  it("a parcela seguinte é um lançamento novo", () => {
    const k2 = withOccurrences("card", [{ ...row, installment: 2, totalInstallments: 6 }])[0].key;
    const k3 = withOccurrences("card", [{ ...row, installment: 3, totalInstallments: 6 }])[0].key;
    assert.notEqual(k2, k3);
  });
});
