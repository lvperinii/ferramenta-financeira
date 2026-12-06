import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Valores monetários: numeric(14,2), lidos como string pelo driver,
 * para nunca usar ponto flutuante em dinheiro.
 * IDs vindos da Pluggy ficam em colunas `pluggy_*` com índice único,
 * para que a sincronização seja idempotente (upsert).
 */

const createdAt = timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => numeric(name, { precision: 14, scale: 2 });

/** Usuários autorizados (identificados pelo e-mail Google). */
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  createdAt,
});

/** Cada banco conectado via Pluggy (um "item"). */
export const connections = pgTable(
  "connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pluggyItemId: text("pluggy_item_id").notNull(),
    connectorName: text("connector_name"),
    status: text("status").notNull(), // ex.: UPDATED, UPDATING, LOGIN_ERROR, WAITING_USER_INPUT
    // Diagnóstico: resultado da última execução na Pluggy e detalhe por produto
    // (só booleanos, datas e avisos — nenhum dado financeiro).
    executionStatus: text("execution_status"),
    statusDetail: jsonb("status_detail"),
    // Quando a Pluggy/MeuPluggy coletou os dados do banco pela última vez.
    pluggyUpdatedAt: timestamp("pluggy_updated_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    // Diagnóstico da atualização automática (nenhum dado financeiro).
    /** Próxima atualização que a Pluggy agendou por conta própria (null = nenhuma). */
    nextAutoSyncAt: timestamp("next_auto_sync_at", { withTimezone: true }),
    /** O item na Pluggy está com o endereço do webhook deste app. */
    webhookRegistered: boolean("webhook_registered"),
    /** Último pedido de atualização feito pelo app à Pluggy e o erro, se houve. */
    lastUpdateRequestAt: timestamp("last_update_request_at", { withTimezone: true }),
    lastUpdateRequestError: text("last_update_request_error"),
    createdAt,
    updatedAt,
  },
  (t) => [uniqueIndex("connections_pluggy_item_id_uq").on(t.pluggyItemId), index("connections_user_idx").on(t.userId)],
);

/** Contas bancárias e cartões de crédito. */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    pluggyAccountId: text("pluggy_account_id").notNull(),
    type: text("type").notNull(), // BANK | CREDIT
    subtype: text("subtype"),
    name: text("name").notNull(),
    currencyCode: text("currency_code").notNull().default("BRL"),
    balance: money("balance").notNull(),
    creditLimit: money("credit_limit"),
    updatedAt,
  },
  (t) => [uniqueIndex("accounts_pluggy_account_id_uq").on(t.pluggyAccountId), index("accounts_connection_idx").on(t.connectionId)],
);

/** Categorias próprias (podem mapear categorias da Pluggy). */
export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    pluggyCategoryId: text("pluggy_category_id"),
    isIncome: boolean("is_income").notNull().default(false),
    createdAt,
  },
  (t) => [uniqueIndex("categories_user_name_uq").on(t.userId, t.name)],
);

/** Movimentações. `amount` negativo = saída; positivo = entrada. */
export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    pluggyTransactionId: text("pluggy_transaction_id").notNull(),
    date: date("date").notNull(),
    description: text("description").notNull(),
    amount: money("amount").notNull(),
    currencyCode: text("currency_code").notNull().default("BRL"),
    pluggyCategory: text("pluggy_category"),
    // Categoria escolhida por você; tem prioridade sobre a da Pluggy.
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    status: text("status"), // POSTED | PENDING
    // Cartão de crédito (creditCardMetadata da Pluggy)
    purchaseDate: date("purchase_date"),
    installmentNumber: integer("installment_number"),
    totalInstallments: integer("total_installments"),
    pluggyBillId: text("pluggy_bill_id"),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex("transactions_pluggy_transaction_id_uq").on(t.pluggyTransactionId),
    index("transactions_account_date_idx").on(t.accountId, t.date),
    index("transactions_category_idx").on(t.categoryId),
  ],
);

/** Posições de investimento. */
export const investments = pgTable(
  "investments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    pluggyInvestmentId: text("pluggy_investment_id").notNull(),
    type: text("type").notNull(),
    name: text("name").notNull(),
    balance: money("balance").notNull(),
    currencyCode: text("currency_code").notNull().default("BRL"),
    updatedAt,
  },
  (t) => [uniqueIndex("investments_pluggy_investment_id_uq").on(t.pluggyInvestmentId)],
);

/** Faturas de cartão (só aparecem na Pluggy depois de fechadas; depende do banco). */
export const creditCardBills = pgTable(
  "credit_card_bills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    pluggyBillId: text("pluggy_bill_id").notNull(),
    dueDate: date("due_date").notNull(),
    closingDate: date("closing_date"),
    totalAmount: money("total_amount"),
    updatedAt,
  },
  (t) => [uniqueIndex("credit_card_bills_pluggy_bill_id_uq").on(t.pluggyBillId), index("credit_card_bills_account_idx").on(t.accountId)],
);

/**
 * Cadastro dos cartões: ciclo de fechamento/vencimento usado para saber em que
 * mês (competência) cada compra é paga. Ligado à conta CREDIT vinda da Pluggy.
 */
export const cards = pgTable(
  "cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    bank: text("bank"),
    issuer: text("issuer"),
    closingDay: integer("closing_day").notNull(),
    dueDay: integer("due_day").notNull(),
    closingDayGoesTo: text("closing_day_goes_to").notNull().default("next"), // next | current
    installmentDateMode: text("installment_date_mode").notNull().default("purchase"), // purchase | posting
    // Sinal das compras enviado pelo banco: auto | normal | inverted
    signMode: text("sign_mode").notNull().default("auto"),
    // Cartão reserva: usado de vez em quando; fica discreto no painel quando parado.
    reserve: boolean("reserve").notNull().default(false),
    // Limite total informado pelo usuário; vale no lugar do que a Pluggy informa.
    creditLimit: money("credit_limit"),
    rewards: text("rewards"),
    createdAt,
  },
  (t) => [index("cards_user_idx").on(t.userId), uniqueIndex("cards_account_uq").on(t.accountId)],
);

/**
 * Faturas fechadas importadas por arquivo (cartões sem Open Finance).
 * O arquivo em si nunca é guardado: só o hash (para recusar reenvio idêntico)
 * e o resultado da leitura.
 */
export const billImports = pgTable(
  "bill_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(), // c6 | mercadopago
    dueDate: date("due_date").notNull(),
    closingDate: date("closing_date"),
    totalAmount: money("total_amount"),
    fileName: text("file_name").notNull(),
    fileHash: text("file_hash").notNull(),
    rowsInserted: integer("rows_inserted").notNull(),
    rowsSkipped: integer("rows_skipped").notNull(),
    createdAt,
  },
  (t) => [uniqueIndex("bill_imports_user_hash_uq").on(t.userId, t.fileHash), index("bill_imports_card_idx").on(t.cardId)],
);

/**
 * Lançamentos vindos de faturas importadas. `dedupe_key` (único por usuário)
 * impede que a mesma compra/parcela entre duas vezes, mesmo de arquivos
 * diferentes. Valor com sinal como em `transactions`: negativo = gasto.
 */
export const importedTransactions = pgTable(
  "imported_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    importId: uuid("import_id")
      .notNull()
      .references(() => billImports.id, { onDelete: "cascade" }),
    dueDate: date("due_date").notNull(),
    purchaseDate: date("purchase_date").notNull(),
    description: text("description").notNull(),
    amount: money("amount").notNull(),
    installmentNumber: integer("installment_number"),
    totalInstallments: integer("total_installments"),
    cardFinal: text("card_final"),
    bankCategory: text("bank_category"),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt,
  },
  (t) => [uniqueIndex("imported_transactions_user_key_uq").on(t.userId, t.dedupeKey), index("imported_transactions_card_due_idx").on(t.cardId, t.dueDate)],
);

/** (Antigo) Contas fixas pagas fora do cartão; substituídas por `plan_lines`. Só lidas para levar ao planejamento. */
export const fixedExpenses = pgTable(
  "fixed_expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    amount: money("amount").notNull(),
    dueDay: integer("due_day").notNull(),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    startMonth: date("start_month"),
    endMonth: date("end_month"),
    createdAt,
  },
  (t) => [index("fixed_expenses_user_idx").on(t.userId)],
);

/**
 * Renda mensal. Vale a partir de `month` até o próximo registro;
 * `oneOff` = só naquele mês (13º, bônus).
 */
export const incomes = pgTable(
  "incomes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    amount: money("amount").notNull(),
    oneOff: boolean("one_off").notNull().default(false),
    createdAt,
  },
  (t) => [uniqueIndex("incomes_user_month_oneoff_uq").on(t.userId, t.month, t.oneOff)],
);

/** Regras de categorização: trecho da descrição ou categoria da Pluggy -> sua categoria. */
export const categoryRules = pgTable(
  "category_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    matchType: text("match_type").notNull(), // description | pluggy_category
    pattern: text("pattern").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    createdAt,
  },
  (t) => [index("category_rules_user_idx").on(t.userId)],
);

/**
 * (Antigo) Limite mensal por categoria; substituído por `plan_lines`. `month` = primeiro dia do mês.
 * Vale a partir desse mês até o próximo registro da mesma categoria.
 */
export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    limitAmount: money("limit_amount").notNull(),
    alertAtPercent: integer("alert_at_percent").notNull().default(80),
    createdAt,
  },
  (t) => [uniqueIndex("budgets_user_category_month_uq").on(t.userId, t.categoryId, t.month)],
);

/**
 * Planejamento mensal: cada linha é um lançamento previsto (aluguel, mercado…),
 * dentro de um grupo (fixas | lazer | compras | investimentos) e de uma seção
 * livre (Casa, Bem estar…). `payment`: "card" = o realizado vem dos gastos da
 * categoria nas faturas; "outside" = pago fora do cartão, realizado = previsto
 * ou o valor digitado no mês. Meses = primeiro dia do mês. Uma linha removida
 * ganha `end_month`, para os meses anteriores continuarem como estavam.
 */
export const planLines = pgTable(
  "plan_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    group: text("group").notNull(),
    section: text("section").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    payment: text("payment").notNull(), // card | outside
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    dueDay: integer("due_day"),
    startMonth: date("start_month").notNull(),
    endMonth: date("end_month"),
    createdAt,
  },
  (t) => [index("plan_lines_user_idx").on(t.userId)],
);

/** Valor previsto de uma linha; vale a partir de `month` até o próximo registro. */
export const planAmounts = pgTable(
  "plan_amounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    lineId: uuid("line_id")
      .notNull()
      .references(() => planLines.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    amount: money("amount").notNull(),
  },
  (t) => [uniqueIndex("plan_amounts_line_month_uq").on(t.lineId, t.month)],
);

/** Realizado digitado à mão para uma linha num mês (só daquele mês). */
export const planActuals = pgTable(
  "plan_actuals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    lineId: uuid("line_id")
      .notNull()
      .references(() => planLines.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    amount: money("amount").notNull(),
  },
  (t) => [uniqueIndex("plan_actuals_line_month_uq").on(t.lineId, t.month)],
);

/**
 * Compra do cartão ligada a uma linha do planejamento, escolhida por você.
 * `tx_key`: id da transação da Pluggy ou "imp:<id>" para faturas importadas.
 */
export const planAssignments = pgTable(
  "plan_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    txKey: text("tx_key").notNull(),
    lineId: uuid("line_id")
      .notNull()
      .references(() => planLines.id, { onDelete: "cascade" }),
    createdAt,
  },
  (t) => [uniqueIndex("plan_assignments_user_tx_uq").on(t.userId, t.txKey)],
);

/**
 * Memória: estabelecimento (descrição normalizada) -> linha do planejamento.
 * Aprendida a cada escolha; usada para já encaixar as compras dos próximos meses.
 */
export const planMemory = pgTable(
  "plan_memory",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    merchantKey: text("merchant_key").notNull(),
    lineId: uuid("line_id")
      .notNull()
      .references(() => planLines.id, { onDelete: "cascade" }),
    updatedAt,
  },
  (t) => [uniqueIndex("plan_memory_user_key_uq").on(t.userId, t.merchantKey)],
);

/**
 * Webhooks recebidos da Pluggy. `event_id` único garante que um aviso
 * repetido não seja processado duas vezes. O payload é guardado só
 * para diagnóstico: os dados reais são sempre buscados de novo na API.
 */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: text("event_id").notNull(),
    event: text("event").notNull(),
    itemId: text("item_id"),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
  },
  (t) => [uniqueIndex("webhook_events_event_id_uq").on(t.eventId)],
);

/** Trilha de auditoria de ações sensíveis (conectar/remover banco, exportar, etc.). */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    details: jsonb("details"),
    createdAt,
  },
  (t) => [index("audit_log_user_created_idx").on(t.userId, t.createdAt)],
);
