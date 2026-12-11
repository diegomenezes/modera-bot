import Link from "next/link";
import { ConfirmButton } from "@/components/ConfirmButton";
import { describe } from "@/lib/blacklist";
import { requireWorkspace } from "@/lib/dal";
import { prisma } from "@/lib/db";
import { ensureSettings } from "@/lib/moderation";
import { removeFromBlacklist } from "./actions";
import { AddForm, AutoForm, SweepButton } from "./forms";

const KICK_LABEL: Record<string, string> = {
  removed: "removido",
  failed: "não consegui remover",
  not_admin: "bot não é admin",
};

function formatWhen(date: Date) {
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function ListaNegraPage() {
  const { workspace } = await requireWorkspace();
  const where = { workspaceId: workspace.id };
  const [settings, entries, kicks] = await Promise.all([
    ensureSettings(workspace.id),
    prisma.blacklistEntry.findMany({ where, orderBy: { createdAt: "desc" } }),
    prisma.blacklistKick.findMany({ where, orderBy: { createdAt: "desc" }, take: 30 }),
  ]);

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-3xl font-semibold tracking-tight">Lista negra</h1>
        <p className="mt-2 max-w-xl text-[var(--ink-soft)]">
          Quem está aqui é removido sozinho quando entra ou manda mensagem em qualquer grupo
          moderado. Ao entrar na lista, o bot também procura a pessoa nos outros grupos. Admins
          do grupo nunca são removidos, e onde o bot não é admin ele só avisa.
        </p>
      </section>

      {!settings.enabled && (
        <section className="card p-5 text-sm">
          A moderação está desligada, então a lista negra também não age. Ligue em{" "}
          <Link href="/regras" className="underline">
            Regras
          </Link>
          .
        </section>
      )}

      <section className="card space-y-4 p-5">
        <AutoForm enabled={settings.blacklistAuto} />
      </section>

      <section className="card space-y-4 p-5">
        <div>
          <h2 className="font-semibold">Números na lista · {entries.length}</h2>
          <p className="mt-1 text-sm text-[var(--ink-soft)]">
            Adicione quem foi banido antes do bot existir ou de um grupo que não é moderado.
          </p>
        </div>
        <AddForm />
        <ul className="divide-y divide-[var(--line)] text-sm">
          {entries.length === 0 && (
            <li className="py-2 text-[var(--ink-soft)]">Ninguém na lista.</li>
          )}
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 break-all">
                {describe(entry)}
                <span className="block text-[var(--ink-soft)]">
                  {entry.origin === "removed"
                    ? `removido por um admin de ${entry.groupName ?? "um grupo"}`
                    : "adicionado à mão"}{" "}
                  · {formatWhen(entry.createdAt)}
                </span>
              </span>
              <ConfirmButton
                action={removeFromBlacklist.bind(null, entry.id)}
                message={`Tirar ${describe(entry)} da lista negra? Ele poderá entrar nos grupos de novo.`}
                label="Tirar"
              />
            </li>
          ))}
        </ul>
        {entries.length > 0 && <SweepButton />}
      </section>

      <section className="card space-y-3 p-5">
        <div>
          <h2 className="font-semibold">Últimas remoções</h2>
          <p className="mt-1 text-sm text-[var(--ink-soft)]">O histórico some depois de 90 dias.</p>
        </div>
        <ul className="divide-y divide-[var(--line)] text-sm">
          {kicks.length === 0 && (
            <li className="py-2 text-[var(--ink-soft)]">Ninguém removido ainda.</li>
          )}
          {kicks.map((kick) => (
            <li key={kick.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                {kick.who} · {kick.groupName}
                {kick.status !== "removed" && kick.detail && (
                  <span className="block text-[var(--ink-soft)]">{kick.detail.slice(0, 160)}</span>
                )}
              </span>
              <span className={`badge shrink-0 ${kick.status === "removed" ? "" : "badge-warn"}`}>
                {KICK_LABEL[kick.status] ?? kick.status} · {formatWhen(kick.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
