import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import {
  canonicalJid,
  downloadMedia,
  fetchGroupAdminIds,
  phoneDigits,
  phoneForSender,
  phoneKey,
  sendAudioMessage,
  sendMediaMessage,
  sendStickerMessage,
  sendTextMessage,
  wasSentByApp,
  type MediaFile,
} from "./evolution";
import { notifyAlertGroup, unwrapMessage } from "./moderation";

// Clone: o que um número manda no grupo de origem é mandado de novo (copiado, sem
// "Encaminhada") nos grupos de destino. Um grupo por vez, com pausa entre eles.

const PAUSE_MIN_MS = 3000;
const PAUSE_MAX_MS = 6000;
const RETRY_DELAYS_MIN = [2, 5, 15, 30];
const RETRY_WINDOW_MS = 3 * 60 * 60 * 1000;
const STUCK_PENDING_MS = 10 * 60 * 1000;
const HISTORY_DAYS = 7;
// Disjuntor: mais que isso de mensagens copiadas por um clone em 10 minutos é sinal de
// problema (loop, alguém despejando mensagens). O clone desliga e avisa no grupo de aviso.
const BURST_WINDOW_MS = 10 * 60 * 1000;
const BURST_LIMIT = 30;

export type CloneKind = "text" | "image" | "video" | "document" | "audio" | "sticker";

export const KIND_LABEL: Record<string, string> = {
  text: "Texto",
  image: "Foto",
  video: "Vídeo",
  document: "Documento",
  audio: "Áudio",
  sticker: "Figurinha",
};

export type ClonableMessage = {
  waMessageId: string;
  remoteJid: string;
  fromMe: boolean;
  participant: string | null;
  participantAlt: string | null;
  kind: CloneKind;
  text: string;
  // key + mensagem já sem os embrulhos (temporária, ver uma vez), para baixar a mídia
  raw: { key: Record<string, unknown>; message: Record<string, unknown> };
  timestamp: Date;
};

type Context = { workspaceId: string; instance: string; botPhone: string | null };

// --- webhook ---

function field(message: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = message[key];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function readKind(message: Record<string, unknown>): { kind: CloneKind; text: string } | null {
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  if (typeof message.conversation === "string" && message.conversation.trim()) {
    return { kind: "text", text: message.conversation };
  }
  const extended = field(message, "extendedTextMessage");
  if (extended && str(extended.text).trim()) return { kind: "text", text: str(extended.text) };
  const image = field(message, "imageMessage");
  if (image) return { kind: "image", text: str(image.caption) };
  const video = field(message, "videoMessage");
  if (video) return { kind: "video", text: str(video.caption) };
  const document = field(message, "documentMessage");
  if (document) return { kind: "document", text: str(document.caption) };
  if (field(message, "audioMessage")) return { kind: "audio", text: "" };
  if (field(message, "stickerMessage")) return { kind: "sticker", text: "" };
  // reação, enquete, apagar, editar etc. não são copiados
  return null;
}

export function parseClonable(body: unknown): ClonableMessage[] {
  if (!body || typeof body !== "object") return [];
  const root = body as Record<string, unknown>;
  const event = String(root.event ?? "").toLowerCase();
  if (!event.includes("messages.upsert") && !event.includes("messages_upsert")) return [];

  const data = root.data ?? root;
  const records: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as Record<string, unknown>)?.messages)
      ? ((data as Record<string, unknown>).messages as unknown[])
      : [data];

  const parsed: ClonableMessage[] = [];
  for (const item of records) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const key = (raw.key ?? {}) as Record<string, unknown>;
    const waMessageId = typeof key.id === "string" ? key.id : null;
    const remoteJid = typeof key.remoteJid === "string" ? key.remoteJid : null;
    if (!waMessageId || !remoteJid?.endsWith("@g.us")) continue;

    const message = unwrapMessage(raw.message);
    const found = readKind(message);
    if (!found) continue;

    const seconds = Number(raw.messageTimestamp ?? Date.now() / 1000);
    const timestamp = new Date(seconds < 1e12 ? seconds * 1000 : seconds);
    const str = (value: unknown) => (typeof value === "string" && value ? value : null);

    parsed.push({
      waMessageId,
      remoteJid,
      fromMe: key.fromMe === true,
      participant: str(key.participant),
      participantAlt:
        str(key.participantAlt) ?? str(key.participantPn) ?? str(key.senderPn) ??
        str(raw.participantAlt) ?? str(raw.participantPn) ?? str(raw.senderPn),
      kind: found.kind,
      text: found.text.trim(),
      raw: { key, message },
      timestamp: Number.isNaN(timestamp.getTime()) ? new Date() : timestamp,
    });
  }
  return parsed;
}

// --- quem mandou ---

type RuleSender = { id: string; senderPhone: string; senderLid: string | null };

async function senderMatches(ctx: Context, rule: RuleSender, message: ClonableMessage) {
  const ruleKey = phoneKey(rule.senderPhone);
  // o próprio número do bot, digitando no celular
  if (message.fromMe) return !!ctx.botPhone && phoneKey(ctx.botPhone) === ruleKey;

  const candidates = [message.participant, message.participantAlt].filter(
    (value): value is string => !!value,
  );
  const lid = candidates.map(canonicalJid).find((value) => value.endsWith("@lid")) ?? null;
  if (lid && rule.senderLid === lid) return true;

  let phone = candidates.map(phoneDigits).find((value) => !!value) ?? null;
  if (!phone && lid) {
    // só veio o @lid: a lista de participantes do grupo diz qual é o telefone
    await fetchGroupAdminIds(ctx.instance, message.remoteJid);
    phone = phoneForSender(ctx.instance, message.remoteJid, candidates);
  }
  if (!phone || phoneKey(phone) !== ruleKey) return false;
  if (lid && rule.senderLid !== lid) {
    await prisma.cloneRule.update({ where: { id: rule.id }, data: { senderLid: lid } }).catch(() => {});
  }
  return true;
}

// --- fila em memória: um envio por vez por conta, na ordem em que as mensagens chegaram ---

const holder = globalThis as {
  __cloneChains?: Map<string, Promise<void>>;
  __cloneRunning?: Set<string>;
};
const chains = (holder.__cloneChains ??= new Map<string, Promise<void>>());
const queued = (holder.__cloneRunning ??= new Set<string>());

function enqueue(workspaceId: string, jobId: string) {
  if (queued.has(jobId)) return;
  queued.add(jobId);
  const previous = chains.get(workspaceId) ?? Promise.resolve();
  const next = previous
    .then(() => runJob(jobId))
    .catch((err) => console.error(`[clone] ${workspaceId} job ${jobId}:`, err))
    .finally(() => queued.delete(jobId));
  chains.set(workspaceId, next);
}

export async function handleClone(ctx: Context, message: ClonableMessage) {
  if (wasSentByApp(message.waMessageId)) return;
  const rules = await prisma.cloneRule.findMany({
    where: { workspaceId: ctx.workspaceId, sourceJid: message.remoteJid, active: true },
  });
  if (rules.length === 0) return;
  const workspace = await prisma.workspace.findUnique({
    where: { id: ctx.workspaceId },
    select: { active: true },
  });
  if (!workspace?.active) return;

  // Grupo que recebe cópias nunca serve de origem: a cópia voltaria e viraria loop.
  // A tela já impede salvar assim; isto segura regras antigas ou salvas ao mesmo tempo.
  const feedsThisGroup = await prisma.cloneRule.count({
    where: { workspaceId: ctx.workspaceId, active: true, targetJids: { has: message.remoteJid } },
  });
  if (feedsThisGroup > 0) {
    console.error(`[clone] ${ctx.workspaceId} ${message.remoteJid} é origem e destino; ignorado`);
    return;
  }

  for (const rule of rules) {
    if (!(await senderMatches(ctx, rule, message))) continue;
    if (await tripBreaker(ctx, rule.id, rule.sourceJid)) continue;
    const targets = rule.targetJids.filter((jid) => jid !== rule.sourceJid);
    if (targets.length === 0) continue;
    const groups = await prisma.group.findMany({
      where: { workspaceId: ctx.workspaceId, remoteJid: { in: targets } },
      select: { remoteJid: true, name: true },
    });
    const names = new Map(groups.map((g) => [g.remoteJid, g.name]));

    let jobId: string;
    try {
      const job = await prisma.cloneJob.create({
        data: {
          workspaceId: ctx.workspaceId,
          ruleId: rule.id,
          waMessageId: message.waMessageId,
          kind: message.kind,
          text: message.text,
          raw: message.raw as unknown as Prisma.InputJsonValue,
          messageAt: message.timestamp,
          deliveries: {
            create: targets
              .filter((jid) => names.has(jid))
              .map((jid) => ({ targetJid: jid, targetName: names.get(jid) ?? jid })),
          },
        },
      });
      jobId = job.id;
    } catch {
      continue; // a Evolution mandou a mesma mensagem de novo
    }
    enqueue(ctx.workspaceId, jobId);
  }
}

async function tripBreaker(ctx: Context, ruleId: string, sourceJid: string) {
  const recent = await prisma.cloneJob.count({
    where: { ruleId, createdAt: { gt: new Date(Date.now() - BURST_WINDOW_MS) } },
  });
  if (recent < BURST_LIMIT) return false;
  const paused = await prisma.cloneRule.updateMany({
    where: { id: ruleId, active: true },
    data: { active: false },
  });
  // avisa uma vez só (quem desligou primeiro)
  if (paused.count > 0) {
    const [group, settings] = await Promise.all([
      prisma.group.findUnique({
        where: { workspaceId_remoteJid: { workspaceId: ctx.workspaceId, remoteJid: sourceJid } },
        select: { name: true },
      }),
      prisma.moderationSettings.findUnique({ where: { workspaceId: ctx.workspaceId } }),
    ]);
    if (settings?.notifyGroupJid) {
      await notifyAlertGroup(ctx, settings.notifyGroupJid, [
        `Clone de ${group?.name ?? "um grupo"} desligado`,
        "",
        `Mais de ${BURST_LIMIT} mensagens copiadas em 10 minutos. Desliguei para não espalhar repetição.`,
        "Confira os grupos e ligue de novo no Modera Bot, na tela Clone.",
      ]);
    }
  }
  return true;
}

// --- envio ---

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pause = () => sleep(PAUSE_MIN_MS + Math.random() * (PAUSE_MAX_MS - PAUSE_MIN_MS));

function nextAttemptAfter(attempts: number): Date | null {
  const minutes = RETRY_DELAYS_MIN[attempts - 1];
  return minutes ? new Date(Date.now() + minutes * 60_000) : null;
}

async function sendOne(
  instance: string,
  target: string,
  job: { kind: string; text: string },
  media: MediaFile | null,
) {
  switch (job.kind) {
    case "text":
      return sendTextMessage(instance, target, job.text, { linkPreview: true });
    case "image":
    case "video":
    case "document":
      return sendMediaMessage(instance, target, {
        mediatype: job.kind,
        media: media!.base64,
        mimetype: media!.mimetype,
        caption: job.text,
        fileName: media!.fileName,
      });
    case "audio":
      return sendAudioMessage(instance, target, media!.base64);
    case "sticker":
      return sendStickerMessage(instance, target, media!.base64);
    default:
      throw new Error(`Tipo de mensagem não suportado: ${job.kind}`);
  }
}

async function runJob(jobId: string) {
  const job = await prisma.cloneJob.findUnique({
    where: { id: jobId },
    include: {
      rule: { select: { active: true } },
      deliveries: {
        where: {
          OR: [
            { status: "pending" },
            { status: "failed", nextAttemptAt: { lte: new Date() } },
          ],
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!job || job.deliveries.length === 0) return;

  const [instance, workspace] = await Promise.all([
    prisma.whatsappInstance.findUnique({ where: { workspaceId: job.workspaceId } }),
    prisma.workspace.findUnique({ where: { id: job.workspaceId }, select: { active: true } }),
  ]);
  const stop = !instance
    ? "WhatsApp não conectado."
    : !workspace?.active
      ? "Conta pausada."
      : !job.rule.active
        ? "Clone desligado."
        : null;
  if (stop) {
    await prisma.cloneDelivery.updateMany({
      where: { id: { in: job.deliveries.map((d) => d.id) } },
      data: { status: "failed", detail: stop, nextAttemptAt: null },
    });
    return;
  }

  let media: MediaFile | null = null;
  let mediaError: string | null = null;
  if (job.kind !== "text") {
    try {
      media = await downloadMedia(instance!.name, job.raw as { key: unknown; message: unknown });
    } catch (err) {
      mediaError = err instanceof Error ? err.message : String(err);
    }
  }

  let first = true;
  for (const delivery of job.deliveries) {
    const attempts = delivery.attempts + 1;
    if (mediaError) {
      await markFailed(delivery.id, attempts, job.messageAt, mediaError);
      continue;
    }
    if (!first) await pause();
    first = false;
    // "sending" antes de mandar: se o processo cair aqui, não reenvia às cegas
    await prisma.cloneDelivery.update({
      where: { id: delivery.id },
      data: { status: "sending", attempts },
    });
    try {
      await sendOne(instance!.name, delivery.targetJid, job, media);
      await prisma.cloneDelivery.update({
        where: { id: delivery.id },
        data: { status: "sent", attempts, detail: null, nextAttemptAt: null, sentAt: new Date() },
      });
    } catch (err) {
      if (isTimeout(err)) {
        // a Evolution pode ter mandado e só demorado para responder: repetir duplicaria
        await prisma.cloneDelivery.update({
          where: { id: delivery.id },
          data: { status: "failed", nextAttemptAt: null, detail: MAYBE_SENT },
        });
        continue;
      }
      await markFailed(
        delivery.id,
        attempts,
        job.messageAt,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

const MAYBE_SENT =
  "A Evolution demorou para responder e pode ter enviado. Não tentei de novo para não repetir; confira o grupo.";

function isTimeout(err: unknown) {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

async function markFailed(id: string, attempts: number, messageAt: Date, reason: string) {
  const next = nextAttemptAfter(attempts);
  const givingUp = !next || next.getTime() - messageAt.getTime() > RETRY_WINDOW_MS;
  await prisma.cloneDelivery.update({
    where: { id },
    data: {
      status: "failed",
      attempts,
      nextAttemptAt: givingUp ? null : next,
      detail: givingUp ? `Desisti depois de ${attempts} tentativa(s). ${reason}` : reason,
    },
  });
}

// Tenta de novo o que falhou e retoma o que ficou parado porque o processo caiu no meio.
export async function retryCloneDeliveries() {
  const now = Date.now();
  // ficou em "sending" porque o processo caiu no meio do envio: talvez tenha ido, não repete
  await prisma.cloneDelivery.updateMany({
    where: { status: "sending", updatedAt: { lt: new Date(now - STUCK_PENDING_MS) } },
    data: { status: "failed", nextAttemptAt: null, detail: MAYBE_SENT },
  });
  const rows = await prisma.cloneDelivery.findMany({
    where: {
      job: { messageAt: { gt: new Date(now - RETRY_WINDOW_MS) } },
      OR: [
        { status: "failed", nextAttemptAt: { lte: new Date(now) } },
        { status: "pending", createdAt: { lt: new Date(now - STUCK_PENDING_MS) } },
      ],
    },
    select: { job: { select: { id: true, workspaceId: true } } },
    distinct: ["jobId"],
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  for (const { job } of rows) enqueue(job.workspaceId, job.id);
}

// LGPD: as mensagens copiadas (e a mídia em raw) não ficam guardadas.
export async function pruneClones() {
  const before = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
  await prisma.cloneJob.deleteMany({ where: { createdAt: { lt: before } } });
}
