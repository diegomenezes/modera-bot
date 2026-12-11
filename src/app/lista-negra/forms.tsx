"use client";

import { useActionState } from "react";
import { submitWithoutReset } from "@/lib/form";
import { addToBlacklist, saveBlacklistAuto, sweepBlacklistNow } from "./actions";

export function AutoForm({ enabled }: { enabled: boolean }) {
  const [state, action, pending] = useActionState(saveBlacklistAuto, undefined);
  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="blacklistAuto" defaultChecked={enabled} className="mt-1" />
        <span>
          Preencher sozinho quando um admin remover alguém de um grupo moderado
          <span className="block text-[var(--ink-soft)]">
            Quem sai por conta própria não entra. Cada entrada gera um aviso no grupo de aviso.
          </span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-secondary text-sm" disabled={pending}>
          {pending ? "Salvando..." : "Salvar"}
        </button>
        {state?.ok && <p className="text-sm text-[var(--accent)]">{state.ok}</p>}
      </div>
    </form>
  );
}

export function AddForm() {
  const [state, action, pending] = useActionState(addToBlacklist, undefined);
  return (
    <form action={action} className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <input name="phone" className="field max-w-56" placeholder="ex.: 11 94923-2086" required />
        <input name="name" className="field max-w-56" placeholder="Nome ou motivo (opcional)" />
        <button type="submit" className="btn btn-primary text-sm" disabled={pending}>
          {pending ? "Adicionando..." : "Adicionar"}
        </button>
      </div>
      {state?.error && <p className="text-sm text-[var(--warn)]">{state.error}</p>}
      {state?.ok && <p className="text-sm text-[var(--accent)]">{state.ok}</p>}
    </form>
  );
}

export function SweepButton() {
  const [state, action, pending] = useActionState(async () => sweepBlacklistNow(), undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <button type="submit" className="btn btn-secondary text-sm" disabled={pending}>
        Procurar a lista em todos os grupos agora
      </button>
      {state?.error && <p className="text-sm text-[var(--warn)]">{state.error}</p>}
      {state?.ok && <p className="text-sm text-[var(--accent)]">{state.ok}</p>}
    </form>
  );
}
