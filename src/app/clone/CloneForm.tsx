"use client";

import { useActionState, useState } from "react";
import { submitWithoutReset } from "@/lib/form";
import { saveClone } from "./actions";

type GroupRow = { remoteJid: string; name: string; botIsAdmin: boolean };

export function CloneForm({
  ruleId,
  groups,
  initial,
}: {
  ruleId: string | null;
  groups: GroupRow[];
  initial: { sourceJid: string; senderPhone: string; targetJids: string[]; active: boolean };
}) {
  const [state, action, pending] = useActionState(saveClone.bind(null, ruleId), undefined);
  const [source, setSource] = useState(initial.sourceJid);
  const [targets, setTargets] = useState(new Set(initial.targetJids));
  const [filter, setFilter] = useState("");
  const term = filter.trim().toLowerCase();
  const options = groups.filter((g) => g.remoteJid !== source);

  function toggle(jid: string, on: boolean) {
    setTargets((current) => {
      const next = new Set(current);
      if (on) next.add(jid);
      else next.delete(jid);
      return next;
    });
  }

  function toggleAll(on: boolean) {
    setTargets(on ? new Set(options.map((g) => g.remoteJid)) : new Set());
  }

  const selected = options.filter((g) => targets.has(g.remoteJid)).length;

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="text-sm text-[var(--ink-soft)]">Grupo de origem</label>
          <select
            name="source"
            className="field"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">Escolha um grupo</option>
            {groups.map((g) => (
              <option key={g.remoteJid} value={g.remoteJid}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-sm text-[var(--ink-soft)]">Número que manda as mensagens</label>
          <input
            name="phone"
            className="field"
            placeholder="ex.: 19 99025-3244"
            defaultValue={initial.senderPhone ? `+${initial.senderPhone}` : ""}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <p className="text-sm text-[var(--ink-soft)]">
            Grupos de destino · {selected} marcado(s)
          </p>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button type="button" className="underline" onClick={() => toggleAll(true)}>
              Marcar todos
            </button>
            <button type="button" className="underline" onClick={() => toggleAll(false)}>
              Desmarcar todos
            </button>
            {options.length > 8 && (
              <input
                className="field max-w-48"
                placeholder="Filtrar pelo nome"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
          </div>
        </div>
        <ul className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] px-3">
          {options.length === 0 && (
            <li className="py-3 text-sm text-[var(--ink-soft)]">Nenhum outro grupo.</li>
          )}
          {options.map((g) => {
            const hidden = term && !g.name.toLowerCase().includes(term);
            return (
              <li key={g.remoteJid} className={hidden ? "hidden" : "py-2"}>
                <label className="flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    name="targets"
                    value={g.remoteJid}
                    checked={targets.has(g.remoteJid)}
                    onChange={(e) => toggle(g.remoteJid, e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span className="min-w-0 flex-1 text-sm font-medium">{g.name}</span>
                  {!g.botIsAdmin && (
                    <span
                      className="badge badge-warn shrink-0"
                      title="Se o grupo só deixa admins mandarem mensagem, o bot não consegue postar"
                    >
                      bot não é admin
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked={initial.active} />
        Clone ligado
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary text-sm" disabled={pending}>
          {pending ? "Salvando..." : ruleId ? "Salvar" : "Criar clone"}
        </button>
        {state?.error && <p className="text-sm text-[var(--warn)]">{state.error}</p>}
        {state?.ok && <p className="text-sm text-[var(--accent)]">{state.ok}</p>}
      </div>
    </form>
  );
}
