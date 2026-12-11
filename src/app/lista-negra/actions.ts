"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import type { FormState } from "@/app/actions";
import { addEntry, describe, invalidateBlacklist, sweepAll, sweepEntry } from "@/lib/blacklist";
import { requireWorkspace } from "@/lib/dal";
import { prisma } from "@/lib/db";
import { phoneKey } from "@/lib/evolution";
import { ensureSettings, normalizePhone } from "@/lib/moderation";

async function connectedContext(workspaceId: string) {
  const instance = await prisma.whatsappInstance.findUnique({ where: { workspaceId } });
  if (instance?.status !== "open") return null;
  return { workspaceId, instance: instance.name, botPhone: instance.phone };
}

export async function addToBlacklist(_prev: FormState, form: FormData): Promise<FormState> {
  const { workspace } = await requireWorkspace();
  const phone = normalizePhone(String(form.get("phone") ?? ""));
  if (!phone) return { error: "Número inválido. Use DDD + número, ex.: 11 94923-2086." };
  const name = String(form.get("name") ?? "").trim().slice(0, 80);

  const instance = await prisma.whatsappInstance.findUnique({ where: { workspaceId: workspace.id } });
  if (instance?.phone && phoneKey(instance.phone) === phoneKey(phone)) {
    return { error: "Esse é o número do próprio bot." };
  }
  const entry = await addEntry(workspace.id, { phone, lid: null, name, origin: "manual" });
  if (!entry) return { error: "Esse número já está na lista negra." };

  const ctx = await connectedContext(workspace.id);
  // procura a pessoa nos grupos depois de responder (pode levar alguns segundos por grupo)
  if (ctx) after(() => sweepEntry(ctx, entry.id).catch((err) => console.error("[lista-negra]", err)));
  revalidatePath("/lista-negra");
  return {
    ok: ctx
      ? `${describe(entry)} entrou na lista. Vou procurar nos grupos moderados e remover; os avisos chegam no grupo de aviso.`
      : `${describe(entry)} entrou na lista. Conecte o WhatsApp para o bot procurar nos grupos.`,
  };
}

export async function removeFromBlacklist(id: string) {
  const { workspace } = await requireWorkspace();
  await prisma.blacklistEntry.deleteMany({ where: { id, workspaceId: workspace.id } });
  invalidateBlacklist(workspace.id);
  revalidatePath("/lista-negra");
}

export async function saveBlacklistAuto(_prev: FormState, form: FormData): Promise<FormState> {
  const { workspace } = await requireWorkspace();
  await ensureSettings(workspace.id);
  await prisma.moderationSettings.update({
    where: { workspaceId: workspace.id },
    data: { blacklistAuto: form.get("blacklistAuto") === "on" },
  });
  revalidatePath("/lista-negra");
  return { ok: "Salvo." };
}

export async function sweepBlacklistNow(): Promise<FormState> {
  const { workspace } = await requireWorkspace();
  const ctx = await connectedContext(workspace.id);
  if (!ctx) return { error: "Conecte o WhatsApp primeiro." };
  const count = await prisma.blacklistEntry.count({ where: { workspaceId: workspace.id } });
  if (count === 0) return { error: "A lista está vazia." };
  after(() => sweepAll(ctx).catch((err) => console.error("[lista-negra]", err)));
  return { ok: "Procurando nos grupos moderados. Quem for removido aparece no grupo de aviso e aqui." };
}
