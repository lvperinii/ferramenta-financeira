/*
 * Os dados de hoje já chegaram? Puro (sem banco), testado em tests/freshness.test.ts.
 * O MeuPluggy coleta cada banco uma vez por dia; aqui só se compara a data da
 * última coleta (ou, sem ela, da última leitura feita pelo app) com o dia de hoje
 * em São Paulo.
 */

/** Status da Pluggy que pedem uma ação sua (reconectar ou confirmar no banco). */
export const NEEDS_ATTENTION = new Set(["LOGIN_ERROR", "WAITING_USER_INPUT", "WAITING_USER_ACTION", "OUTDATED"]);

export type ConnectionStamp = {
  name: string;
  status: string;
  /** Quando a Pluggy coletou do banco (null se ela não informou). */
  collectedAt: Date | null;
  /** Quando o app leu os dados da Pluggy. */
  syncedAt: Date | null;
};

export type FreshItem = {
  name: string;
  /** Data usada: a da coleta ou, sem ela, a da leitura pelo app. */
  at: Date | null;
  basis: "coleta" | "leitura" | "nenhuma";
  today: boolean;
  problem: boolean;
};

export type Freshness = {
  /** ok: todos de hoje; stale: algum ainda não; problem: alguma conexão pede ação; none: sem bancos. */
  level: "ok" | "stale" | "problem" | "none";
  updatedToday: number;
  total: number;
  /** Horário mais recente entre os de hoje (para "atualizado às …"). */
  latestToday: Date | null;
  items: FreshItem[];
};

/** "AAAA-MM-DD" de um instante no fuso de São Paulo. */
export function dayInSaoPaulo(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function freshness(conns: ConnectionStamp[], today: string): Freshness {
  const items: FreshItem[] = conns.map((c) => {
    const at = c.collectedAt ?? c.syncedAt;
    return {
      name: c.name,
      at,
      basis: c.collectedAt ? "coleta" : c.syncedAt ? "leitura" : "nenhuma",
      today: at !== null && dayInSaoPaulo(at) === today,
      problem: NEEDS_ATTENTION.has(c.status),
    };
  });
  const fresh = items.filter((i) => i.today);
  const latestToday = fresh.reduce<Date | null>((a, i) => (i.at && (!a || i.at > a) ? i.at : a), null);
  const level = items.length === 0 ? "none" : items.some((i) => i.problem) ? "problem" : fresh.length === items.length ? "ok" : "stale";
  return { level, updatedToday: fresh.length, total: items.length, latestToday, items };
}
