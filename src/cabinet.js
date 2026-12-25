import { joinUrl } from "./config.js";
import { normalizeRest, pickSubaccount } from "./normalize.js";

const MARKETS = ["stock", "futures", "currency"];
const RULE_COOKIE = 1;
const RULE_ORIGIN = 2;

export async function readCabinetSession(config) {
  const jwt = await readCookie(cookieUrl(config, "/"), "jwt");
  const jwtr = await readCookie(cookieUrl(config, "/api/v1/auth"), "jwtr");
  if (jwt) return { jwt, jwtr: jwtr || "" };
  if (!jwtr) return null;
  const refreshed = await refreshSession(config, { jwt: "", jwtr });
  return refreshed;
}

export async function fetchCabinetSnapshot(config, session) {
  let tokens = session;
  const me = await cabinetJson(config, tokens, "GET", "/api/v1/trader/me");
  tokens = me.tokens;
  const subaccountId = pickSubaccount(me.body);
  const query = `?subaccount_id=${subaccountId}`;
  const positions = await cabinetJson(config, tokens, "GET", `/api/v1/trader/positions/${query}`);
  tokens = positions.tokens;
  const orders = await cabinetJson(config, tokens, "GET", `/api/v1/trader/orders/${query}`);
  tokens = orders.tokens;
  const markets = {};
  for (const market of MARKETS) {
    const section = await cabinetJson(config, tokens, "POST", `/api/v1/trader/positions/market${query}`, { market });
    tokens = section.tokens;
    for (const ticker of Array.isArray(section.body?.tickers) ? section.body.tickers : []) {
      if (ticker && typeof ticker.name === "string" && ticker.name) markets[ticker.name] = market;
    }
  }
  return { tokens, snapshot: normalizeRest(positions.body, orders.body, markets), subaccountId };
}

export async function issueListenKey(config, session) {
  const me = await cabinetJson(config, session, "GET", "/api/v1/trader/me");
  const issued = await cabinetJson(config, me.tokens, "POST", "/api/v1/trader/listen-key");
  if (!issued.body || typeof issued.body.listen_key !== "string" || !issued.body.listen_key) {
    throw new Error("Неожиданный ответ кабинета");
  }
  return {
    tokens: issued.tokens,
    listenKey: issued.body.listen_key,
    subaccountId: pickSubaccount(me.body),
  };
}

export async function refreshSession(config, session) {
  const result = await cabinetFetch(config, session, "POST", "/api/v1/auth/refresh");
  if (result.response.status === 401 || result.response.status === 403) return null;
  if (!result.response.ok) throw new Error(`Кабинет ответил ${result.response.status}`);
  const jwt = (await readCookie(cookieUrl(config, "/"), "jwt")) || session.jwt;
  const jwtr = (await readCookie(cookieUrl(config, "/api/v1/auth"), "jwtr")) || session.jwtr;
  if (!jwt) return null;
  return { jwt, jwtr: jwtr || "" };
}

async function cabinetJson(config, session, method, path, body) {
  let tokens = session;
  let result = await cabinetFetch(config, tokens, method, path, body);
  if (result.response.status === 401) {
    const refreshed = await refreshSession(config, tokens);
    if (!refreshed) {
      const error = new Error("Токен кабинета не принят");
      error.auth = true;
      throw error;
    }
    tokens = refreshed;
    result = await cabinetFetch(config, tokens, method, path, body);
  }
  if (result.response.status === 401) {
    const error = new Error("Токен кабинета не принят");
    error.auth = true;
    throw error;
  }
  if (!result.response.ok) throw new Error(`Кабинет ответил ${result.response.status}`);
  let payload;
  try {
    payload = await result.response.json();
  } catch {
    throw new Error("Неожиданный ответ кабинета");
  }
  if (!payload || typeof payload !== "object") throw new Error("Неожиданный ответ кабинета");
  const jwt = (await readCookie(cookieUrl(config, "/"), "jwt")) || tokens.jwt;
  const jwtr = (await readCookie(cookieUrl(config, "/api/v1/auth"), "jwtr")) || tokens.jwtr;
  return { tokens: { jwt, jwtr: jwtr || "" }, body: payload };
}

async function cabinetFetch(config, session, method, path, body) {
  const url = joinUrl(config.whitelist.sutUrl, path);
  const host = new URL(config.whitelist.sutUrl).hostname;
  const cookie = cookieHeader(session);
  const rules = [
    {
      id: RULE_COOKIE,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "cookie", operation: "set", value: cookie }],
      },
      condition: { urlFilter: `||${host}/`, resourceTypes: ["xmlhttprequest", "other"] },
    },
  ];
  if (method !== "GET") {
    rules.push({
      id: RULE_ORIGIN,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "origin", operation: "set", value: originOf(config.whitelist.cabinetUrl) }],
      },
      condition: { urlFilter: `||${host}/`, resourceTypes: ["xmlhttprequest", "other"] },
    });
  }
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_COOKIE, RULE_ORIGIN],
    addRules: rules,
  });
  try {
    const response = await fetch(url, {
      method,
      credentials: "omit",
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { response };
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_COOKIE, RULE_ORIGIN] });
  }
}

async function readCookie(url, name) {
  const cookie = await chrome.cookies.get({ url, name });
  return cookie?.value || null;
}

function cookieUrl(config, path) {
  return joinUrl(config.whitelist.sutUrl, path);
}

function cookieHeader(session) {
  const parts = [];
  if (session?.jwt) parts.push(`jwt=${session.jwt}`);
  if (session?.jwtr) parts.push(`jwtr=${session.jwtr}`);
  return parts.join("; ");
}

function originOf(url) {
  return new URL(url).origin;
}
