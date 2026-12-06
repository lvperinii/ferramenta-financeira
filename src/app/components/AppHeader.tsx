import Link from "next/link";
import { signOut } from "@/auth";
import ui from "../ui.module.css";
import { UpdateStatus } from "./UpdateStatus";

const LINKS = [
  { href: "/", label: "Painel" },
  { href: "/planejamento", label: "Planejamento" },
  { href: "/faturas", label: "Faturas" },
  { href: "/configuracoes", label: "Cartões" },
  { href: "/conexoes", label: "Conexões" },
] as const;

export type AppRoute = (typeof LINKS)[number]["href"];

export function AppHeader({ current, email }: { current: AppRoute; email: string }) {
  async function sair() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  return (
    <header className={ui.header}>
      <div className={ui.brandRow}>
        <Link href="/" className={ui.brand}>
          Controle Financeiro
        </Link>
        <nav className={ui.nav} aria-label="Navegação principal">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={l.href === current ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
      <div className={ui.account}>
        <UpdateStatus email={email} />
        <span translate="no">{email}</span>
        <form action={sair}>
          <button type="submit" className={ui.linkButton}>
            Sair
          </button>
        </form>
      </div>
    </header>
  );
}
