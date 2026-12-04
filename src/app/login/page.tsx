import { signIn } from "@/auth";
import ui from "../ui.module.css";
import s from "./login.module.css";

export default function LoginPage() {
  async function entrarComGoogle() {
    "use server";
    await signIn("google", { redirectTo: "/" });
  }

  return (
    <main id="conteudo" className={s.wrap}>
      <div className={s.box}>
        <h1>Controle Financeiro</h1>
        <p className={ui.lede}>Faturas, parcelas e orçamento dos seus cartões, num só lugar. O acesso é só para contas Google autorizadas.</p>
        <form action={entrarComGoogle}>
          <button type="submit" className={ui.button}>
            Entrar com Google
          </button>
        </form>
      </div>
    </main>
  );
}
