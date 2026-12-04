"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** Select que envia o formulário assim que a opção muda (sem botão extra). */
export function AutoSubmitSelect({
  name,
  defaultValue,
  label,
  className,
  children,
}: {
  name: string;
  defaultValue: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <select
      name={name}
      defaultValue={defaultValue}
      aria-label={label}
      className={className}
      disabled={pending}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
    >
      {children}
    </select>
  );
}
