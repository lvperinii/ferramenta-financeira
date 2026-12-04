import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasTranslation, translateCategory } from "../src/lib/finance/categories-pt.ts";
import { categorize } from "../src/lib/finance/core.ts";

describe("categorias em português", () => {
  it("traduz nomes da Pluggy, sem depender de maiúsculas", () => {
    assert.equal(translateCategory("Groceries"), "Supermercado");
    assert.equal(translateCategory("food DELIVERY"), "Delivery de comida");
    assert.equal(hasTranslation("Gas stations"), true);
  });
  it("nome desconhecido ou já em português volta como veio", () => {
    assert.equal(translateCategory("Mercado"), "Mercado");
    assert.equal(hasTranslation("Categoria Nova"), false);
  });
  it("categorize sempre devolve em português", () => {
    assert.equal(categorize("LOJA X", "Electronics", [], null), "Eletrônicos");
    assert.equal(categorize("LOJA X", null, [], null), "Outros");
    assert.equal(categorize("LOJA X", "Shopping", [], "Groceries"), "Supermercado");
  });
  it("regra pela categoria do banco aceita o nome em inglês ou em português", () => {
    const en = [{ matchType: "pluggy_category" as const, pattern: "groceries", category: "Mercado" }];
    const pt = [{ matchType: "pluggy_category" as const, pattern: "Supermercado", category: "Mercado" }];
    assert.equal(categorize("X", "Groceries", en, null), "Mercado");
    assert.equal(categorize("X", "Groceries", pt, null), "Mercado");
  });
});
