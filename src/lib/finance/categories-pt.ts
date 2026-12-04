/**
 * Tradução das categorias que a Pluggy envia em inglês. A lista segue os nomes
 * vistos nos dados; nome que não estiver aqui aparece em Cartões → Categorias
 * como "sem tradução", e você traduz com uma regra "A categoria do banco é".
 * A comparação ignora maiúsculas/minúsculas.
 */
const PT: Record<string, string> = {
  // Renda
  income: "Renda",
  salary: "Salário",
  retirement: "Aposentadoria",
  "entrepreneurial activities": "Atividade empresarial",
  "government aid": "Auxílio do governo",
  "non-recurring income": "Renda eventual",
  // Empréstimos e financiamentos
  "loans and financing": "Empréstimos e financiamentos",
  "late payment and overdraft costs": "Juros de atraso e cheque especial",
  "interests charged": "Juros cobrados",
  financing: "Financiamento",
  "real estate financing": "Financiamento imobiliário",
  "vehicle financing": "Financiamento de veículo",
  "student loan": "Crédito estudantil",
  loans: "Empréstimos",
  // Investimentos
  investments: "Investimentos",
  "automatic investment": "Investimento automático",
  "fixed income": "Renda fixa",
  "mutual funds": "Fundos de investimento",
  "variable income": "Renda variável",
  margin: "Margem",
  "proceeds interests and dividends": "Rendimentos, juros e dividendos",
  pension: "Previdência",
  // Transferências
  transfers: "Transferências",
  "same person transfer": "Transferência entre contas próprias",
  "same person transfer - cash": "Transferência própria em dinheiro",
  "same person transfer - pix": "Transferência própria via Pix",
  "same person transfer - ted": "Transferência própria via TED",
  "third party transfers": "Transferência para terceiros",
  "transfer - bank slip": "Boleto",
  "transfer - cash": "Transferência em dinheiro",
  "transfer - check": "Cheque",
  "transfer - doc": "DOC",
  "transfer - foreign exchange": "Câmbio",
  "transfer - internal": "Transferência interna",
  "transfer - pix": "Pix",
  "transfer - ted": "TED",
  "third party transfer - pix": "Pix para terceiros",
  "third party transfer - ted": "TED para terceiros",
  "credit card payment": "Pagamento de fatura",
  "legal obligations": "Obrigações legais",
  "blocked balances": "Saldo bloqueado",
  alimony: "Pensão alimentícia",
  // Serviços
  services: "Serviços",
  telecommunications: "Telecomunicações",
  internet: "Internet",
  mobile: "Celular",
  tv: "TV",
  // Educação
  education: "Educação",
  "online courses": "Cursos online",
  university: "Faculdade",
  school: "Escola",
  kindergarten: "Educação infantil",
  // Bem-estar
  "wellness and fitness": "Bem-estar e academia",
  "gyms and fitness centers": "Academia",
  "sports practice": "Esportes",
  wellness: "Bem-estar",
  // Lazer
  leisure: "Lazer",
  tickets: "Ingressos",
  "stadiums and arenas": "Estádios e arenas",
  "landmarks and museums": "Passeios e museus",
  "cinema, theater and concerts": "Cinema, teatro e shows",
  // Compras
  shopping: "Compras",
  "online shopping": "Compras online",
  electronics: "Eletrônicos",
  "pet supplies and vet": "Pet e veterinário",
  clothing: "Roupas",
  "kids and toys": "Infantil e brinquedos",
  bookstore: "Livraria",
  "arts and crafts store": "Artesanato",
  "office supplies": "Papelaria",
  // Serviços digitais
  "digital services": "Serviços digitais",
  gaming: "Jogos",
  "video streaming": "Streaming de vídeo",
  "music streaming": "Streaming de música",
  // Alimentação
  groceries: "Supermercado",
  "food and drinks": "Alimentação",
  "eating out": "Restaurantes",
  "food delivery": "Delivery de comida",
  // Viagem
  travel: "Viagem",
  "airport and airlines": "Passagens aéreas",
  accomodation: "Hospedagem",
  accommodation: "Hospedagem",
  "mileage programs": "Programas de milhas",
  "bus tickets": "Passagens de ônibus",
  // Doações e apostas
  donations: "Doações",
  gambling: "Apostas",
  lottery: "Loteria",
  "online bet": "Apostas online",
  // Impostos e tarifas
  taxes: "Impostos",
  "income taxes": "Imposto de renda",
  "taxes on investments": "Impostos sobre investimentos",
  "tax on financial operations": "IOF",
  "bank fees": "Tarifas bancárias",
  "account fees": "Tarifa de conta",
  "wire transfer fees and atm fees": "Tarifas de transferência e saque",
  "credit card fees": "Tarifas do cartão",
  // Casa
  housing: "Moradia",
  rent: "Aluguel",
  utilities: "Contas da casa",
  water: "Água",
  electricity: "Luz",
  gas: "Gás",
  "urban land and building tax": "IPTU",
  houseware: "Utilidades domésticas",
  // Saúde
  healthcare: "Saúde",
  dentist: "Dentista",
  pharmacy: "Farmácia",
  optometry: "Ótica",
  "hospital clinics and labs": "Hospitais, clínicas e exames",
  // Transporte
  transportation: "Transporte",
  "taxi and ride-hailing": "Táxi e aplicativos",
  "public transportation": "Transporte público",
  "car rental": "Aluguel de carro",
  bicycle: "Bicicleta",
  automotive: "Automotivo",
  "gas stations": "Combustível",
  parking: "Estacionamento",
  "tolls and in vehicle payment": "Pedágio",
  "vehicle ownership taxes and fees": "IPVA e licenciamento",
  "vehicle maintenance": "Manutenção do veículo",
  "traffic tickets": "Multas de trânsito",
  // Seguros
  insurance: "Seguros",
  "life insurance": "Seguro de vida",
  "home insurance": "Seguro residencial",
  "health insurance": "Plano de saúde",
  "vehicle insurance": "Seguro do veículo",
  // Outros
  other: "Outros",
  others: "Outros",
};

/** Nome da categoria em português; nomes desconhecidos voltam como vieram. */
export function translateCategory(name: string): string {
  return PT[name.trim().toLowerCase()] ?? name;
}

/** A categoria tem tradução conhecida (ou já não é um nome da lista em inglês)? */
export function hasTranslation(name: string): boolean {
  return name.trim().toLowerCase() in PT;
}
