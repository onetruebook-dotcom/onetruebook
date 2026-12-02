import { getLemonStoreId, getLemonVariantMap, lemonHeaders } from "@/lib/lemon";

export const dynamic = "force-dynamic";

const API_URL = "https://api.lemonsqueezy.com/v1";

type Check = { step: string; ok: boolean; info: string };

async function probe(path: string) {
  const response = await fetch(`${API_URL}${path}`, { headers: lemonHeaders(), cache: "no-store" });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function errorText(body: unknown) {
  const errors = (body as { errors?: { detail?: string; title?: string }[] })?.errors;
  if (!errors?.length) return "";
  return errors.map((e) => e.detail || e.title).filter(Boolean).join(" | ");
}

export async function GET() {
  const checks: Check[] = [];
  const storeId = getLemonStoreId();
  const variants = getLemonVariantMap();

  if (!process.env.LEMON_SQUEEZY_API_KEY) {
    return Response.json({ ok: false, checks: [{ step: "env", ok: false, info: "LEMON_SQUEEZY_API_KEY missing" }] });
  }

  try {
    const me = await probe("/users/me");
    const attrs = (me.body as { data?: { attributes?: { name?: string; email?: string } } })?.data?.attributes;
    checks.push({
      step: "api_key",
      ok: me.status === 200,
      info: me.status === 200 ? `Authenticated as ${attrs?.email ?? attrs?.name ?? "user"}` : `HTTP ${me.status}: ${errorText(me.body) || "invalid or revoked key"}`,
    });
  } catch (error) {
    checks.push({ step: "api_key", ok: false, info: error instanceof Error ? error.message : "network error" });
  }

  if (storeId) {
    try {
      const store = await probe(`/stores/${storeId}`);
      const attrs = (store.body as { data?: { attributes?: { name?: string; slug?: string } } })?.data?.attributes;
      checks.push({
        step: "store",
        ok: store.status === 200,
        info: store.status === 200 ? `Store found: ${attrs?.name ?? ""} (${attrs?.slug ?? ""})` : `HTTP ${store.status}: ${errorText(store.body) || "store not visible to this key"}`,
      });
    } catch (error) {
      checks.push({ step: "store", ok: false, info: error instanceof Error ? error.message : "network error" });
    }
  } else {
    checks.push({ step: "store", ok: false, info: "LEMON_SQUEEZY_STORE_ID missing" });
  }

  for (const [slug, variantId] of Object.entries(variants)) {
    try {
      const variant = await probe(`/variants/${variantId}`);
      const attrs = (variant.body as { data?: { attributes?: { name?: string; status?: string; price?: number; test_mode?: boolean } } })?.data?.attributes;
      if (variant.status !== 200) {
        checks.push({ step: `variant:${slug}`, ok: false, info: `ID ${variantId} -> HTTP ${variant.status}: ${errorText(variant.body) || "not found (wrong ID or wrong mode)"}` });
        continue;
      }
      const published = attrs?.status === "published";
      const testMode = attrs?.test_mode === true;
      checks.push({
        step: `variant:${slug}`,
        ok: published && !testMode,
        info: `ID ${variantId} -> "${attrs?.name}" status=${attrs?.status} price=${attrs?.price} test_mode=${testMode}${!published ? " (NOT PUBLISHED)" : ""}${testMode ? " (TEST MODE variant - key is live)" : ""}`,
      });
    } catch (error) {
      checks.push({ step: `variant:${slug}`, ok: false, info: error instanceof Error ? error.message : "network error" });
    }
  }

  const firstVariant = Object.values(variants)[0];
  if (storeId && firstVariant) {
    try {
      const response = await fetch(`${API_URL}/checkouts`, {
        method: "POST",
        headers: lemonHeaders(),
        body: JSON.stringify({
          data: {
            type: "checkouts",
            attributes: { checkout_options: { embed: false } },
            relationships: {
              store: { data: { type: "stores", id: String(storeId) } },
              variant: { data: { type: "variants", id: String(firstVariant) } },
            },
          },
        }),
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const url = (body as { data?: { attributes?: { url?: string } } })?.data?.attributes?.url;
      checks.push({
        step: "create_checkout",
        ok: response.status === 201 && Boolean(url),
        info: response.status === 201 ? "Checkout created successfully - payments should work" : `HTTP ${response.status}: ${errorText(body) || "checkout rejected"}`,
      });
    } catch (error) {
      checks.push({ step: "create_checkout", ok: false, info: error instanceof Error ? error.message : "network error" });
    }
  }

  const ok = checks.every((c) => c.ok);
  return Response.json({ ok, summary: ok ? "All checks passed" : "See failing steps below", checks }, { status: 200 });
}
