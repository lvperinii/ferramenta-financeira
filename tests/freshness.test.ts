import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dayInSaoPaulo, freshness } from "../src/lib/finance/freshness.ts";

const c = (name: string, collectedAt: string | null, status = "UPDATED", syncedAt: string | null = null) => ({
  name,
  status,
  collectedAt: collectedAt ? new Date(collectedAt) : null,
  syncedAt: syncedAt ? new Date(syncedAt) : null,
});

describe("aviso de atualização do dia", () => {
  it("usa o dia de São Paulo (02:30 UTC ainda é o dia anterior)", () => {
    assert.equal(dayInSaoPaulo(new Date("2026-12-06T02:30:00Z")), "2026-12-05");
    assert.equal(dayInSaoPaulo(new Date("2026-12-06T03:30:00Z")), "2026-12-06");
  });
  it("verde quando todos os bancos foram coletados hoje", () => {
    const f = freshness([c("Itaú", "2026-12-06T10:00:00Z"), c("XP", "2026-12-06T11:00:00Z")], "2026-12-06");
    assert.equal(f.level, "ok");
    assert.equal(f.updatedToday, 2);
    assert.equal(f.latestToday?.toISOString(), "2026-12-06T11:00:00.000Z");
  });
  it("amarelo quando algum banco ainda não atualizou hoje", () => {
    const f = freshness([c("Itaú", "2026-12-06T10:00:00Z"), c("BTG", "2026-12-05T10:00:00Z")], "2026-12-06");
    assert.equal(f.level, "stale");
    assert.equal(f.updatedToday, 1);
  });
  it("sem data de coleta, usa a leitura do app e diz isso", () => {
    const f = freshness([c("BTG", null, "UPDATED", "2026-12-06T12:00:00Z")], "2026-12-06");
    assert.equal(f.level, "ok");
    assert.equal(f.items[0].basis, "leitura");
  });
  it("vermelho quando uma conexão pede ação, mesmo atualizada", () => {
    const f = freshness([c("Amex", "2026-12-06T10:00:00Z", "LOGIN_ERROR")], "2026-12-06");
    assert.equal(f.level, "problem");
  });
  it("sem bancos conectados", () => {
    assert.equal(freshness([], "2026-12-06").level, "none");
  });
});
