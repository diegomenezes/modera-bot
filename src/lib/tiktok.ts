// O TikTok usa o mesmo link curto (vm/vt.tiktok.com) para vídeo, produto e live.
// O bot abre o atalho (sem baixar a página), vê para onde leva e decide:
// vídeo e foto passam; produto e live (quase sempre live shop) são bloqueados.

export type TiktokKind = "video" | "product" | "live";

export const TIKTOK_LABEL: Record<TiktokKind, string> = {
  video: "vídeo do TikTok",
  product: "produto do TikTok",
  live: "live do TikTok",
};

const SHORT_HOSTS = new Set(["vm.tiktok.com", "vt.tiktok.com"]);
const RESOLVE_TIMEOUT_MS = 5000;
const CACHE_MS = 24 * 60 * 60 * 1000;
const FAIL_CACHE_MS = 5 * 60 * 1000;

const holder = globalThis as {
  __tiktokCache?: Map<string, { until: number; kind: TiktokKind | null }>;
};
const cache = (holder.__tiktokCache ??= new Map());

function hostOf(url: URL) {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

export function isTiktok(raw: string): boolean {
  try {
    const host = hostOf(new URL(raw));
    return host === "tiktok.com" || host.endsWith(".tiktok.com");
  } catch {
    return false;
  }
}

function isShort(url: URL) {
  const host = hostOf(url);
  // tiktok.com/t/XXXX também é atalho
  return SHORT_HOSTS.has(host) || (host === "tiktok.com" && /^\/t\/[^/]+/.test(url.pathname));
}

// Lê o endereço final, sem abrir atalho.
export function classifyTiktokUrl(raw: string): TiktokKind | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = hostOf(url);
  if (host !== "tiktok.com" && !host.endsWith(".tiktok.com")) return null;
  const path = url.pathname.toLowerCase();
  if (host.startsWith("shop") || /\/(view\/)?product\/|^\/shop(\/|$)/.test(path)) return "product";
  if (host.startsWith("live.") || /^\/@[^/]+\/live(\/|$)|^\/live(\/|$)/.test(path)) return "live";
  if (/^\/@[^/]+\/(video|photo)\/\d+/.test(path)) return "video";
  return null;
}

// Devolve o tipo, ou null se não for TikTok, não der para saber ou o TikTok não responder.
export async function resolveTiktok(raw: string): Promise<TiktokKind | null> {
  if (!isTiktok(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!isShort(url)) return classifyTiktokUrl(raw);

  const key = `${hostOf(url)}${url.pathname.replace(/\/+$/, "")}`;
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.kind;

  let kind: TiktokKind | null = null;
  let ok = false;
  try {
    let current = url;
    // até 3 saltos: vt.tiktok.com -> tiktok.com/t/... -> endereço final
    for (let hop = 0; hop < 3 && isShort(current); hop++) {
      const res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
      });
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (!location) break;
      current = new URL(location, current);
    }
    if (!isShort(current)) {
      ok = true;
      kind = classifyTiktokUrl(current.toString());
    }
  } catch (err) {
    console.error(
      `[moderacao] não consegui abrir o atalho do TikTok ${raw}: ${err instanceof Error ? err.message : err}`,
    );
  }
  cache.set(key, { until: Date.now() + (ok ? CACHE_MS : FAIL_CACHE_MS), kind });
  if (cache.size > 5000) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.until < now) cache.delete(k);
  }
  return kind;
}
