"use client";

import { useFormStatus } from "react-dom";
import ui from "../ui.module.css";

/**
 * Botão de envio que pede confirmação antes de uma ação destrutiva
 * (remover cartão, conta fixa, limite…). Fica desabilitado enquanto envia.
 */
export function ConfirmSubmit({ label, question }: { label: string; question: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={ui.linkButton}
      disabled={pending}
      onClick={(e) => {
        if (!window.confirm(question)) e.preventDefault();
      }}
    >
      {pending ? "Removendo…" : label}
    </button>
  );
}

/** Botão principal de formulário: mostra o andamento enquanto salva. */
export function SubmitButton({ label, pendingLabel = "Salvando…" }: { label: string; pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={ui.button} disabled={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}
