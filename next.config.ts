import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// Content-Security-Policy sem nonce (guia "Without Nonces" do Next 16),
// compatível com páginas estáticas. Libera só o necessário:
// - frame-src: o widget Pluggy Connect roda num iframe de connect.pluggy.ai
// - 'unsafe-inline' em script/style: exigido pelo Next sem nonce e pelo
//   widget (injeta <style>). 'unsafe-eval' só em desenvolvimento.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https://connect.pluggy.ai",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

// Headers de segurança aplicados a todas as respostas.
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    // Faturas em PDF/Excel enviadas pela tela de importação (até 4 MB + folga do formulário).
    serverActions: { bodySizeLimit: "5mb" },
  },
  async redirects() {
    // O painel virou a página inicial; links antigos continuam funcionando (a query string é mantida).
    return [{ source: "/orcamento", destination: "/", permanent: false }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
