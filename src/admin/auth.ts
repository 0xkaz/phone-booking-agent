const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SESSION_COOKIE = "__Host-session";
const LOGIN_COOKIE = "__Host-login";
const SESSION_SECONDS = 14 * 24 * 60 * 60;
const LOGIN_SECONDS = 10 * 60;

/** An OAuth client registered with Google. */
interface Client {
  id: string;
  secret: string;
}

/** Shared by several services, so it must only ask who somebody is. */
async function loginClient(env: Env): Promise<Client> {
  const [id, secret] = await Promise.all([env.SHARED_GOOGLE_CLIENT_ID.get(), env.SHARED_GOOGLE_CLIENT_SECRET.get()]);
  return { id, secret };
}

const calendarClient = (env: Env): Client => ({ id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET });

const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
];
/** Takes the place of the return path when Google was asked for a shop's calendars. */
const CALENDAR_PURPOSE = "calendar:";

const ADMIN_PAGE = "/admin/";
/** Where a login may lead back to: the admin screens or a call page. */
const RETURN_PATH = /^\/(?:admin\/|c\/[\w-]{20,64})$/;

/** Sends the browser to Google, to return to the path in `next`. */
export async function startLogin(url: URL, env: Env): Promise<Response> {
  const next = url.searchParams.get("next") ?? ADMIN_PAGE;
  if (!RETURN_PATH.test(next)) return new Response("Bad request", { status: 400 });
  const client = await loginClient(env).catch((error: unknown) => console.error("no OAuth client for login", error));
  if (!client) return goBack(next, "not_ready");
  return askGoogle(url, client, next, { scope: "openid email", prompt: "select_account" });
}

/** Asks an admin for lasting access to the calendars of a shop. Kept apart from login, which must not ask for them. */
export function startCalendar(url: URL, shopId: string, env: Env): Response {
  return askGoogle(url, calendarClient(env), `${CALENDAR_PURPOSE}${shopId}`, {
    scope: ["openid", "email", ...CALENDAR_SCOPES].join(" "),
    prompt: "consent select_account",
    access_type: "offline",
  });
}

function askGoogle(url: URL, client: Client, purpose: string, request: Record<string, string>): Response {
  const state = randomToken();
  const nonce = randomToken();
  const query = new URLSearchParams({
    client_id: client.id,
    redirect_uri: `${url.origin}/auth/callback`,
    response_type: "code",
    state,
    nonce,
    ...request,
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${AUTHORIZE_URL}?${query}`,
      "Set-Cookie": cookie(LOGIN_COOKIE, `${state}.${nonce}.${purpose}`, LOGIN_SECONDS),
      "Cache-Control": "no-store",
    },
  });
}

/** Takes the browser back from Google and opens a session. Anyone may sign in to place calls; the admin screens need an admin. */
export async function finishLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const [state, nonce, next = ADMIN_PAGE] = readCookie(request, LOGIN_COOKIE)?.split(".") ?? [];
  const code = url.searchParams.get("code");
  if (!state || !nonce || !code || url.searchParams.get("state") !== state) return goBack(next, "failed");
  const calendarOf = next.startsWith(CALENDAR_PURPOSE) ? next.slice(CALENDAR_PURPOSE.length) : null;
  const client = calendarOf === null ? await loginClient(env) : calendarClient(env);

  const answer = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: client.id,
      client_secret: client.secret,
      redirect_uri: `${url.origin}/auth/callback`,
    }),
  });
  if (!answer.ok) {
    console.error("google refused the login code", answer.status, await answer.text());
    return goBack(next, "failed");
  }
  const { id_token, refresh_token, scope } = await answer.json<Partial<Record<string, string>>>();
  const email = id_token ? verifiedEmail(id_token, client.id, nonce) : null;
  if (!email) return goBack(next, "failed");
  if (calendarOf !== null) {
    // Google lets people untick single permissions.
    const granted = CALENDAR_SCOPES.every((name) => scope?.split(" ").includes(name));
    if (!granted || !refresh_token) return goBack(next, granted ? "failed" : "not_granted");
    if (!(await signedIn(request, env))?.admin) return goBack(next, "failed");
    await env.SHOP.getByName(calendarOf).connectCalendar(email, refresh_token);
    return goBack(next, null);
  }
  if (next === ADMIN_PAGE) {
    const admin = await env.DB.prepare("SELECT 1 FROM admins WHERE email = ?").bind(email).first();
    if (!admin) return goBack(next, "not_allowed");
  }

  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, ?)").bind(
      await hash(token),
      email,
      now + SESSION_SECONDS * 1000,
    ),
  ]);
  return goBack(next, null, cookie(SESSION_COOKIE, token, SESSION_SECONDS));
}

export interface User {
  email: string;
  admin: boolean;
}

/** Who sent the request, or null. Adding or removing an admin takes effect at once. */
export async function signedIn(request: Request, env: Env): Promise<User | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT s.email, a.email IS NOT NULL AS admin FROM sessions s LEFT JOIN admins a ON a.email = s.email WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(await hash(token), Date.now())
    .first<{ email: string; admin: number }>();
  return row && { email: row.email, admin: row.admin === 1 };
}

export async function logOut(request: Request, env: Env): Promise<Response> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await hash(token)).run();
  return new Response(null, { status: 204, headers: { "Set-Cookie": cookie(SESSION_COOKIE, "", 0) } });
}

/**
 * Reads the address out of an ID token. The token came straight from Google over
 * TLS, which stands in for checking its signature (OpenID Connect Core 3.1.3.7).
 */
export function verifiedEmail(idToken: string, clientId: string, nonce: string): string | null {
  let claims: Record<string, unknown>;
  try {
    const payload = idToken.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    claims = JSON.parse(atob(payload)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const valid =
    (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com") &&
    claims.aud === clientId &&
    claims.nonce === nonce &&
    typeof claims.exp === "number" &&
    claims.exp * 1000 > Date.now() &&
    claims.email_verified === true &&
    typeof claims.email === "string";
  return valid ? (claims.email as string).toLowerCase() : null;
}

function goBack(path: string, problem: string | null, sessionCookie?: string): Response {
  const location = path.startsWith(CALENDAR_PURPOSE)
    ? `${ADMIN_PAGE}?calendar=${problem ?? "connected"}#settings`
    : problem
      ? `${path}?login=${problem}`
      : path;
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", cookie(LOGIN_COOKIE, "", 0));
  if (sessionCookie) headers.append("Set-Cookie", sessionCookie);
  return new Response(null, { status: 302, headers });
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(/;\s*/)) {
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
}

function randomToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hash(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
