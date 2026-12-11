import "server-only";

// Cliente da Evolution API. Cada conta tem a própria instância; toda função recebe o nome dela.

function config() {
  const baseUrl = process.env.EVOLUTION_BASE_URL?.replace(/\/$/, "");
  const apiKey = process.env.EVOLUTION_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new Error("Configure EVOLUTION_BASE_URL e EVOLUTION_API_KEY");
  }
  return { baseUrl, apiKey };
}

async function call(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  const { baseUrl, apiKey } = config();
  const res = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 20000),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

function fail(action: string, text: string): never {
  throw new Error(`${action}: ${text.slice(0, 300)}`);
}

export const WEBHOOK_EVENTS = ["MESSAGES_UPSERT", "CONNECTION_UPDATE", "GROUP_PARTICIPANTS_UPDATE"];

export type QrResult = { qr: string | null; pairingCode: string | null };

function readQr(payload: unknown): QrResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const qrcode = (root.qrcode ?? root) as Record<string, unknown>;
  return {
    qr: typeof qrcode.base64 === "string" ? qrcode.base64 : null,
    pairingCode: typeof qrcode.pairingCode === "string" ? qrcode.pairingCode : null,
  };
}

export async function createInstance(input: {
  name: string;
  webhookUrl: string;
  number?: string;
}): Promise<QrResult> {
  const res = await call("/instance/create", {
    method: "POST",
    body: {
      instanceName: input.name,
      integration: "WHATSAPP-BAILEYS",
      qrcode: true,
      ...(input.number ? { number: input.number } : {}),
      groupsIgnore: false,
      rejectCall: false,
      alwaysOnline: false,
      readMessages: false,
      readStatus: false,
      syncFullHistory: false,
      webhook: {
        url: input.webhookUrl,
        byEvents: false,
        base64: false,
        events: WEBHOOK_EVENTS,
      },
    },
  });
  if (!res.ok) fail("Não consegui criar a conexão", res.text);
  return readQr(res.json);
}

export async function connectInstance(name: string, number?: string): Promise<QrResult> {
  const query = number ? `?number=${encodeURIComponent(number)}` : "";
  const res = await call(`/instance/connect/${encodeURIComponent(name)}${query}`);
  if (!res.ok) fail("Não consegui gerar o QR code", res.text);
  return readQr(res.json);
}

export async function instanceExists(name: string): Promise<boolean> {
  const res = await call(`/instance/connectionState/${encodeURIComponent(name)}`);
  return res.ok;
}

export async function connectionState(name: string): Promise<string> {
  const res = await call(`/instance/connectionState/${encodeURIComponent(name)}`, {
    timeoutMs: 8000,
  });
  if (res.status === 404) return "missing";
  if (!res.ok) return "unknown";
  const state = (res.json as { instance?: { state?: string } })?.instance?.state;
  return state ?? "unknown";
}

export async function instanceOwner(
  name: string,
): Promise<{ phone: string | null; profileName: string | null }> {
  const res = await call(`/instance/fetchInstances?instanceName=${encodeURIComponent(name)}`);
  const list = Array.isArray(res.json) ? res.json : [res.json];
  const item = (list[0] ?? {}) as Record<string, unknown>;
  const ownerJid = typeof item.ownerJid === "string" ? item.ownerJid : "";
  return {
    phone: phoneDigits(ownerJid),
    profileName: typeof item.profileName === "string" ? item.profileName : null,
  };
}

export async function logoutInstance(name: string): Promise<void> {
  await call(`/instance/logout/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export async function deleteInstance(name: string): Promise<void> {
  const res = await call(`/instance/delete/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) fail("Não consegui apagar a conexão", res.text);
}

export async function setWebhook(name: string, url: string): Promise<void> {
  const res = await call(`/webhook/set/${encodeURIComponent(name)}`, {
    method: "POST",
    body: {
      webhook: {
        enabled: true,
        url,
        webhookByEvents: false,
        webhookBase64: false,
        events: WEBHOOK_EVENTS,
      },
    },
  });
  if (!res.ok) fail("Não consegui ligar o webhook", res.text);
}

export function phoneDigits(value: unknown): string | null {
  if (typeof value !== "string" || value.toLowerCase().endsWith("@lid")) return null;
  const digits = (value.split("@")[0]?.split(":")[0] ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

export type GroupInfo = {
  remoteJid: string;
  name: string;
  size: number;
  botIsAdmin: boolean;
};

export async function fetchGroups(name: string, botPhone: string | null): Promise<GroupInfo[]> {
  const res = await call(
    `/group/fetchAllGroups/${encodeURIComponent(name)}?getParticipants=true`,
    { timeoutMs: 60000 },
  );
  if (!res.ok || !Array.isArray(res.json)) fail("Não consegui ler os grupos", res.text);

  return (res.json as Record<string, unknown>[])
    .filter((g) => typeof g.id === "string" && g.id.endsWith("@g.us"))
    .map((g) => {
      const participants = Array.isArray(g.participants)
        ? (g.participants as Record<string, unknown>[])
        : [];
      const me = botPhone
        ? participants.find((p) =>
            [p.id, p.phoneNumber, p.jid].some((v) => phoneDigits(v) === botPhone),
          )
        : undefined;
      return {
        remoteJid: g.id as string,
        name: typeof g.subject === "string" && g.subject.trim() ? g.subject : "Sem nome",
        size: typeof g.size === "number" ? g.size : participants.length,
        botIsAdmin: me?.admin === "admin" || me?.admin === "superadmin",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

// --- Moderação (portado do gerador de reels, por instância) ---

export function canonicalJid(value: string): string {
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

// Número brasileiro com e sem o 9 vira a mesma chave (o WhatsApp usa as duas formas).
export function phoneKey(digits: string): string {
  const br = digits.length === 13 && digits.startsWith("55") && digits[4] === "9";
  return `tel:${br ? digits.slice(0, 4) + digits.slice(5) : digits}`;
}

type AdminCacheEntry = { until: number; ids: Set<string> | null; phones: Map<string, string> };
const adminCache = new Map<string, AdminCacheEntry>();

function readParticipants(payload: unknown): Record<string, unknown>[] {
  const root = (payload ?? {}) as Record<string, unknown>;
  const list =
    root.participants ?? (root.data as Record<string, unknown> | undefined)?.participants;
  return Array.isArray(list)
    ? (list.filter((item) => item && typeof item === "object") as Record<string, unknown>[])
    : [];
}

export async function fetchGroupAdminIds(
  instance: string,
  remoteJid: string,
): Promise<Set<string> | null> {
  const cacheKey = `${instance}|${remoteJid}`;
  const cached = adminCache.get(cacheKey);
  if (cached && cached.until > Date.now()) return cached.ids;

  try {
    const path = `/group/findGroupInfos/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(remoteJid)}`;
    let participants: Record<string, unknown>[] = [];
    let lastError = "";
    // Uma segunda tentativa: vários grupos pedem a lista ao mesmo tempo quando o admin posta em todos.
    for (let attempt = 0; attempt < 2 && participants.length === 0; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        const res = await call(path, { timeoutMs: 20000 });
        if (!res.ok) throw new Error(res.text);
        participants = readParticipants(res.json);
        if (participants.length === 0) lastError = "lista de participantes vazia";
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (participants.length === 0) throw new Error(lastError);

    const ids = new Set<string>();
    const phones = new Map<string, string>();
    for (const participant of participants) {
      const phone =
        phoneDigits(participant.phoneNumber) ||
        phoneDigits(participant.jid) ||
        phoneDigits(participant.id);
      const keys = [participant.id, participant.lid, participant.phoneNumber, participant.jid]
        .filter((key): key is string => typeof key === "string" && key.includes("@"))
        .map(canonicalJid);
      if (phone) for (const key of keys) phones.set(key, phone);
      const role = participant.admin;
      if (role === "admin" || role === "superadmin" || role === true) {
        for (const key of keys) ids.add(key);
        if (phone) ids.add(phoneKey(phone));
      }
    }
    adminCache.set(cacheKey, { until: Date.now() + 10 * 60_000, ids, phones });
    return ids;
  } catch (error) {
    // Falhou (ex.: Connection Closed). Usa a última lista boa em vez de tratar o admin como membro comum.
    const stale = cached?.ids ? cached : null;
    console.error(
      `[moderacao] ${instance} não consegui ler os admins de ${remoteJid}` +
        (stale ? " (usando a lista anterior)" : "") +
        `: ${error instanceof Error ? error.message.slice(0, 200) : error}`,
    );
    adminCache.set(cacheKey, {
      until: Date.now() + 60_000,
      ids: stale?.ids ?? null,
      phones: stale?.phones ?? new Map(),
    });
    return stale?.ids ?? null;
  }
}

export function phoneForSender(
  instance: string,
  remoteJid: string,
  candidates: Array<string | null | undefined>,
): string | null {
  for (const value of candidates) {
    const direct = phoneDigits(value);
    if (direct) return direct;
  }
  const phones = adminCache.get(`${instance}|${remoteJid}`)?.phones;
  if (!phones) return null;
  for (const value of candidates) {
    if (typeof value !== "string") continue;
    const found = phones.get(canonicalJid(value));
    if (found) return found;
  }
  return null;
}

export function senderIsGroupAdmin(
  adminIds: Set<string>,
  candidates: Array<string | null | undefined>,
): boolean {
  return candidates.some((value) => {
    if (typeof value !== "string") return false;
    if (adminIds.has(canonicalJid(value))) return true;
    const phone = phoneDigits(value);
    return !!phone && adminIds.has(phoneKey(phone));
  });
}

// IDs das mensagens que o app mandou pela Evolution. Se a mensagem voltar pelo webhook,
// o Clone sabe que não foi a pessoa que digitou (ex.: aviso de mensagem apagada).
const SENT_TTL_MS = 30 * 60_000;
const sentIds = new Map<string, number>();

function rememberSent(id: string) {
  const now = Date.now();
  sentIds.set(id, now);
  if (sentIds.size > 2000) {
    for (const [key, at] of sentIds) if (now - at > SENT_TTL_MS) sentIds.delete(key);
  }
}

export function wasSentByApp(id: string): boolean {
  const at = sentIds.get(id);
  return !!at && Date.now() - at < SENT_TTL_MS;
}

function readSent(res: { json: unknown }, number: string): { id: string; remoteJid: string } {
  const key = ((res.json as Record<string, unknown> | null)?.key ?? {}) as Record<string, unknown>;
  if (typeof key.id !== "string" || !key.id) {
    throw new Error("A Evolution respondeu, mas não confirmou o envio.");
  }
  rememberSent(key.id);
  return { id: key.id, remoteJid: typeof key.remoteJid === "string" ? key.remoteJid : number };
}

export async function sendTextMessage(
  instance: string,
  number: string,
  text: string,
  options?: { delay?: number; mentioned?: string[]; linkPreview?: boolean },
): Promise<{ id: string; remoteJid: string }> {
  const res = await call(`/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: {
      number,
      text,
      linkPreview: options?.linkPreview ?? false,
      ...(options?.delay ? { delay: options.delay } : {}),
      ...(options?.mentioned?.length ? { mentioned: options.mentioned } : {}),
    },
  });
  if (!res.ok) throw new Error(`Falha ao enviar no WhatsApp: ${res.text.slice(0, 300)}`);
  return readSent(res, number);
}

export type MediaFile = { base64: string; mimetype: string; fileName: string | null };

// A Evolution não guarda as mensagens dos grupos; por isso manda a mensagem inteira
// (com mediaKey e directPath) que chegou no webhook para ela baixar e decifrar.
export async function downloadMedia(
  instance: string,
  message: { key: unknown; message: unknown },
): Promise<MediaFile> {
  const res = await call(`/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { message, convertToMp4: false },
    timeoutMs: 120000,
  });
  const json = (res.json ?? {}) as Record<string, unknown>;
  if (!res.ok || typeof json.base64 !== "string" || !json.base64) {
    fail("Não consegui baixar a mídia", res.text);
  }
  return {
    base64: json.base64 as string,
    mimetype: typeof json.mimetype === "string" ? json.mimetype : "application/octet-stream",
    fileName: typeof json.fileName === "string" && json.fileName ? json.fileName : null,
  };
}

export async function sendMediaMessage(
  instance: string,
  number: string,
  input: {
    mediatype: "image" | "video" | "document";
    media: string;
    mimetype: string;
    caption?: string;
    fileName?: string | null;
  },
): Promise<{ id: string; remoteJid: string }> {
  const res = await call(`/message/sendMedia/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: {
      number,
      mediatype: input.mediatype,
      mimetype: input.mimetype,
      media: input.media,
      ...(input.caption ? { caption: input.caption } : {}),
      ...(input.fileName ? { fileName: input.fileName } : {}),
    },
    timeoutMs: 120000,
  });
  if (!res.ok) throw new Error(`Falha ao enviar no WhatsApp: ${res.text.slice(0, 300)}`);
  return readSent(res, number);
}

export async function sendAudioMessage(
  instance: string,
  number: string,
  audio: string,
): Promise<{ id: string; remoteJid: string }> {
  const res = await call(`/message/sendWhatsAppAudio/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { number, audio },
    timeoutMs: 120000,
  });
  if (!res.ok) throw new Error(`Falha ao enviar no WhatsApp: ${res.text.slice(0, 300)}`);
  return readSent(res, number);
}

export async function sendStickerMessage(
  instance: string,
  number: string,
  sticker: string,
): Promise<{ id: string; remoteJid: string }> {
  const res = await call(`/message/sendSticker/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { number, sticker },
    timeoutMs: 60000,
  });
  if (!res.ok) throw new Error(`Falha ao enviar no WhatsApp: ${res.text.slice(0, 300)}`);
  return readSent(res, number);
}

// Apaga para todos uma mensagem que o próprio bot mandou (usado no "Testar apagar").
export async function deleteOwnMessage(
  instance: string,
  input: { id: string; remoteJid: string },
): Promise<void> {
  const res = await call(`/chat/deleteMessageForEveryone/${encodeURIComponent(instance)}`, {
    method: "DELETE",
    body: { id: input.id, remoteJid: input.remoteJid, fromMe: true },
  });
  if (!res.ok) throw new Error(`Falha ao apagar: ${res.text.slice(0, 300)}`);
  const protocol = (
    res.json as { message?: { protocolMessage?: { type?: string | number; key?: { id?: string } } } } | null
  )?.message?.protocolMessage;
  const isRevoke = protocol?.type === "REVOKE" || protocol?.type === 0 || protocol?.type === "0";
  if (!isRevoke || protocol?.key?.id !== input.id) {
    throw new Error("A Evolution respondeu, mas o pedido não foi de apagar para todos.");
  }
}

function revokeNamesAuthor(body: unknown, messageId: string): boolean {
  const protocol = (
    body as {
      message?: {
        protocolMessage?: {
          type?: string | number;
          key?: { id?: string; participant?: string };
        };
      };
    } | null
  )?.message?.protocolMessage;
  if (!protocol?.key) return false;
  const isRevoke = protocol.type === "REVOKE" || protocol.type === 0 || protocol.type === "0";
  if (!isRevoke) return false;
  if (protocol.key.id && protocol.key.id !== messageId) return false;
  return typeof protocol.key.participant === "string" && protocol.key.participant.includes("@");
}

async function requestDelete(
  instance: string,
  input: { id: string; remoteJid: string },
  participant: string,
): Promise<string | null> {
  try {
    const res = await call(`/chat/deleteMessageForEveryone/${encodeURIComponent(instance)}`, {
      method: "DELETE",
      body: { id: input.id, remoteJid: input.remoteJid, fromMe: false, participant },
    });
    if (!res.ok) return `Falha ao apagar mensagem: ${res.text.slice(0, 300)}`;
    if (!revokeNamesAuthor(res.json, input.id)) {
      return "A Evolution respondeu, mas o pedido não identificou o autor. Sem isso o WhatsApp não apaga para todos.";
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const RESTART_COOLDOWN_MS = 5 * 60_000;
const lastRestartAt = new Map<string, number>();

// A sessão às vezes aparece aberta com o socket do WhatsApp caído ("Connection Closed").
// Reiniciar a instância reconecta sem pedir QR.
async function restartAfterConnectionClosed(instance: string): Promise<boolean> {
  if (Date.now() - (lastRestartAt.get(instance) ?? 0) < RESTART_COOLDOWN_MS) return false;
  lastRestartAt.set(instance, Date.now());
  try {
    const res = await call(`/instance/restart/${encodeURIComponent(instance)}`, {
      method: "POST",
      timeoutMs: 15000,
    });
    if (!res.ok) {
      console.error(`[moderacao] reiniciar ${instance}: ${res.text.slice(0, 300)}`);
      return false;
    }
  } catch (err) {
    console.error(`[moderacao] reiniciar ${instance}:`, err);
    return false;
  }
  console.log(`[moderacao] conexão de ${instance} caiu, reiniciei a instância.`);
  for (let wait = 0; wait < 10; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    if ((await connectionState(instance)) === "open") return true;
  }
  return false;
}

export async function deleteMessageForEveryone(
  instance: string,
  input: { id: string; remoteJid: string; participants: Array<string | null | undefined> },
): Promise<void> {
  const candidates = [
    ...new Set(
      input.participants.filter(
        (value): value is string => typeof value === "string" && value.includes("@"),
      ),
    ),
  ];
  if (candidates.length === 0) {
    throw new Error("A mensagem chegou sem o autor do grupo, então não dá para apagar para todos.");
  }

  const attempts = 4;
  let lastError = "Falha ao apagar a mensagem para todos.";
  let accepted = false;

  // manda o pedido mais de uma vez: o WhatsApp às vezes ignora um pedido aceito
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const shift = attempt % candidates.length;
    const ordered = [...candidates.slice(shift), ...candidates.slice(0, shift)];
    let attemptError: string | null = null;
    for (const participant of ordered) {
      attemptError = await requestDelete(instance, input, participant);
      if (!attemptError) break;
    }
    if (!attemptError) {
      accepted = true;
    } else {
      lastError = attemptError;
      console.error(
        `[moderacao] apagar ${input.id} tentativa ${attempt + 1}/${attempts}: ${attemptError}`,
      );
    }
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  if (!accepted && /connection closed/i.test(lastError)) {
    if (await restartAfterConnectionClosed(instance)) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      for (const participant of candidates) {
        const attemptError = await requestDelete(instance, input, participant);
        if (!attemptError) {
          accepted = true;
          break;
        }
        lastError = attemptError;
      }
    }
  }

  if (!accepted) throw new Error(lastError);
}

// Link de convite atual do grupo (só funciona se o número for admin do grupo).
export async function fetchInviteUrl(instance: string, groupJid: string): Promise<string | null> {
  const res = await call(
    `/group/inviteCode/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(groupJid)}`,
    { timeoutMs: 15000 },
  );
  if (!res.ok) return null;
  const json = (res.json ?? {}) as { inviteUrl?: unknown; inviteCode?: unknown };
  if (typeof json.inviteCode === "string" && json.inviteCode) {
    return `https://chat.whatsapp.com/${json.inviteCode}`;
  }
  return typeof json.inviteUrl === "string" && json.inviteUrl ? json.inviteUrl : null;
}

// --- Criar grupo (botão "Criar grupo" da aba Grupos) ---

export type GroupDetails = {
  subject: string;
  description: string;
  pictureUrl: string | null;
  adminPhones: string[];
};

export async function fetchGroupDetails(instance: string, groupJid: string): Promise<GroupDetails> {
  const res = await call(
    `/group/findGroupInfos/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(groupJid)}`,
    { timeoutMs: 20000 },
  );
  if (!res.ok) fail("Não consegui ler o grupo", res.text);
  const json = (res.json ?? {}) as Record<string, unknown>;
  const adminPhones: string[] = [];
  for (const p of readParticipants(json)) {
    if (p.admin !== "admin" && p.admin !== "superadmin") continue;
    const phone = phoneDigits(p.phoneNumber) || phoneDigits(p.jid) || phoneDigits(p.id);
    if (phone && !adminPhones.includes(phone)) adminPhones.push(phone);
  }
  return {
    subject: typeof json.subject === "string" ? json.subject : "",
    description: typeof json.desc === "string" ? json.desc : "",
    pictureUrl: typeof json.pictureUrl === "string" && json.pictureUrl ? json.pictureUrl : null,
    adminPhones,
  };
}

// Cria o grupo já com os participantes promovidos a admin. Devolve o ID do grupo.
export async function createGroup(
  instance: string,
  input: { subject: string; participants: string[]; description?: string },
): Promise<string> {
  const res = await call(`/group/create/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: {
      subject: input.subject,
      participants: input.participants,
      ...(input.description ? { description: input.description } : {}),
      promoteParticipants: true,
    },
    timeoutMs: 60000,
  });
  if (!res.ok) fail("Não consegui criar o grupo", res.text);
  const id = (res.json as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !id.endsWith("@g.us")) {
    fail("A Evolution respondeu, mas não devolveu o grupo", res.text);
  }
  return id;
}

function groupQuery(instance: string, action: string, groupJid: string) {
  return `/group/${action}/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(groupJid)}`;
}

export async function updateGroupDescription(
  instance: string,
  groupJid: string,
  description: string,
): Promise<void> {
  const res = await call(groupQuery(instance, "updateGroupDescription", groupJid), {
    method: "POST",
    body: { description },
  });
  if (!res.ok) fail("Não consegui mudar a descrição", res.text);
}

// image: URL pública ou base64 puro (sem o "data:...;base64,").
export async function updateGroupPicture(
  instance: string,
  groupJid: string,
  image: string,
): Promise<void> {
  const res = await call(groupQuery(instance, "updateGroupPicture", groupJid), {
    method: "POST",
    body: { image },
    timeoutMs: 30000,
  });
  if (!res.ok) fail("Não consegui trocar a foto", res.text);
}

// locked: só admins mudam nome, foto e descrição. announcement: só admins mandam mensagem.
export async function updateGroupSetting(
  instance: string,
  groupJid: string,
  action: "locked" | "unlocked" | "announcement" | "not_announcement",
): Promise<void> {
  const res = await call(groupQuery(instance, "updateSetting", groupJid), {
    method: "POST",
    body: { action },
  });
  if (!res.ok) fail("Não consegui mudar as permissões do grupo", res.text);
}

// --- Lista negra ---

export type GroupParticipant = {
  // como o participante aparece no grupo (@lid ou @s.whatsapp.net); é o que vai no pedido de remover
  id: string;
  phone: string | null;
  lid: string | null;
  admin: boolean;
};

export function toParticipant(raw: Record<string, unknown>): GroupParticipant | null {
  const keys = [raw.id, raw.jid, raw.lid, raw.phoneNumber]
    .filter((key): key is string => typeof key === "string" && key.includes("@"))
    .map(canonicalJid);
  if (keys.length === 0) return null;
  const phone = phoneDigits(raw.phoneNumber) || phoneDigits(raw.jid) || phoneDigits(raw.id);
  const lid = keys.find((key) => key.endsWith("@lid")) ?? null;
  return {
    id: keys[0],
    phone,
    lid,
    admin: raw.admin === "admin" || raw.admin === "superadmin" || raw.admin === true,
  };
}

export async function fetchParticipants(
  instance: string,
  groupJid: string,
): Promise<GroupParticipant[]> {
  const path = `/group/findGroupInfos/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(groupJid)}`;
  const res = await call(path, { timeoutMs: 20000 });
  if (!res.ok) fail("Não consegui ler os participantes", res.text);
  const list = readParticipants(res.json)
    .map(toParticipant)
    .filter((p): p is GroupParticipant => !!p);
  if (list.length === 0) throw new Error("Lista de participantes vazia");
  return list;
}

async function requestRemove(instance: string, groupJid: string, participant: string) {
  const res = await call(
    `/group/updateParticipant/${encodeURIComponent(instance)}?groupJid=${encodeURIComponent(groupJid)}`,
    { method: "POST", body: { action: "remove", participants: [participant] }, timeoutMs: 20000 },
  );
  return res.ok ? null : res.text.slice(0, 300) || `HTTP ${res.status}`;
}

// Remove do grupo. Com "Connection Closed" reinicia a instância e tenta de novo, igual ao apagar.
export async function removeParticipant(
  instance: string,
  groupJid: string,
  participant: string,
): Promise<void> {
  let error = await requestRemove(instance, groupJid, participant);
  if (error && /connection closed/i.test(error) && (await restartAfterConnectionClosed(instance))) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    error = await requestRemove(instance, groupJid, participant);
  }
  if (error) throw new Error(`Não consegui remover do grupo: ${error}`);
}
