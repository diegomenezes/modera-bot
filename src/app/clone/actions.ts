"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { requireWorkspace } from "@/lib/dal";
import { prisma } from "@/lib/db";
import { normalizePhone } from "@/lib/moderation";

export async function saveClone(
  ruleId: string | null,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const { workspace } = await requireWorkspace();
  const own = await prisma.group.findMany({
    where: { workspaceId: workspace.id },
    select: { remoteJid: true },
  });
  const valid = new Set(own.map((g) => g.remoteJid));

  // só aceita grupos desta conta, nunca um ID vindo de fora
  const sourceJid = String(form.get("source") ?? "");
  if (!valid.has(sourceJid)) return { error: "Escolha o grupo de origem." };
  const senderPhone = normalizePhone(String(form.get("phone") ?? ""));
  if (!senderPhone) return { error: "Número inválido. Use DDD + número, ex.: 19 99025-3244." };
  const targetJids = [
    ...new Set(form.getAll("targets").map(String).filter((jid) => valid.has(jid) && jid !== sourceJid)),
  ];
  if (targetJids.length === 0) return { error: "Marque pelo menos um grupo de destino." };
  const active = form.get("active") === "on";

  // Grupo que recebe cópias não pode ser origem de outro clone (e vice-versa):
  // a cópia voltaria para a origem e as mensagens ficariam se repetindo.
  const others = await prisma.cloneRule.findMany({
    where: { workspaceId: workspace.id, ...(ruleId ? { id: { not: ruleId } } : {}) },
    select: { sourceJid: true, targetJids: true },
  });
  const names = new Map(
    (
      await prisma.group.findMany({
        where: { workspaceId: workspace.id },
        select: { remoteJid: true, name: true },
      })
    ).map((g) => [g.remoteJid, g.name]),
  );
  if (others.some((rule) => rule.targetJids.includes(sourceJid))) {
    return {
      error: `${names.get(sourceJid) ?? "Esse grupo"} já recebe cópias de outro clone e não pode ser origem.`,
    };
  }
  const twice = targetJids.find((jid) =>
    others.some((rule) => rule.sourceJid === sourceJid && rule.targetJids.includes(jid)),
  );
  if (twice) {
    return {
      error: `${names.get(twice) ?? "Um dos destinos"} já recebe cópias desta origem em outro clone; ia chegar em dobro.`,
    };
  }
  const loop = targetJids.find((jid) => others.some((rule) => rule.sourceJid === jid));
  if (loop) {
    return {
      error: `${names.get(loop) ?? "Um dos destinos"} é origem de outro clone e não pode receber cópias.`,
    };
  }

  if (ruleId) {
    const rule = await prisma.cloneRule.findFirst({
      where: { id: ruleId, workspaceId: workspace.id },
    });
    if (!rule) return { error: "Clone não encontrado." };
    await prisma.cloneRule.update({
      where: { id: rule.id },
      data: {
        sourceJid,
        senderPhone,
        // número trocado: o @lid antigo era de outra pessoa
        ...(rule.senderPhone !== senderPhone ? { senderLid: null } : {}),
        targetJids,
        active,
      },
    });
  } else {
    await prisma.cloneRule.create({
      data: { workspaceId: workspace.id, sourceJid, senderPhone, targetJids, active },
    });
  }
  revalidatePath("/clone");
  return { ok: ruleId ? "Clone salvo." : "Clone criado." };
}

export async function removeClone(ruleId: string) {
  const { workspace } = await requireWorkspace();
  await prisma.cloneRule.deleteMany({ where: { id: ruleId, workspaceId: workspace.id } });
  revalidatePath("/clone");
}
