import "server-only";
import { prisma } from "./db";
import {
  canonicalJid,
  fetchGroupAdminIds,
  fetchParticipants,
  phoneDigits,
  phoneKey,
  removeParticipant,
  senderIsGroupAdmin,
  toParticipant,
  type GroupParticipant,
} from "./evolution";
import { notifyAlertGroup } from "./moderation";

// Lista negra: quem está na lista é removido sozinho ao entrar (ou mandar mensagem) em
// qualquer grupo moderado. Quem um admin remove de um grupo moderado entra sozinho na lista.

type Context = { workspaceId: string; instance: string; botPhone: string | null };
type Entry = {
  id: string;
  phone: string | null;
  lid: string | null;
  name: string;
};
type Person = { id: string; phone: string | null; lid: string | null };

const PAUSE_MS = 1500;
const KICK_MEMORY_MS = 10 * 60_000;
const ENTRIES_CACHE_MS = 30_000;
const HISTORY_DAYS = 90;

const holder = globalThis as {
  __blacklistEntries?: Map<string, { until: number; entries: Entry[] }>;
  __blacklistKicks?: Map<string, number>;
};
const entriesCache = (holder.__blacklistEntries ??= new Map());
// remoções feitas pelo próprio bot: o evento "remove" que volta não é de um admin
const recentKicks = (holder.__blacklistKicks ??= new Map<string, number>());

// Quem falou nos grupos: @lid -> telefone e nome. O evento de remoção às vezes traz só o @lid;
// com isto a lista mostra o telefone e o nome da pessoa. Só em memória, some ao reiniciar.
const SEEN_MAX = 20000;
const seen = ((globalThis as { __blacklistSeen?: Map<string, { phone: string | null; name: string }> })
  .__blacklistSeen ??= new Map());

function rememberSeen(lid: string, phone: string | null, name: string) {
  const previous = seen.get(lid);
  seen.delete(lid); // reinsere no fim: os mais antigos saem primeiro
  seen.set(lid, { phone: phone ?? previous?.phone ?? null, name: name || previous?.name || "" });
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function invalidateBlacklist(workspaceId: string) {
  entriesCache.delete(workspaceId);
}

async function loadEntries(workspaceId: string): Promise<Entry[]> {
  const cached = entriesCache.get(workspaceId);
  if (cached && cached.until > Date.now()) return cached.entries;
  const entries = await prisma.blacklistEntry.findMany({
    where: { workspaceId },
    select: { id: true, phone: true, lid: true, name: true },
  });
  entriesCache.set(workspaceId, { until: Date.now() + ENTRIES_CACHE_MS, entries });
  return entries;
}

function personKeys(person: { phone: string | null; lid: string | null }) {
  return [person.phone ? phoneKey(person.phone) : null, person.lid].filter(
    (key): key is string => !!key,
  );
}

export function matchEntry(entries: Entry[], person: Person): Entry | null {
  const keys = new Set(personKeys(person));
  if (keys.size === 0) return null;
  return entries.find((entry) => personKeys(entry).some((key) => keys.has(key))) ?? null;
}

export function samePerson(a: Person, b: Person) {
  const keys = new Set([canonicalJid(a.id), ...personKeys(a)]);
  return [canonicalJid(b.id), ...personKeys(b)].some((key) => keys.has(key));
}

export function describe(entry: { name: string; phone: string | null; lid: string | null }) {
  const id = entry.phone ? `+${entry.phone}` : (entry.lid ?? "sem número");
  return entry.name ? `${entry.name} (${id})` : id;
}

// Chegou o telefone e o @lid juntos: guarda o que faltava, para reconhecer das duas formas.
async function learn(entry: Entry, person: Person) {
  const data: { phone?: string; lid?: string } = {};
  if (!entry.phone && person.phone) data.phone = person.phone;
  if (!entry.lid && person.lid) data.lid = person.lid;
  if (Object.keys(data).length === 0) return;
  await prisma.blacklistEntry.update({ where: { id: entry.id }, data }).catch(() => {});
}

async function settingsFor(workspaceId: string) {
  const [workspace, settings] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { active: true } }),
    prisma.moderationSettings.findUnique({ where: { workspaceId } }),
  ]);
  // a lista negra anda junto com a moderação: conta pausada ou moderação desligada, não age
  if (!workspace?.active || !settings?.enabled) return null;
  return settings;
}

// --- remover ---

type GroupRow = { remoteJid: string; name: string; botIsAdmin: boolean };

async function kick(
  ctx: Context,
  notifyGroupJid: string,
  group: GroupRow,
  person: Person,
  entry: Entry,
  why: string,
) {
  const kickKey = `${ctx.instance}|${group.remoteJid}|${entry.id}`;
  const last = recentKicks.get(kickKey);
  if (last && Date.now() - last < KICK_MEMORY_MS) return; // já está sendo removido
  recentKicks.set(kickKey, Date.now());
  for (const key of [canonicalJid(person.id), ...personKeys(person)]) {
    recentKicks.set(`${ctx.instance}|${group.remoteJid}|${key}`, Date.now());
  }

  const who = describe(entry);
  const record = (status: string, detail: string | null) =>
    prisma.blacklistKick.create({
      data: {
        workspaceId: ctx.workspaceId,
        entryId: entry.id,
        groupJid: group.remoteJid,
        groupName: group.name,
        who,
        status,
        detail,
      },
    });

  if (!group.botIsAdmin) {
    await record("not_admin", "O bot não é admin deste grupo.");
    await notifyAlertGroup(ctx, notifyGroupJid, [
      `Lista negra: ${who} ${why} em ${group.name}`,
      "",
      "O bot não é admin desse grupo e não consegue remover. Remova à mão.",
    ]);
    return;
  }

  try {
    await removeParticipant(ctx.instance, group.remoteJid, person.id);
    await record("removed", why);
    await notifyAlertGroup(ctx, notifyGroupJid, [
      `Lista negra: ${who} removido de ${group.name}`,
      "",
      `Motivo: ${why}.`,
    ]);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    recentKicks.delete(kickKey);
    await record("failed", reason);
    await notifyAlertGroup(ctx, notifyGroupJid, [
      `REMOVA À MÃO: ${who} da lista negra em ${group.name}`,
      "",
      `Não consegui remover. ${reason}`,
    ]);
  }
}

// Procura a pessoa nos grupos moderados (menos o de onde ela acabou de sair) e remove.
export async function sweepEntry(ctx: Context, entryId: string, exceptJid?: string) {
  const settings = await settingsFor(ctx.workspaceId);
  if (!settings) return;
  const entry = await prisma.blacklistEntry.findUnique({ where: { id: entryId } });
  if (!entry || entry.workspaceId !== ctx.workspaceId) return;
  const groups = await prisma.group.findMany({
    where: { workspaceId: ctx.workspaceId, moderated: true },
    select: { remoteJid: true, name: true, botIsAdmin: true },
  });
  for (const group of groups) {
    if (group.remoteJid === exceptJid) continue;
    let participants: GroupParticipant[];
    try {
      participants = await fetchParticipants(ctx.instance, group.remoteJid);
    } catch (err) {
      console.error(
        `[lista-negra] ${ctx.workspaceId} ler ${group.name}: ${err instanceof Error ? err.message : err}`,
      );
      continue;
    }
    const found = participants.find((p) => matchEntry([entry], p));
    if (found) {
      await learn(entry, found);
      // admin do grupo nunca é removido pelo bot
      if (!found.admin) {
        await kick(ctx, settings.notifyGroupJid, group, found, entry, "estava na lista negra");
      }
    }
    await sleep(PAUSE_MS);
  }
}

// Todos os da lista em todos os grupos moderados (botão na tela).
export async function sweepAll(ctx: Context) {
  const entries = await prisma.blacklistEntry.findMany({
    where: { workspaceId: ctx.workspaceId },
    select: { id: true },
  });
  for (const entry of entries) await sweepEntry(ctx, entry.id);
}

// --- evento de participantes (entrou, saiu, foi removido) ---

export function parseParticipantsEvent(body: unknown) {
  const root = (body ?? {}) as Record<string, unknown>;
  const data = (root.data ?? {}) as Record<string, unknown>;
  const groupJid = typeof data.id === "string" ? data.id : typeof data.groupJid === "string" ? data.groupJid : null;
  const action = typeof data.action === "string" ? data.action.toLowerCase() : "";
  if (!groupJid?.endsWith("@g.us") || !action) return null;

  const asPerson = (value: unknown): Person | null => {
    if (typeof value === "string") return toParticipant({ id: value });
    if (value && typeof value === "object") return toParticipant(value as Record<string, unknown>);
    return null;
  };
  const list = Array.isArray(data.participants) ? data.participants : [];
  const participants = list.map(asPerson).filter((p): p is Person => !!p);

  // o autor pode vir como @lid, como telefone, ou nos dois campos
  const authorValues = [data.author, data.authorPn, data.authorJid, data.authorAlt].filter(
    (value) => typeof value === "string" && value,
  ) as string[];
  let author: Person | null = null;
  if (authorValues.length) {
    const keys = authorValues.map(canonicalJid);
    author = {
      id: keys[0],
      phone: authorValues.map(phoneDigits).find((v) => !!v) ?? null,
      lid: keys.find((k) => k.endsWith("@lid")) ?? null,
    };
  }
  return { groupJid, action, participants, author };
}

export async function handleParticipantsEvent(ctx: Context, body: unknown) {
  const data = (body as Record<string, unknown> | null)?.data;
  // diagnóstico: o formato do evento ainda não foi visto com uma remoção real
  console.log(`[lista-negra] ${ctx.workspaceId} evento: ${JSON.stringify(data).slice(0, 1200)}`);

  const event = parseParticipantsEvent(body);
  if (!event) return;
  const group = await prisma.group.findUnique({
    where: { workspaceId_remoteJid: { workspaceId: ctx.workspaceId, remoteJid: event.groupJid } },
    select: { remoteJid: true, name: true, botIsAdmin: true, moderated: true },
  });
  if (!group?.moderated) return;
  const settings = await settingsFor(ctx.workspaceId);
  if (!settings) return;

  if (event.action === "add") {
    const entries = await loadEntries(ctx.workspaceId);
    if (entries.length === 0) return;
    for (const person of event.participants) {
      const entry = matchEntry(entries, person);
      if (!entry) continue;
      await learn(entry, person);
      await kick(ctx, settings.notifyGroupJid, group, person, entry, "entrou no grupo e está na lista negra");
    }
    return;
  }

  if (event.action !== "remove" || !settings.blacklistAuto) return;
  for (const person of event.participants) {
    const keys = [canonicalJid(person.id), ...personKeys(person)];
    const byBot = keys.some((key) => {
      const at = recentKicks.get(`${ctx.instance}|${group.remoteJid}|${key}`);
      return !!at && Date.now() - at < KICK_MEMORY_MS;
    });
    if (byBot) continue;
    if (!event.author) {
      console.log(`[lista-negra] ${ctx.workspaceId} remoção sem autor em ${group.name}; não entra na lista`);
      continue;
    }
    if (samePerson(event.author, person)) continue; // saiu por conta própria
    if (ctx.botPhone && person.phone && phoneKey(person.phone) === phoneKey(ctx.botPhone)) continue;

    const known = person.lid ? seen.get(person.lid) : undefined;
    const entry = await addEntry(ctx.workspaceId, {
      phone: person.phone ?? known?.phone ?? null,
      lid: person.lid,
      name: known?.name ?? "",
      origin: "removed",
      groupName: group.name,
    });
    if (!entry) continue; // já estava na lista
    await notifyAlertGroup(ctx, settings.notifyGroupJid, [
      `Lista negra: ${describe(entry)} entrou na lista`,
      "",
      `Um admin removeu de ${group.name}. Se entrar em outro grupo moderado, o bot remove.`,
      "Se não foi banimento, tire da lista no Modera Bot, em Lista negra.",
    ]);
    await sweepEntry(ctx, entry.id, group.remoteJid);
  }
}

// --- mensagem de quem está na lista (pega quem já estava no grupo antes de entrar na lista) ---

export async function handleBlacklistMessages(ctx: Context, body: unknown) {
  const root = (body ?? {}) as Record<string, unknown>;
  const data = root.data ?? root;
  const records: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as Record<string, unknown>)?.messages)
      ? ((data as Record<string, unknown>).messages as unknown[])
      : [data];

  let entries: Entry[] | null = null;
  for (const item of records) {
    const key = ((item as Record<string, unknown> | null)?.key ?? {}) as Record<string, unknown>;
    const remoteJid = typeof key.remoteJid === "string" ? key.remoteJid : null;
    if (!remoteJid?.endsWith("@g.us") || key.fromMe === true) continue;

    const values = [key.participant, key.participantAlt, key.participantPn, key.senderPn].filter(
      (value): value is string => typeof value === "string" && value.includes("@"),
    );
    if (values.length === 0) continue;
    const keys = values.map(canonicalJid);
    const person: Person = {
      id: keys[0],
      phone: values.map(phoneDigits).find((v) => !!v) ?? null,
      lid: keys.find((k) => k.endsWith("@lid")) ?? null,
    };
    const pushName = (item as Record<string, unknown>).pushName;
    if (person.lid) {
      rememberSeen(person.lid, person.phone, typeof pushName === "string" ? pushName.trim() : "");
    }

    entries ??= await loadEntries(ctx.workspaceId);
    if (entries.length === 0) continue;
    const entry = matchEntry(entries, person);
    if (!entry) continue;

    const group = await prisma.group.findUnique({
      where: { workspaceId_remoteJid: { workspaceId: ctx.workspaceId, remoteJid } },
      select: { remoteJid: true, name: true, botIsAdmin: true, moderated: true },
    });
    if (!group?.moderated) continue;
    const settings = await settingsFor(ctx.workspaceId);
    if (!settings) return;
    const adminIds = await fetchGroupAdminIds(ctx.instance, remoteJid);
    if (adminIds && senderIsGroupAdmin(adminIds, values)) continue;
    await learn(entry, person);
    await kick(ctx, settings.notifyGroupJid, group, person, entry, "mandou mensagem e está na lista negra");
  }
}

// --- lista ---

export async function addEntry(
  workspaceId: string,
  input: { phone: string | null; lid: string | null; name: string; origin: string; groupName?: string },
) {
  if (!input.phone && !input.lid) return null;
  const entries = await loadEntries(workspaceId);
  if (matchEntry(entries, { id: "", phone: input.phone, lid: input.lid })) return null;
  try {
    const entry = await prisma.blacklistEntry.create({
      data: {
        workspaceId,
        phone: input.phone,
        lid: input.lid,
        name: input.name,
        origin: input.origin,
        groupName: input.groupName ?? null,
      },
    });
    invalidateBlacklist(workspaceId);
    return entry;
  } catch {
    return null; // entrou ao mesmo tempo por outro caminho
  }
}

export async function pruneBlacklistKicks() {
  const before = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
  await prisma.blacklistKick.deleteMany({ where: { createdAt: { lt: before } } });
}
