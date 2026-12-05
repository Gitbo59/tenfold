import { Arena } from "./arena";
import { SESSION_COOKIE, cookie, finishRedirect, finishSignIn, linkRedirect, parseCookies, providers, startSignIn } from "./auth";
import { CLASSICS } from "./classics";
import { Quota } from "./quota";
import { Room } from "./room";
import { normalize } from "./match";
import type { Env } from "./types";
import { makeCode } from "./util";

export { Room, Quota, Arena };

const CODE_RE = /^[A-Z0-9]{5}$/;

const roomStub = (env: Env, code: string) => env.ROOM.get(env.ROOM.idFromName(code));
const quotaStub = (env: Env) => env.QUOTA.get(env.QUOTA.idFromName("global"));
/** A plain description of the Arena's methods. (The generated RPC types are too deep for the compiler here.) */
interface ArenaApi {
  signIn(idHash: string, provider: string): Promise<{ ok: true; token: string; name: string | null } | { ok: false; status: number; error: string }>;
  me(token: string | null): Promise<{ signedIn: boolean; name: string | null; avatar: string | null }>;
  seedPreviewData(token: string | null): Promise<void>;
  setAvatar(token: string | null, color: unknown, icon: unknown): Promise<any>;
  rankedHistory(token: string | null, limit?: number): Promise<any>;
  signOut(token: string | null): Promise<void>;
  setName(token: string | null, name: string): Promise<any>;
  deleteMe(token: string | null): Promise<{ ok: boolean; status?: number }>;
  state(token: string | null): Promise<any>;
  start(token: string | null, ip: string): Promise<any>;
  guess(token: string | null, text: string, sig: unknown): Promise<any>;
  leaderboard(token: string | null, scope: string): Promise<any>;
  yesterday(token: string | null): Promise<any>;
  adminDaily(date: string): Promise<any>;
  topicSuggestions(limit?: number): Promise<string[]>;
  adminSetDaily(date: string, list: unknown, force: boolean): Promise<any>;
  adminVoidDay(date: string, voided: boolean): Promise<any>;
  adminAttempts(date: string): Promise<any>;
  adminGuesses(id: number): Promise<any>;
  adminReview(id: number, action: string): Promise<any>;
  adminBan(name: string, banned: boolean): Promise<any>;
  maintenance(): Promise<void>;
  linkIdentity(token: string | null, idHash: string, provider: string): Promise<any>;
  unlinkIdentity(token: string | null, provider: string): Promise<any>;
  myProfile(token: string | null): Promise<any>;
  updateSettings(token: string | null, settings: unknown): Promise<any>;
  playerProfile(token: string | null, name: string): Promise<any>;
  friendsList(token: string | null): Promise<any>;
  friendAction(token: string | null, action: string, name: string): Promise<any>;
  identify(token: string | null): Promise<{ id: string; name: string | null } | null>;
  queueJoin(token: string | null): Promise<any>;
  queueStatus(token: string | null): Promise<any>;
  queueLeave(token: string | null): Promise<any>;
  rankedPlayers(): Promise<any>;
  rankedMe(token: string | null): Promise<any>;
  rankedLadder(token: string | null, limit?: number): Promise<any>;
  rankedInvite(token: string | null, action: string, value: string, mode?: string): Promise<any>;
  adminMatches(limit?: number): Promise<any>;
  adminVoidMatch(id: string): Promise<any>;
  adminSetRating(name: string, rating: number): Promise<any>;
  adminAddPool(list: unknown): Promise<any>;
  adminSeedPool(count: number): Promise<any>;
}
const arenaStub = (env: Env): ArenaApi => env.ARENA.get(env.ARENA.idFromName("arena")) as unknown as ArenaApi;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const appPageSeo = {
  daily: {
    title: "Daily Top 10 Challenge: How to Play | Tenfold",
    description: "Play Tenfold's daily top ten quiz: name the answers, save your three lives and score points for speed. Everyone gets the same list each day.",
    url: "https://tenfold.me.uk/daily",
    screen: '<section id="screen-daily" class="screen daily" hidden>',
    visibleScreen: '<section id="screen-daily" class="screen daily">',
  },
  ranked: {
    title: "Play Ranked 1v1 Top 10 Quiz Matches | Tenfold",
    description: "Challenge players in free ranked 1v1 top ten quiz matches. Start at 1200 rating, compete to climb the ladder, and play by the same rules.",
    url: "https://tenfold.me.uk/ranked",
    screen: '<section id="screen-ranked" class="screen ranked" hidden>',
    visibleScreen: '<section id="screen-ranked" class="screen ranked">',
  },
} as const;

function replaceHtmlOnce(html: string, search: string, replacement: string): string {
  const index = html.indexOf(search);
  if (index < 0) throw new Error(`Could not render SEO app page; missing template fragment: ${search}`);
  return html.slice(0, index) + replacement + html.slice(index + search.length);
}

async function seoAppPage(request: Request, env: Env, page: keyof typeof appPageSeo): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const template = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
  if (!template.ok) return template;

  const seo = appPageSeo[page];
  const titleTag = `<title>${seo.title}</title>`;
  const descriptionTag = `<meta name="description" content="${seo.description}">`;
  const canonicalTag = `<link rel="canonical" href="${seo.url}">`;
  let html = await template.text();

  for (const [search, replacement] of [
    ["<title>Tenfold: the top-ten guessing game</title>", titleTag],
    ['<meta name="description" content="Pick any topic, let AI build the top ten, then take turns guessing with friends. Lose a life for every miss.">', descriptionTag],
    ['<link rel="canonical" href="https://tenfold.me.uk/">', canonicalTag],
    ['<meta property="og:title" content="Tenfold: the top-ten guessing game">', `<meta property="og:title" content="${seo.title}">`],
    ['<meta property="og:description" content="Pick any topic, let AI build the top ten, then take turns guessing with friends. Lose a life for every miss.">', `<meta property="og:description" content="${seo.description}">`],
    ['<meta property="og:url" content="https://tenfold.me.uk/">', `<meta property="og:url" content="${seo.url}">`],
    ['<meta name="twitter:title" content="Tenfold: the top-ten guessing game">', `<meta name="twitter:title" content="${seo.title}">`],
    ['<meta name="twitter:description" content="Pick any topic, let AI build the top ten, then take turns guessing with friends. Lose a life for every miss.">', `<meta name="twitter:description" content="${seo.description}">`],
    ['<section id="screen-home" class="screen home">', '<section id="screen-home" class="screen home" hidden>'],
    [seo.screen, seo.visibleScreen],
  ] as const) {
    html = replaceHtmlOnce(html, search, replacement);
  }

  const headers = new Headers(template.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "public, max-age=300");
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(request.method === "HEAD" ? null : html, {
    status: template.status,
    headers,
  });
}

function topTenPage(slug: string, method: string): Response {
  if (slug === "most-populous-countries" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120) {
    return new Response("Not found", { status: 404 });
  }

  const topic = slug.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  const title = `Top 10 ${topic} Quiz | Tenfold`;
  const description = `Can you name the top ten ${topic.toLowerCase()}? Take on this Tenfold guessing game and see how many answers you can find.`;
  const canonical = `https://tenfold.me.uk/top-10/${slug}`;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="index, follow">
  <meta name="author" content="Tenfold">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${canonical}">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="en_GB">
  <meta property="og:site_name" content="Tenfold">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="https://tenfold.me.uk/favicon.svg">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="https://tenfold.me.uk/favicon.svg">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wdth,wght@12..96,75..100,500..800&family=Figtree:wght@400;500;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="topbar topbar-doc">
    <a class="brand" href="/" aria-label="Tenfold home"><span class="brand-bulb">10</span><span class="brand-name">Tenfold</span></a>
  </header>
  <main class="doc">
    <h1>Top 10 ${topic}</h1>
    <p>How well do you know ${topic.toLowerCase()}? Try to name the answers in this top ten list before you run out of lives. The higher an answer ranks, the more it is worth.</p>
    <h2>Can you name all ten?</h2>
    <p>Play on your own or invite friends to take turns. Choose this topic in a new room to see the list and compete to find every answer. Guess quickly to build a streak and improve your score.</p>
    <p><a class="btn btn-primary" href="/?topic=${encodeURIComponent(topic)}">Play the ${topic.toLowerCase()} quiz</a></p>
    <h2>Play another daily list</h2>
    <p><a href="/daily">Try the Tenfold daily challenge</a>, with one shared top ten list for everyone each day, or <a href="/ranked">learn about ranked 1v1 matches</a>.</p>
  </main>
</body>
</html>`;

  return new Response(method === "HEAD" ? null : html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}

/** A short one-way hash of the caller's IP, used only for rate limits. Raw IPs are never stored. */
async function ipHash(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tenfold|${ip}`));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Anything that changes data must come from our own pages (blocks cross-site form posts). */
const sameOrigin = (request: Request, url: URL): boolean => request.headers.get("Origin") === url.origin;

async function readJson(request: Request): Promise<any> {
  const text = await request.text();
  if (text.length > 8000) return null;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
}

/** Arena methods return {ok:false,status,error} on failure; turn that into an HTTP response. */
const reply = (r: any): Response => (r && r.ok === false ? json({ error: r.error }, r.status) : json(r));

async function previewAccountId(): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tenfold:preview:dummy-account"));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function competitive(request: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  const token = parseCookies(request)[SESSION_COOKIE] ?? null;
  const arena = arenaStub(env);

  // ---- sign in
  if (path === "/api/auth/providers") {
    return json({ providers: providers(env).map((p) => ({ id: p.id, label: p.label })) });
  }
  const auth = path.match(/^\/api\/auth\/([a-z0-9]+)\/(start|callback)$/);
  if (auth && request.method === "GET") {
    const provider = providers(env).find((p) => p.id === auth[1]);
    if (!provider) return json({ error: "That sign-in option isn't available." }, 404);
    if (auth[2] === "start") {
      if (url.searchParams.get("link") === "1") {
        // Linking adds a sign-in method to the account you're already in.
        if (!(await arena.me(token)).signedIn) return Response.redirect(`${url.origin}/ranked?autherror=state`, 302);
        return startSignIn(request, env, provider, true);
      }
      return startSignIn(request, env, provider);
    }
    const done = await finishSignIn(request, env, provider);
    if (!done.ok) return done.response;
    if (done.link) {
      const linked = await arena.linkIdentity(token, done.id, provider.id);
      return linkRedirect(url, linked.ok ? `linked=${provider.id}` : `linkerror=${linked.error}`);
    }
    const res = await arena.signIn(done.id, provider.id);
    if (!res.ok) return Response.redirect(`${url.origin}/daily?autherror=blocked`, 302);
    return finishRedirect(url, res.token, done.next);
  }
  if (path === "/api/auth/logout" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    await arena.signOut(token);
    const h = new Headers({ "content-type": "application/json" });
    h.append("Set-Cookie", cookie(url, SESSION_COOKIE, "", 0));
    return new Response('{"ok":true}', { headers: h });
  }

  // ---- account
  if (path === "/api/me" && request.method === "GET") {
    const me = await arena.me(token);
    if (env.PREVIEW_MODE !== "true") return json(me);
    if (me.signedIn) {
      await arena.seedPreviewData(token);
      return json(me);
    }

    const signedIn = await arena.signIn(await previewAccountId(), "preview");
    if (!signedIn.ok) return reply(signedIn);
    if (!signedIn.name) {
      const named = await arena.setName(signedIn.token, "Preview Player");
      if (!named.ok) {
        await arena.signOut(signedIn.token);
        return reply(named);
      }
    }

    await arena.seedPreviewData(signedIn.token);
    const response = json(await arena.me(signedIn.token));
    response.headers.append("Set-Cookie", cookie(url, SESSION_COOKIE, signedIn.token, 30 * 24 * 60 * 60));
    return response;
  }
  if (path === "/api/me/name" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.setName(token, body.name)) : json({ error: "Bad request" }, 400);
  }
  if (path === "/api/me/profile" && request.method === "GET") return reply(await arena.myProfile(token));
  if (path === "/api/me/settings" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.updateSettings(token, body)) : json({ error: "Bad request" }, 400);
  }
  if (path === "/api/me/unlink" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.unlinkIdentity(token, String(body.provider ?? ""))) : json({ error: "Bad request" }, 400);
  }

  // ---- other players and friends
  const player = path.match(/^\/api\/players\/(.+)$/);
  if (player && request.method === "GET") {
    let name = "";
    try { name = decodeURIComponent(player[1]); } catch { return json({ error: "Bad request" }, 400); }
    return reply(await arena.playerProfile(token, name));
  }
  if (path === "/api/friends" && request.method === "GET") return reply(await arena.friendsList(token));
  const friend = path.match(/^\/api\/friends\/(request|accept|decline|cancel|remove)$/);
  if (friend && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.friendAction(token, friend[1], String(body.name ?? ""))) : json({ error: "Bad request" }, 400);
  }

  if (path === "/api/me/avatar" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.setAvatar(token, body.color, body.icon)) : json({ error: "Bad request" }, 400);
  }
  if (path === "/api/me/delete" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const res = await arena.deleteMe(token);
    const h = new Headers({ "content-type": "application/json" });
    h.append("Set-Cookie", cookie(url, SESSION_COOKIE, "", 0));
    return new Response(JSON.stringify(res), { status: res.ok ? 200 : (res.status ?? 400), headers: h });
  }

  if (path === "/api/topic-suggestions" && request.method === "GET") {
    const [playerTopics, dailyTopics] = await Promise.all([
      quotaStub(env).topicSuggestions(500),
      arena.topicSuggestions(100),
    ]);
    const seen = new Set<string>();
    const topics = [...playerTopics, ...dailyTopics].filter((title) => {
      const key = normalize(title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return json({ topics });
  }

  if (path === "/api/sample-classic" && request.method === "GET") {
    const classic = CLASSICS[Math.floor(Math.random() * CLASSICS.length)];
    return json({
      id: classic.id,
      title: classic.title,
      answers: classic.answers.slice(0, 4).map(({ answer }) => answer),
    });
  }

  // ---- daily challenge
  if (path === "/api/daily/state" && request.method === "GET") return reply(await arena.state(token));
  if (path === "/api/daily/leaderboard" && request.method === "GET") {
    return reply(await arena.leaderboard(token, url.searchParams.get("scope") ?? "today"));
  }
  if (path === "/api/daily/yesterday" && request.method === "GET") return reply(await arena.yesterday(token));
  if (path === "/api/daily/start" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    return reply(await arena.start(token, await ipHash(request)));
  }
  if (path === "/api/daily/guess" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    return body ? reply(await arena.guess(token, body.text, body.sig)) : json({ error: "Bad request" }, 400);
  }
  if (path === "/api/daily/report" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const me = await arena.me(token);
    if (!me.signedIn) return json({ error: "Sign in first." }, 401);
    const date = new Date().toISOString().slice(0, 10);
    const res = await quotaStub(env).report({ listKey: `daily:${date}`, topic: "daily challenge", difficulty: null, kind: "wrong", rank: 0, answer: `reported by ${me.name ?? "player"}`, ip: await ipHash(request) });
    return json({ ok: res.ok });
  }

  // ---- ranked 1v1
  if (path === "/api/ranked/ladder" && request.method === "GET") return reply(await arena.rankedLadder(token, 50));
  if (path === "/api/ranked/history" && request.method === "GET") return reply(await arena.rankedHistory(token, 12));
  if (path === "/api/ranked/me" && request.method === "GET") return reply(await arena.rankedMe(token));
  if (path === "/api/ranked/status" && request.method === "GET") return reply(await arena.queueStatus(token));
  if (path === "/api/ranked/players" && request.method === "GET") return reply(await arena.rankedPlayers());
  if ((path === "/api/ranked/queue" || path === "/api/ranked/leave") && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    return reply(path.endsWith("queue") ? await arena.queueJoin(token) : await arena.queueLeave(token));
  }
  const gameInvite = path.match(/^\/api\/ranked\/invites(?:\/(accept|decline|cancel))?$/);
  if (gameInvite && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request);
    if (!body) return json({ error: "Bad request" }, 400);
    const action = gameInvite[1] ?? "send";
    return reply(await arena.rankedInvite(token, action, String(action === "send" ? body.name ?? "" : body.id ?? ""), String(body.mode ?? "")));
  }

  // ---- owner only
  if (path.startsWith("/api/admin/")) {
    const auth = request.headers.get("Authorization");
    if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}`) return new Response("Not found", { status: 404 });
    if (request.method !== "GET" && !sameOrigin(request, url) && request.headers.get("Origin")) return json({ error: "Bad origin" }, 403);
    const date = url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
    if (path === "/api/admin/daily" && request.method === "GET") return reply(await arena.adminDaily(date));
    if (path === "/api/admin/attempts" && request.method === "GET") return json(await arena.adminAttempts(date));
    if (path === "/api/admin/matches" && request.method === "GET") return json(await arena.adminMatches(Number(url.searchParams.get("limit")) || 50));
    if (path === "/api/admin/guesses" && request.method === "GET") return json(await arena.adminGuesses(Number(url.searchParams.get("attempt"))));
    if (request.method === "POST") {
      const body = await readJson(request);
      if (!body) return json({ error: "Bad request" }, 400);
      if (path === "/api/admin/daily") return reply(await arena.adminSetDaily(String(body.date), body.list, body.force === true));
      if (path === "/api/admin/daily/void") return reply(await arena.adminVoidDay(String(body.date), body.void !== false));
      if (path === "/api/admin/attempt") return reply(await arena.adminReview(Number(body.id), String(body.action)));
      if (path === "/api/admin/match/void") return reply(await arena.adminVoidMatch(String(body.id)));
      if (path === "/api/admin/rating") return reply(await arena.adminSetRating(String(body.name), Number(body.rating)));
      if (path === "/api/admin/pool") return reply(await arena.adminAddPool(body.list));
      if (path === "/api/admin/pool/seed") return reply(await arena.adminSeedPool(Number(body.count) || 1));
      if (path === "/api/admin/ban") return reply(await arena.adminBan(String(body.name), body.banned !== false));
    }
  }
  return null;
}

export default {
  /** Runs at 00:00 UTC (see "triggers" in wrangler.jsonc): builds today's daily list. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(arenaStub(env).maintenance());
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    const appPath = url.pathname.replace(/\/+$/, "") || "/";
    if (appPath === "/faq") {
      if (appPath !== url.pathname) return Response.redirect(`${url.origin}${appPath}${url.search}`, 308);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const page = await env.ASSETS.fetch(new Request(new URL("/faq.html", request.url)));
      if (!page.ok) return page;
      const headers = new Headers(page.headers);
      headers.set("content-type", "text/html; charset=utf-8");
      headers.set("cache-control", "public, max-age=3600");
      headers.delete("content-length");
      headers.delete("etag");
      return new Response(request.method === "HEAD" ? null : await page.text(), { status: page.status, headers });
    }
    if (appPath === "/daily" || appPath === "/ranked") {
      if (appPath !== url.pathname) return Response.redirect(`${url.origin}${appPath}${url.search}`, 308);
      return seoAppPage(request, env, appPath === "/daily" ? "daily" : "ranked");
    }

    const topTen = url.pathname.match(/^\/top-10\/([^/]+)\/?$/);
    if (topTen && (request.method === "GET" || request.method === "HEAD")) {
      return topTenPage(topTen[1], request.method);
    }

    const handled = await competitive(request, env, url);
    if (handled) return handled;

    // Create a room (limited per connection so nobody can mass-produce Durable Objects).
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      if (!(await quotaStub(env).allowRoomCreate(await ipHash(request)))) {
        return json({ error: "You've created a lot of rooms recently. Try again in a little while." }, 429);
      }
      for (let i = 0; i < 5; i++) {
        const code = makeCode();
        const res = await roomStub(env, code).fetch("https://room/init");
        if (res.status === 200) return json({ code });
      }
      return json({ error: "Couldn't create a room. Try again." }, 503);
    }

    // Does a room exist? (used before joining so we can show a proper error)
    const status = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})$/);
    if (status && request.method === "GET") {
      const res = await roomStub(env, status[1].toUpperCase()).fetch("https://room/status");
      return json({ exists: res.status === 200 }, res.status === 200 ? 200 : 404);
    }

    // Owner-only: usage and the report log. Disabled unless ADMIN_TOKEN is set.
    if (url.pathname.startsWith("/api/admin/")) {
      const auth = request.headers.get("Authorization");
      if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}`) return new Response("Not found", { status: 404 });
      if (url.pathname === "/api/admin/stats") return json(await quotaStub(env).stats());
      if (url.pathname === "/api/admin/reports") return json(await quotaStub(env).listReports(100));
    }

    // Live game connection.
    const ws = url.pathname.match(/^\/ws\/([A-Za-z0-9]{5})$/);
    if (ws) {
      const origin = request.headers.get("Origin");
      if (origin && new URL(origin).host !== url.host) return new Response("Forbidden", { status: 403 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      const code = ws[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response("Bad room code", { status: 400 });
      const headers = new Headers(request.headers);
      headers.set("x-ip-hash", await ipHash(request));
      // The signed-in account (from the login cookie, never from anything the browser claims) so ranked rooms know who is who.
      headers.delete("x-account-id");
      headers.delete("x-account-name");
      const who = await arenaStub(env).identify(parseCookies(request)[SESSION_COOKIE] ?? null);
      if (who?.name) {
        headers.set("x-account-id", who.id);
        headers.set("x-account-name", who.name);
      }
      return roomStub(env, code).fetch(new Request(request, { headers }));
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
