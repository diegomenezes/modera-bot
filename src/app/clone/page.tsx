import Link from "next/link";
import { ConfirmButton } from "@/components/ConfirmButton";
import { KIND_LABEL } from "@/lib/clone";
import { requireWorkspace } from "@/lib/dal";
import { prisma } from "@/lib/db";
import { removeClone } from "./actions";
import { CloneForm } from "./CloneForm";

const STATUS_LABEL: Record<string, string> = {
  pending: "na fila",
  sending: "enviando",
  sent: "enviado",
  failed: "falhou",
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

export default async function ClonePage() {
  const { workspace } = await requireWorkspace();
  const where = { workspaceId: workspace.id };
  const [groups, rules, jobs] = await Promise.all([
    prisma.group.findMany({
      where,
      orderBy: { name: "asc" },
      select: { remoteJid: true, name: true, botIsAdmin: true },
    }),
    prisma.cloneRule.findMany({ where, orderBy: { createdAt: "asc" } }),
    prisma.cloneJob.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { deliveries: { orderBy: { createdAt: "asc" } } },
    }),
  ]);
  const groupName = new Map(groups.map((g) => [g.remoteJid, g.name]));

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-3xl font-semibold tracking-tight">Clone</h1>
        <p className="mt-2 max-w-xl text-[var(--ink-soft)]">
          Tudo o que o número escolhido mandar no grupo de origem é copiado nos grupos de
          destino, como se o bot tivesse escrito (sem &quot;Encaminhada&quot;). Vale para
          texto, foto, vídeo, documento, áudio e figurinha. O bot manda um grupo por vez,
          com uma pausa de alguns segundos entre eles.
        </p>
      </section>

      {groups.length === 0 ? (
        <section className="card p-5 text-sm">
          Nenhum grupo ainda.{" "}
          <Link href="/grupos" className="underline">
            Busque seus grupos
          </Link>{" "}
          primeiro.
        </section>
      ) : (
        <>
          {rules.map((rule) => (
            <section key={rule.id} className="card space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-semibold">
                    {groupName.get(rule.sourceJid) ?? "Grupo que saiu da lista"}
                  </h2>
                  <p
                    className={`mt-1 text-sm ${rule.active ? "text-[var(--accent)]" : "text-[var(--warn)]"}`}
                  >
                    {rule.active
                      ? `Ligado: copia o que +${rule.senderPhone} mandar para ${rule.targetJids.length} grupo(s).`
                      : "Desligado: nada é copiado."}
                  </p>
                </div>
                <ConfirmButton
                  action={removeClone.bind(null, rule.id)}
                  message="Apagar este clone? As mensagens já copiadas continuam nos grupos."
                  label="Apagar"
                />
              </div>
              <CloneForm
                ruleId={rule.id}
                groups={groups}
                initial={{
                  sourceJid: rule.sourceJid,
                  senderPhone: rule.senderPhone,
                  targetJids: rule.targetJids,
                  active: rule.active,
                }}
              />
            </section>
          ))}

          <section className="card space-y-4 p-5">
            <div>
              <h2 className="font-semibold">{rules.length ? "Novo clone" : "Criar clone"}</h2>
              <p className="mt-1 text-sm text-[var(--ink-soft)]">
                Se o grupo de origem é moderado, o número precisa ser admin dele ou estar em{" "}
                <Link href="/regras" className="underline">
                  Números liberados
                </Link>
                , senão a moderação apaga os links que ele manda. O número do próprio bot
                também serve: é só mandar pelo celular conectado.
              </p>
            </div>
            <CloneForm
              key={rules.length}
              ruleId={null}
              groups={groups}
              initial={{ sourceJid: "", senderPhone: "", targetJids: [], active: true }}
            />
          </section>

          <section className="card space-y-3 p-5">
            <div>
              <h2 className="font-semibold">Últimas cópias</h2>
              <p className="mt-1 text-sm text-[var(--ink-soft)]">
                O que falhar é tentado de novo sozinho por até 3 horas. Se um clone copiar mais de 30
                mensagens em 10 minutos, ele desliga sozinho e avisa no grupo de aviso. O histórico some depois
                de 7 dias.
              </p>
            </div>
            {jobs.length === 0 && (
              <p className="text-sm text-[var(--ink-soft)]">Nada copiado ainda.</p>
            )}
            <ul className="divide-y divide-[var(--line)]">
              {jobs.map((job) => {
                const sent = job.deliveries.filter((d) => d.status === "sent").length;
                const problems = job.deliveries.filter((d) => d.status !== "sent");
                return (
                  <li key={job.id} className="space-y-1 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {KIND_LABEL[job.kind] ?? job.kind} · {formatWhen(job.messageAt)}
                      </span>
                      <span
                        className={`badge ${problems.some((d) => d.status === "failed") ? "badge-warn" : ""}`}
                      >
                        {sent} de {job.deliveries.length} enviados
                      </span>
                    </div>
                    {job.text && (
                      <p className="line-clamp-2 whitespace-pre-line text-[var(--ink-soft)]">
                        {job.text}
                      </p>
                    )}
                    {problems.length > 0 && (
                      <ul className="space-y-0.5">
                        {problems.map((d) => (
                          <li key={d.id} className="text-[var(--ink-soft)]">
                            {d.targetName}: {STATUS_LABEL[d.status] ?? d.status}
                            {d.detail ? ` · ${d.detail.slice(0, 160)}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
