# Arquitetura — Ferramenta de Controle Financeiro Pessoal

> Documento vivo. Itens marcados com **[verificar]** dependem de informação
> de terceiros (preços, limites, comportamentos de serviços) que ainda não
> foi confirmada na documentação oficial.

## 1. Objetivo e requisitos

**Propósito:** consolidar, num só lugar e com acesso só seu, contas, cartões e
investimentos conectados via Open Finance (Pluggy), com:

1. Gastos por categoria
2. Orçamento mensal com alertas
3. Saldo e patrimônio consolidados
4. Gráficos e relatórios

**Requisitos não funcionais**

| Requisito | Meta |
|---|---|
| Confidencialidade | Dados financeiros acessíveis só a e-mails autorizados; credenciais nunca no navegador nem no Git |
| Integridade | Valores monetários exatos (sem ponto flutuante); sincronização idempotente |
| Disponibilidade | Acesso pela web e celular; tolerar indisponibilidade temporária da Pluggy |
| Privacidade (LGPD) | Mínimo de dados necessário; apagar uma conexão apaga seus dados |
| Custo | Começar nos planos gratuitos/baixos **[verificar]** |
| Manutenção | Um único projeto, tipado, com CI e atualizações automáticas de dependências |

## 2. Visão geral

```
                ┌──────────────────────────── Vercel ─────────────────────────────┐
 Navegador      │                                                                  │
 / celular ─────┼──► Proxy (src/proxy.ts) ── verifica cookie de sessão             │
  HTTPS         │        │                                                         │
                │        ▼                                                         │
                │   Páginas (Server Components)  ── auth() de novo ──┐             │
                │   Rotas de API (Route Handlers) ── auth() + origem ┤             │
                │        │                                           │             │
                │        ├──► Auth.js ◄──── OAuth ────► Google        │             │
                │        │                                           ▼             │
                │        ├──► Pluggy SDK (servidor) ◄──► API Pluggy ──► bancos      │
                │        │                                 │                       │
                │        │    /api/webhooks/pluggy/<seg> ◄─┘ (aviso de dados novos)│
                │        ▼                                                         │
                │   Drizzle ORM ──► Neon Postgres (pooled)                         │
                └──────────────────────────────────────────────────────────────────┘
```

**Stack**

| Camada | Escolha | Por quê |
|---|---|---|
| App | Next.js 16 (App Router) + TypeScript | Frontend e backend no mesmo projeto; Server Components não enviam segredos ao navegador |
| Login | Auth.js v5 + Google | Login com Gmail; o 2º fator fica na conta Google |
| Open Finance | Pluggy (`pluggy-sdk`) | Agregador com conectores dos bancos brasileiros |
| Banco | Neon Postgres + Drizzle ORM | Postgres gerenciado; schema e migrações versionados no código |
| Hospedagem | Vercel | Deploy por push; preview por PR |
| Validação | Zod | Valida variáveis de ambiente e payloads externos |

## 3. Segurança

### 3.1 Modelo de ameaças (resumo)

| Ameaça | Mitigação |
|---|---|
| Alguém acessa o app | Login só com Google; lista fechada `ALLOWED_EMAILS`; e-mail precisa estar verificado; sessão de 8 h |
| Conta Google comprometida | Ativar verificação em duas etapas (ou passkey) na conta Google — **obrigatório** |
| Vazamento das chaves da Pluggy | Chaves só em variáveis de ambiente do servidor; `server-only` impede importar em código de cliente; `.env*` no `.gitignore` |
| Navegador obtém acesso a dados bancários | O navegador só recebe o *connect token* (≈30 min, sem acesso a dados) |
| Webhook falso | Ver 3.3 |
| CSRF em rotas que alteram estado | Cookies `SameSite=Lax` (Auth.js) + checagem de `Origin` nas rotas POST |
| Clickjacking / injeção | `X-Frame-Options: DENY`, `frame-ancestors 'none'`, CSP completa (seção 3.5) |
| Navegador manda `itemId` de outra pessoa | `POST /api/pluggy/items` confere na Pluggy se o item tem o **seu** `clientUserId` |
| Abuso do "Sincronizar agora" | Intervalo mínimo de 5 min por conexão |
| Dependência vulnerável | `npm audit` no CI + Dependabot semanal |
| Vazamento por logs | Logs registram só o tipo de erro, nunca tokens, valores ou payloads completos |
| Perda de dados | Backups e restauração pontual do Neon **[verificar retenção no plano escolhido]** |

### 3.2 Autenticação e autorização em camadas

1. **Proxy** (`src/proxy.ts`): checagem rápida do cookie em toda rota. Sem sessão → página vai para `/login`; API recebe `401`.
2. **Cada página e rota** chama `auth()` de novo antes de tocar em dados (recomendação do guia de autenticação do Next.js: o proxy não deve ser a única barreira).
3. **Cada consulta ao banco** filtra pelo `user_id` do usuário logado.

### 3.3 Webhook da Pluggy

A skill de integração da Pluggy não descreve assinatura nos webhooks
**[verificar na documentação oficial se existe]**. Por isso:

- A URL do webhook contém um **segredo longo e aleatório** no caminho, comparado em tempo constante.
- O payload é tratado só como **aviso**: o app nunca grava dados vindos do webhook; ele busca tudo de novo na API da Pluggy com a própria chave.
- `eventId` com índice único → avisos repetidos são ignorados (idempotência).
- Responde em até 5 s e processa depois, como a Pluggy recomenda.
- Se a Pluggy publicar faixas de IP fixas, filtrar por IP **[verificar]**.

### 3.4 Dados e privacidade

- Dinheiro em `numeric(14,2)`, lido como string — nunca `float`.
- O e-mail **não** é enviado à Pluggy: o `clientUserId` é um HMAC do e-mail.
- Remover uma conexão: apaga o item na Pluggy e, por `ON DELETE CASCADE`, contas, transações e investimentos locais.
- Trilha de auditoria (`audit_log`) para conectar/remover banco e exportar dados.
- Neon criptografa os dados em repouso **[verificar]**; conexões sempre com TLS e
  verificação do certificado: `src/db/url.ts` converte `sslmode=require` em
  `sslmode=verify-full` (o `pg` v9 vai enfraquecer o significado de `require`).

### 3.5 Headers HTTP

Ativos: HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`,
`Permissions-Policy` e CSP completa (`next.config.ts`):

- `default-src 'self'`; `connect-src 'self'`; `object-src 'none'`
- `frame-src https://connect.pluggy.ai` (único iframe permitido: o widget)
- `form-action 'self' https://accounts.google.com` (login)
- `script-src`/`style-src` com `'unsafe-inline'`: abordagem "sem nonce" do guia
  de CSP do Next 16, compatível com páginas estáticas; o widget também injeta
  `<style>`. Melhoria futura possível: CSP com nonce (exige renderização dinâmica).

## 4. Fluxos principais

### 4.1 Login
1. `/login` → "Entrar com Google" (server action `signIn("google")`).
2. Google autentica (com 2º fator) e volta para `/api/auth/callback/google`.
3. Callback `signIn` aceita só e-mail verificado e presente em `ALLOWED_EMAILS`.
4. Sessão JWT criptografada em cookie `HttpOnly`, `Secure`, `SameSite=Lax`, 8 h.

### 4.2 Conectar um banco
1. Botão "Conectar banco" (`src/app/components/ConnectBank.tsx`) → `POST /api/pluggy/connect-token` (exige sessão e mesma origem).
2. Servidor cria o token com `createConnectToken(itemId?, { clientUserId, webhookUrl })`.
   Sem `avoidDuplicates`: no MeuPluggy cada banco é um item do mesmo conector e a
   opção bloqueava a 2ª conexão. Cuidado: conectar o mesmo banco duas vezes duplica
   as transações — use "Reconectar" em vez de "Conectar banco" para um banco já listado.
   *Atenção:* no `pluggy-sdk` 0.94 o 1º parâmetro é o `itemId` (só para **reconectar**); as opções vão no 2º.
   `webhookUrl` = `APP_URL` + `/api/webhooks/pluggy/` + `PLUGGY_WEBHOOK_SECRET` (só se `APP_URL` for HTTPS).
3. Widget Pluggy Connect abre (iframe de `connect.pluggy.ai`); você autoriza no banco.
4. `onSuccess` devolve o `itemId` → `POST /api/pluggy/items`, que **confere na Pluggy** que o item tem o seu `clientUserId`, grava a conexão e agenda a 1ª sincronização com `after()`.
5. A Pluggy envia avisos ao webhook quando há dados novos.
6. **Reconectar** (senha mudou, MFA): o painel mostra "Reconectar" e o widget abre com `updateItem`.

### 4.3 Sincronização (`src/lib/sync.ts`)
Desenho escolhido: **qualquer** aviso de um item conhecido dispara uma
ressincronização completa a partir da API. O conteúdo do aviso só serve para
saber *qual* item atualizar — nunca como dado.

1. `fetchItem` → atualiza status, `executionStatus` e `statusDetail` (diagnóstico). Se 404 → apaga a conexão local (cascade).
2. Se o item estiver `UPDATING`/`MERGING`, para aqui (dados pela metade). Nos demais
   status (inclusive `OUTDATED`, "erro na última execução") lê o que a Pluggy tem.
3. Contas: `fetchAccounts` → *upsert*; contas que sumiram são apagadas.
4. Transações: `fetchAllTransactions(accountId, { dateFrom })` (cursor; o método
   por páginas está obsoleto no SDK) dos últimos **365 dias** → *upsert* em lotes;
   transações da janela que sumiram na Pluggy são apagadas. A **categoria
   escolhida por você** (`category_id`) nunca é sobrescrita.
5. Investimentos: `fetchInvestments` paginado → *upsert*; os que sumiram são apagados.
6. Sinal do valor vem do `type` (DEBIT negativo, CREDIT positivo), não do sinal
   original, que varia entre conta e cartão.
6a. Cartões: de `creditCardMetadata` são gravados `purchaseDate`, `installmentNumber`,
   `totalInstallments` e `billId`. Faturas: `fetchCreditCardBills` (paginado) →
   *upsert* em `credit_card_bills`. Segundo a doc da Pluggy, faturas só aparecem
   depois de fechadas (depende do banco); uma falha aqui não interrompe o sync.
7. "Sincronizar agora" no painel, com intervalo mínimo de 5 min.

Webhook (`/api/webhooks/pluggy/[secret]`): segredo errado → 404; corpo validado
com zod; `event_id` único (avisos repetidos ignorados); resposta imediata e
processamento com `after()`; só `event`, `eventId` e `itemId` são guardados.

**Testado localmente** com Postgres e uma Pluggy simulada: criação, atualização,
remoção de contas/transações, preservação da categoria própria, item apagado,
segredo errado, JSON inválido e aviso repetido.

### 4.4 Orçamento por fatura (`src/lib/finance/`)
O orçamento é organizado por **competência = mês em que a fatura vence** (quando o
dinheiro sai), não pelo mês da compra — o dono usa o prazo do cartão de propósito.

- `core.ts` (puro, testado com `npm test`): ciclo de cada cartão (fechamento e
  vencimento; dia 31 em meses curtos; compra no dia do fechamento configurável),
  competência de cada transação, **projeção das parcelas futuras** (a API só traz
  as já lançadas), contas fixas recorrentes, renda e limites "a partir de" um mês,
  resumo do mês (separando parcelas de meses anteriores de compras novas),
  comprometimento dos próximos 12 meses e "onde comprar hoje" (mais dias até pagar).
- Competência de uma transação, em ordem de prioridade: vencimento da fatura
  vinculada (`billId`) → `purchaseDate` + ciclo + (parcela − 1) meses → `date` +
  ciclo, deslocando pela parcela só se o cartão estiver no modo "data da compra".
- Pagamentos de fatura são ignorados: crédito no cartão com "PAGAMENTO", "PAGTO",
  "PGTO", "PAG BOLETO", "BOLETO" ou "DEB AUT" na descrição, ou com valor igual
  (até R$ 1) ao total de uma fatura daquele cartão. Outros créditos contam como
  estorno.
- Fatura fechada pelo banco (`credit_card_bills`): o total oficial substitui a
  soma dos lançamentos daquele cartão no mês, no destaque, no resumo e no
  gráfico. Se os lançamentos somarem outro valor, o painel avisa. O diagnóstico
  lista os maiores créditos de cada cartão e como cada um foi tratado.
- Atualização: o MeuPluggy coleta os dados do banco uma vez por dia (segundo o
  README oficial); o painel mostra a data da última coleta (`pluggy_updated_at`).
  Selo no cabeçalho de todas as páginas (`UpdateStatus`, lógica pura em
  `freshness.ts`): verde quando todos os bancos têm coleta de hoje (dia de São
  Paulo), amarelo quando algum ainda não, vermelho quando uma conexão pede ação
  (LOGIN_ERROR, OUTDATED, WAITING_*). Sem data de coleta informada pela Pluggy,
  usa a hora em que o app leu os dados e diz isso.
- Sinal por banco: há bancos que mandam as compras do cartão como CREDIT. Por
  conta de cartão, se a maioria dos lançamentos (fora pagamentos) vier com sinal
  de entrada, o app inverte (`cardSignInversion`). A maioria é avaliada
  **separadamente para compras à vista e para parcelas**: o Bradesco manda os
  dois grupos com sinais opostos; o cartão tem ajuste manual
  (`sign_mode`: auto/normal/inverted). Na página inicial, compras de cartão
  aparecem positivas e estornos negativos.
- Parcelas futuras (`projectInstallments`): a API só traz as já lançadas; o
  app projeta as que faltam a partir da última parcela de cada compra. As
  parcelas de uma compra são reconhecidas por cartão, nº de parcelas, data da
  compra e descrição sem o número da parcela (`INSTALLMENT_IN_TEXT`, que pega
  também o número grudado no nome, como o Itaú manda: "LOJA01/12", "LOJA P04/10");
  o valor pode variar até R$ 1,00 (a 1ª parcela costuma
  levar os centavos do arredondamento). Duas parcelas com o mesmo número no
  mesmo mês são compras diferentes.
- Categoria: escolha manual → regra por trecho da descrição → regra por categoria
  da Pluggy → a própria categoria da Pluggy.
- Dinheiro em centavos inteiros (`parseCents`/`centsToMoney`, conversão por texto).
- `load.ts` (servidor): lê tudo do usuário logado e monta os lançamentos.
- Painel (`/`; `/orcamento` redireciona): fatura da competência em destaque,
  KPIs (renda, fixas, sobra, renda comprometida), faturas por cartão nos próximos
  12 meses (colunas empilhadas + linha "renda − fixas"), orçamento por categoria
  (medidores separando parcelas antigas), compras por dia (30 dias), cartões hoje
  (ciclo, prazo, limite usado, melhor cartão), comprometimento da renda (fixas,
  parcelas, à vista) e parcelas ativas (quanto libera quando terminam).
  Limite usado: o limite digitado no cadastro do cartão (`cards.credit_limit`)
  vale no lugar do informado pela Pluggy; o valor usado é o saldo da conta na
  Pluggy ou, para cartão sem conta ligada (faturas importadas), a soma das
  faturas ainda não vencidas com as parcelas projetadas (`outstandingCents`,
  marcado como "estimado").
  Gráficos em SVG gerado no servidor (sem biblioteca nova, compatível com a CSP);
  só o tooltip roda no navegador (`TooltipLayer`, mouse e teclado). Paleta
  categórica validada com o validador da skill dataviz contra as superfícies do
  app nos dois temas; cada gráfico tem legenda, tooltip e "Ver tabela". A cor de
  cada cartão segue a ordem de cadastro, nunca a posição num ranking.
- Páginas: `/` (painel), `/conexoes` e `/configuracoes` (cartões, renda, contas fixas,
  limites, regras); Server Actions em `app/configuracoes/actions.ts` conferem a
  sessão, validam com zod e filtram toda escrita pelo usuário.

**Testado localmente** com Postgres e dados fictícios, logado: formulários de
configuração, competências, parcelas projetadas, pagamento de fatura ignorado,
redirecionamento sem sessão. **[verificar com dados reais]**: se a data das
parcelas na Pluggy é a da compra original ou a do lançamento (opção por cartão)
e as descrições de pagamento de fatura de cada banco.

### 4.5 Desconectar um banco
`removerConexao` (Server Action): confere o dono → `deleteItem` na Pluggy
(revoga o acesso e apaga os dados de lá) → apaga os dados locais (cascade) →
registra em `audit_log`. Se a Pluggy falhar, nada é apagado localmente.

## 5. Modelo de dados

Definido em `src/db/schema.ts`:

| Tabela | Conteúdo | Chave de idempotência |
|---|---|---|
| `users` | E-mails autorizados | `email` |
| `connections` | Bancos conectados (items Pluggy) | `pluggy_item_id` |
| `accounts` | Contas e cartões, saldo, limite | `pluggy_account_id` |
| `categories` | Categorias próprias | `(user_id, name)` |
| `transactions` | Movimentações; categoria Pluggy + categoria própria | `pluggy_transaction_id` |
| `investments` | Posições | `pluggy_investment_id` |
| `budgets` | (Antigo) limite por categoria; substituído pelo planejamento, só lido para conversão | `(user_id, category_id, month)` |
| `credit_card_bills` | Faturas fechadas dos cartões | `pluggy_bill_id` |
| `cards` | Ciclo de cada cartão (fechamento, vencimento, pontos, limite total), ligado a uma conta CREDIT | `account_id` |
| `fixed_expenses` | (Antigo) contas fixas; substituídas pelo planejamento, só lidas para conversão | — |
| `plan_lines` | Linhas do planejamento: grupo, seção, nome, cartão/fora, categoria, meses de vigência | — |
| `plan_amounts` | Previsto de uma linha, vale a partir de `month` | `(line_id, month)` |
| `plan_actuals` | Realizado digitado de uma linha num mês | `(line_id, month)` |
| `plan_assignments` | Linha do planejamento escolhida para uma compra (`tx_key`: id da transação ou `imp:<id>`) | `(user_id, tx_key)` |
| `plan_memory` | Memória: estabelecimento normalizado → última linha escolhida | `(user_id, merchant_key)` |
| `incomes` | Renda a partir de um mês, ou só num mês (`one_off`) | `(user_id, month, one_off)` |
| `category_rules` | Descrição/categoria Pluggy → categoria própria | — |
| `webhook_events` | Avisos recebidos | `event_id` |
| `audit_log` | Ações sensíveis | — |

Migrações: `npm run db:generate` (gera SQL em `drizzle/` para revisão) →
commit → ao chegar no `main`, o workflow **"Migrações do banco"**
(`.github/workflows/db-migrate.yml`) roda `npm run db:migrate` com o segredo
`DATABASE_URL_UNPOOLED` do GitHub (connection string **direta**). Também pode
ser disparado manualmente na aba Actions. Migrações grandes: testar antes num
*branch* do Neon.

## 6. Organização do código

```
src/
  app/
    page.tsx                         Painel (página inicial): régua do ciclo, mês, gráficos
    conexoes/page.tsx                bancos conectados, contas, últimos lançamentos
    planejamento/                    salário, previsto x realizado por grupo/seção/linha
    faturas/                         compras de cada cartão e a linha do planejamento de cada uma
    configuracoes/                   cartões, faturas importadas, regras, diagnóstico
    components/painel/               CycleRuler, StackedColumns (SVG), TooltipLayer
    components/AppHeader.tsx         cabeçalho e navegação
    globals.css, ui.module.css       base visual e peças compartilhadas
    login/page.tsx                   login com Google
    api/auth/[...nextauth]/route.ts  rotas do Auth.js
    api/pluggy/connect-token/        cria connect token
    api/pluggy/items/                registra banco conectado
    api/webhooks/pluggy/[secret]/    recebe avisos da Pluggy
    actions.ts                       sincronizar / desconectar (Server Actions)
    components/                      ConnectBank (widget), ConnectionActions
  auth.ts                            configuração do Auth.js
  proxy.ts                           checagem de sessão em todas as rotas
  db/schema.ts, db/index.ts          Drizzle + conexão
  lib/env.ts                         variáveis de ambiente validadas
  lib/pluggy.ts                      cliente Pluggy (só servidor)
  lib/session.ts                     helpers de sessão, origem e leitura de JSON
  lib/sync.ts                        sincronização com a Pluggy
  lib/money.ts                       conversão/formatação de dinheiro
  lib/finance/core.ts                regras de fatura/orçamento (puro, testado)
  lib/finance/plan.ts                planejamento (puro, testado); plan-load.ts carrega do banco
  lib/finance/categories-pt.ts       tradução das categorias da Pluggy para o português
  lib/finance/load.ts, format.ts     carga do banco e formatação
tests/                               testes (node --test)
  lib/users.ts, lib/connections.ts   usuário, auditoria, posse de conexões
drizzle/                             migrações SQL geradas
docs/                                arquitetura e plano
.claude/skills/                      skills de referência para o Claude
```

## 7. Ambientes e operação

| Ambiente | Pluggy | Banco | Login |
|---|---|---|---|
| Local | Sandbox (`user-ok` / `password-ok`) | Branch de dev do Neon | Google (localhost como redirect) |
| Preview (PR) | Sandbox | Branch do Neon por PR **[opcional]** | Google |
| Produção | Credenciais reais | Branch principal do Neon | Google |

- **Segredos:** variáveis de ambiente da Vercel, separadas por ambiente.
- **CI:** lint, typecheck, testes, build e `npm audit` em todo PR.
- **Observabilidade:** logs da Vercel sem dados sensíveis; status das conexões no painel.
- **Atualização diária:** Vercel Cron (`vercel.json`, 09:00 UTC = 06:00 em São
  Paulo) chama `/api/cron/atualizar` com `Authorization: Bearer <CRON_SECRET>`
  (sem `CRON_SECRET` a rota responde 404; fora do `proxy`). Para cada conexão:
  lê o que a Pluggy tem (`syncConnection`) e pede nova coleta
  (`requestBankUpdate` → `updateItem`, que também registra o webhook no item,
  para conexões criadas antes do webhook existir). "Sincronizar agora" faz o
  mesmo. Conexões mostra o diagnóstico: webhook registrado, último aviso
  recebido, próxima atualização agendada pela Pluggy (`nextAutoSyncAt`) e
  resultado do último pedido (`last_update_request_*`, só código e mensagem curta).
- **Backups:** restauração pontual do Neon; exportação CSV manual pelo app (Fase 5).

## 8. Riscos e pontos em aberto

| Ponto | Situação |
|---|---|
| Preço da Pluggy e se o sandbox é gratuito | **[verificar]** no site/painel da Pluggy |
| Assinatura de webhook da Pluggy | **[verificar]**; mitigado pelo desenho da seção 3.3 |
| Formato do erro 404 da Pluggy (`isPluggyNotFound`) | **[verificar]** com o sandbox; hoje aceita `code`/`statusCode`/`status` = 404 |
| Sincronização longa (muitas transações) | Limite de 60 s por função; se estourar, dividir por conta |
| Limites dos planos gratuitos de Vercel e Neon | **[verificar]** antes da produção |
| `next-auth` v5 ainda em beta | Acompanhar releases; Dependabot ajuda |
| Next.js 16 mudou convenções (ex.: `middleware` → `proxy`) | Seguir `node_modules/next/dist/docs/` |

## 9. Design

Direção "papel de extrato": fundo `#f4f6f1`, tinta azul-marinho `#17212b`,
réguas finas no lugar de caixas e um único destaque em marca-texto `#f2d544`
(hoje na régua, item ativo do menu, mês escolhido, melhor cartão). Fontes IBM
Plex Sans e Plex Sans Condensed (números), hospedadas no app via `@fontsource`
(CSP `font-src 'self'`). Contraste de texto >= 4,5:1 nos dois temas. Elemento
central: a régua do ciclo (`CycleRuler`), uma faixa por cartão com a fatura
fechada a vencer, o fechamento e a fatura aberta. Skills usadas:
`frontend-design` (plano e revisão), `dataviz` (gráficos e paleta validada) e
`web-design-guidelines` (auditoria de UX e acessibilidade).

## 10. Faturas importadas por arquivo

Para cartões sem Open Finance (ex.: Mercado Pago em PDF, C6 em Excel com senha),
em Cartões → Importar fatura. Leitura em `src/lib/finance/imports/`:
`parse.ts` (puro, testado com dados fictícios) e `extract.ts` (servidor: texto do
PDF com `unpdf`; Excel com senha decifrado com `node:crypto` + `cfb`, padrão
ECMA-376 "agile", e lido com `fflate`). O formato é detectado pelo conteúdo.

- Nada do arquivo é guardado, nem a senha: só o hash (para recusar o mesmo arquivo)
  e os lançamentos lidos (`bill_imports`, `imported_transactions`).
- Anti-duplicação: `dedupe_key` única por usuário (cartão, data da compra,
  descrição normalizada, valor, parcela, final do cartão e ordem de repetição).
  A fatura do mês seguinte só acrescenta o que é novo (a próxima parcela, as
  compras novas); reenviar a mesma fatura não duplica nada.
- Competência = vencimento da fatura importada; o total importado é o total
  oficial do mês. Parcelas futuras são projetadas como as do Open Finance.
- "Desfazer" remove a importação e os lançamentos que vieram dela.
- **Atenção:** o pdf.js instala polyfills globais (ex.: `Uint8Array.fromBase64`
  sem base64url) que quebravam a leitura do cookie de sessão do Auth.js. A
  leitura do PDF troca esses polyfills por os originais ao terminar
  (`pdfLines` em `extract.ts`). Não remova esse cuidado.
- Cartão reserva (`cards.reserve`): some da régua quando não tem fatura no mês
  e aparece depois dos principais em "Cartões hoje".

## 11. Planejamento

O planejamento (`/planejamento`) é a única fonte de renda, contas fixas e
limites por categoria. Grupos fixos: Despesas fixas, Lazer, Compras e
aquisições, Investimentos; seções livres (Casa, Bem estar…).

- Cada linha é paga **no cartão** (o realizado é a soma das compras ligadas a
  ela nas faturas que vencem no mês, ver seção 13; a categoria é opcional e
  só pode estar em uma linha do cartão) ou **fora do cartão** (o realizado é o previsto, ou o valor
  digitado naquele mês; vira lançamento "fixo" no painel).
- O previsto vale a partir do mês em que foi digitado até a próxima mudança.
  Remover uma linha encerra ela no mês anterior; os meses passados ficam como estavam.
- Salário líquido = `incomes` (a partir do mês, ou só no mês para 13º/bônus).
- Gastos no cartão em categorias sem linha aparecem em "No cartão, fora do planejamento".
- O painel usa as linhas do cartão como limites do orçamento e as de fora como contas fixas.
- Cadastro antigo (`fixed_expenses`, `budgets`): a página oferece "Trazer para o
  planejamento", que cria as linhas e apaga os registros antigos.

## 12. Idioma das categorias

Tudo aparece em português. A Pluggy envia categorias em inglês; `categories-pt.ts`
traduz pelo nome (sem diferenciar maiúsculas) em `categorize` (painel,
planejamento), em Conexões e ao gravar categorias (`ensureCategoryId`). Nome
sem tradução conhecida aparece em Cartões → Categorias automáticas, com um campo
para traduzir (cria uma regra "a categoria do banco é"). Regras por categoria do
banco aceitam o nome em inglês ou em português.

## 13. Faturas e memória das compras

`/faturas` mostra a fatura de um cartão num mês (competência = vencimento) e,
em cada compra, um seletor com as linhas ativas do planejamento, agrupadas por
grupo e seção. Escolher a linha define grupo e seção.

Ordem de decisão (`assignEntries`, em `plan.ts`, puro e testado):

1. **escolhido por você**: `plan_assignments` da própria compra. Parcelas
   previstas (`<id>#pN`) usam a escolha da compra original (`txKeyOf`).
2. **memória**: o estabelecimento normalizado (`merchantKey`: maiúsculas, sem
   acentos, números nem marcas de parcela) já tem linha em `plan_memory`.
3. **sugestão · confira**: estabelecimento parecido (`merchantSimilarity`,
   Jaccard das palavras; mesma primeira palavra com 4+ letras conta como
   parecido) acima de `SUGGESTION_THRESHOLD`. Aplicado ao planejamento, mas
   marcado para revisar; "Confirmar" grava como escolha.
4. **pela categoria**: a categoria da compra é a de uma linha do cartão.
5. **sem linha**: fica em "No cartão, fora do planejamento".

Se nenhuma linha serve, "+ Criar nova linha…" no seletor abre um formulário
(nome, grupo, seção com as seções já usadas no grupo, previsto opcional). A
linha nasce paga no cartão, valendo a partir do mês da fatura, e a compra e o
estabelecimento já ficam ligados a ela (`criarLinha`).

Escolher uma linha grava a escolha da compra e atualiza a memória (a correção
mais recente vence). Escolher "Fora do planejamento" apaga a escolha e esquece
o estabelecimento. As ações conferem que a compra (Pluggy ou importada), o
cartão e a linha são do usuário logado; "Confirmar sugestões" recalcula no
servidor, sem confiar no formulário. Valores nunca vão na URL.

### 13.1 Conferência com o banco

Em `/faturas`, "Conferir com o banco" (`Conferencia.tsx`) mostra, para o cartão e o mês:

- o cadastro do ciclo (fechamento, vencimento, regra das parcelas) e o fechamento calculado da fatura;
- o que o Open Finance enviou: a fatura do mês (se veio, é ela que o painel usa), as últimas faturas recebidas e o saldo do cartão;
- a soma calculada separada por origem: lançamentos com fatura indicada pelo banco (`monthBy = "bill"`), colocados pela data de fechamento (`"rule"`) e parcelas previstas pelo sistema;
- avisos: estornos, lançamentos a até 3 dias do fechamento, créditos tratados como pagamento de fatura (`skippedPayments`) e inversão de sinal.

Cada compra também mostra de onde veio o mês. Serve para achar a causa quando a soma diverge do app do banco.
