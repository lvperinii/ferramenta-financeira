"use client";

import { useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { SubmitButton } from "../components/ConfirmSubmit";
import ui from "../ui.module.css";
import f from "./faturas.module.css";

const NEW = "__nova__";

export type OptionGroup = {
  label: string;
  lines: { id: string; name: string }[];
};
export type GroupOption = { key: string; label: string; sections: string[] };

type Hidden = { cardId: string; month: string; filtro: string; txKey: string };

function HiddenFields({ h }: { h: Hidden }) {
  return (
    <>
      <input type="hidden" name="cardId" value={h.cardId} />
      <input type="hidden" name="month" value={h.month} />
      <input type="hidden" name="filtro" value={h.filtro} />
      <input type="hidden" name="txKey" value={h.txKey} />
    </>
  );
}

/** Seletor que envia ao mudar; "Criar nova linha…" abre o formulário em vez de enviar. */
function PickSelect({
  defaultValue,
  label,
  options,
  onCreate,
}: {
  defaultValue: string;
  label: string;
  options: OptionGroup[];
  onCreate: () => void;
}) {
  const { pending } = useFormStatus();
  return (
    <select
      name="lineId"
      defaultValue={defaultValue}
      aria-label={label}
      className={f.select}
      disabled={pending}
      onChange={(e) => {
        if (e.currentTarget.value === NEW) {
          e.currentTarget.value = defaultValue;
          onCreate();
          return;
        }
        e.currentTarget.form?.requestSubmit();
      }}
    >
      <option value="">Fora do planejamento</option>
      {options.map((og) => (
        <optgroup key={og.label} label={og.label}>
          {og.lines.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </optgroup>
      ))}
      <option value={NEW}>+ Criar nova linha…</option>
    </select>
  );
}

export function LinePicker({
  hidden,
  description,
  current,
  suggested,
  options,
  groups,
  choose,
  create,
}: {
  hidden: Hidden;
  description: string;
  current: string;
  suggested: boolean;
  options: OptionGroup[];
  groups: GroupOption[];
  choose: (formData: FormData) => Promise<void>;
  create: (formData: FormData) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const sections = groups.find((g) => g.key === group)?.sections ?? [];

  return (
    <>
      <form action={choose} className={f.pickForm}>
        <HiddenFields h={hidden} />
        <PickSelect
          defaultValue={current}
          label={`Linha do planejamento para ${description}`}
          options={options}
          onCreate={() => {
            setOpen(true);
            requestAnimationFrame(() => nameRef.current?.focus());
          }}
        />
        {suggested && current && (
          <button
            type="submit"
            name="lineId"
            value={current}
            className={ui.linkButton}
          >
            Confirmar
          </button>
        )}
        <noscript>
          <button type="submit" className={ui.linkButton}>
            Salvar
          </button>
        </noscript>
      </form>
      {open && (
        <form
          action={create}
          className={f.create}
          aria-label={`Nova linha para ${description}`}
        >
          <HiddenFields h={hidden} />
          <label>
            Nome da linha
            <input
              ref={nameRef}
              name="name"
              required
              maxLength={80}
              placeholder="Ex.: Assinaturas"
            />
          </label>
          <label>
            Grupo
            <select
              name="group"
              required
              value={group}
              onChange={(e) => setGroup(e.currentTarget.value)}
            >
              <option value="" disabled>
                Escolha o grupo
              </option>
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Seção
            <input
              name="section"
              required
              maxLength={80}
              list={`${id}-secoes`}
              placeholder={sections[0] ? `Ex.: ${sections[0]}` : "Ex.: Casa"}
            />
            <datalist id={`${id}-secoes`}>
              {sections.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label>
            Previsto por mês (opcional)
            <input name="amount" inputMode="decimal" placeholder="0,00" />
          </label>
          <div className={f.createActions}>
            <SubmitButton label="Criar e usar" pendingLabel="Criando…" />
            <button
              type="button"
              className={ui.linkButton}
              onClick={() => setOpen(false)}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}
    </>
  );
}
