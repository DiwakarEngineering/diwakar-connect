// The Worker Cloudflare runs: the site as built by OpenNext, plus its timer ("triggers" in wrangler.jsonc).
import site from "./.open-next/worker.js";

export * from "./.open-next/worker.js";

const worker = {
  fetch: site.fetch,
  /** 7 PM in India: the all-sites report, with whatever has been filled in. */
  async scheduled(_event, env, ctx) {
    const request = new Request("https://connect.diwakarsolar.com/api/reports/daily", {
      method: "POST",
      headers: { authorization: `Bearer ${(env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim()}` },
    });
    const response = await site.fetch(request, env, ctx);
    // Shows the run as failed in Cloudflare (Worker -> Settings -> Trigger events).
    if (!response.ok) throw new Error(`The daily report answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  },
};

export default worker;
