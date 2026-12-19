import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./web-auth.ts");
}

function authorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

test("enables password authentication only for a non-empty configured password", async (t) => {
  const previousPassword = process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_PASSWORD;
  t.after(() => {
    if (previousPassword === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = previousPassword;
  });
  const { isWebPasswordEnabled } = await loadSubject();
  assert.equal(isWebPasswordEnabled(undefined), false);
  assert.equal(isWebPasswordEnabled(""), false);
  assert.equal(isWebPasswordEnabled("secret"), true);
});

test("accepts only the fixed pi username and configured password", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  assert.equal(isValidBasicAuthorization(authorization("pi", "secret"), "secret"), true);
  assert.equal(isValidBasicAuthorization(authorization("admin", "secret"), "secret"), false);
  assert.equal(isValidBasicAuthorization(authorization("pi", "wrong"), "secret"), false);
});

test("supports UTF-8 passwords and colons in the password", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  const password = "口令:with:colons";
  assert.equal(isValidBasicAuthorization(authorization("pi", password), password), true);
});

test("rejects missing, malformed, and non-canonical authorization values", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  const valid = authorization("pi", "secret");

  assert.equal(isValidBasicAuthorization(null, "secret"), false);
  assert.equal(isValidBasicAuthorization("Bearer token", "secret"), false);
  assert.equal(isValidBasicAuthorization("Basic !!!", "secret"), false);
  assert.equal(isValidBasicAuthorization(`${valid}!`, "secret"), false);
  assert.equal(isValidBasicAuthorization(
    `Basic ${Buffer.from("missing-separator", "utf8").toString("base64")}`,
    "secret",
  ), false);
});

test("does not authenticate when password protection is disabled", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  assert.equal(isValidBasicAuthorization(authorization("pi", ""), ""), false);
  assert.equal(isValidBasicAuthorization(authorization("pi", "secret"), undefined), false);
});

test("creates signed sessions that expire and cannot be altered", async () => {
  const {
    createWebSessionToken,
    isValidWebSessionToken,
    PI_WEB_SESSION_MAX_AGE,
  } = await loadSubject();
  const now = Date.UTC(2026, 8, 7);
  const token = createWebSessionToken("secret", now, "a".repeat(32));

  assert.equal(isValidWebSessionToken(token, "secret", now), true);
  assert.equal(isValidWebSessionToken(token, "wrong", now), false);
  assert.equal(isValidWebSessionToken(`${token.slice(0, -1)}0`, "secret", now), false);
  assert.equal(isValidWebSessionToken(token, "secret", now + PI_WEB_SESSION_MAX_AGE * 1000), false);
});

test("scopes session cookie names by port and scheme without reading process.env.PORT", async (t) => {
  const prevPort = process.env.PORT;
  const prevCookieEnv = process.env.PI_WEB_SESSION_COOKIE_NAME;
  process.env.PORT = "30140";
  delete process.env.PI_WEB_SESSION_COOKIE_NAME;
  t.after(() => {
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
    if (prevCookieEnv === undefined) delete process.env.PI_WEB_SESSION_COOKIE_NAME;
    else process.env.PI_WEB_SESSION_COOKIE_NAME = prevCookieEnv;
  });

  const { getSessionCookieCandidates, resolveSessionCookieName } = await loadSubject();

  assert.equal(resolveSessionCookieName(new Request("http://localhost/")), "pi_web_session");
  assert.equal(
    resolveSessionCookieName(new Request("http://10.0.0.2:30140/", { headers: { Host: "10.0.0.2:30140" } })),
    "pi_web_session_30140",
  );
  assert.equal(
    resolveSessionCookieName(new Request("http://10.0.0.2:30141/", { headers: { Host: "10.0.0.2:30141" } })),
    "pi_web_session_30141",
  );
  assert.equal(
    resolveSessionCookieName(new Request("http://10.0.0.2:30141/", {
      headers: { Host: "10.0.0.2:30441", "x-forwarded-proto": "https" },
    })),
    "pi_web_session_s30441",
  );
  assert.equal(
    resolveSessionCookieName(new Request("https://example.com/", { headers: { Host: "example.com" } })),
    "pi_web_session_s",
  );
  assert.equal(
    resolveSessionCookieName(new Request("http://[::1]:30141/", { headers: { Host: "[::1]:30141" } })),
    "pi_web_session_30141",
  );
  assert.equal(
    resolveSessionCookieName(new Request("http://example.com:80/", { headers: { Host: "example.com:80" } })),
    "pi_web_session",
  );
  assert.equal(
    resolveSessionCookieName(new Request("https://example.com:443/", { headers: { Host: "example.com:443" } })),
    "pi_web_session_s",
  );
  assert.equal(
    resolveSessionCookieName({
      headers: new Headers({
        "x-forwarded-host": "proxy.koxir.com:30442",
        host: "127.0.0.1:30142",
        "x-forwarded-proto": "https",
      }),
    }),
    "pi_web_session_s30442",
  );
  assert.equal(
    resolveSessionCookieName({
      headers: new Headers({
        host: "10.0.0.2",
        "x-forwarded-port": "30142",
      }),
    }),
    "pi_web_session_30142",
  );
  assert.equal(
    resolveSessionCookieName(new Request("http://10.0.0.2:30141/"), "custom_awp_cookie"),
    "custom_awp_cookie",
  );
  assert.deepEqual(
    getSessionCookieCandidates(
      { headers: new Headers({ host: "10.0.0.2:30441" }) },
      { includeSecureVariant: true },
    ),
    ["pi_web_session_30441", "pi_web_session_s30441", "pi_web_session"],
  );
});

test("suppresses WWW-Authenticate Basic challenge for browser requests and keeps it for non-browser CLI", async () => {
  const {
    buildUnauthorizedHeaders,
    PI_WEB_BASIC_AUTH_CHALLENGE,
    shouldSendBasicAuthChallenge,
  } = await loadSubject();

  const browserRequests = [
    new Request("http://localhost/api/sessions", { headers: { "Sec-Fetch-Mode": "cors" } }),
    new Request("http://localhost/api/sessions", { headers: { "Sec-Fetch-Site": "same-origin" } }),
    new Request("http://localhost/api/sessions", { headers: { "Sec-Fetch-Dest": "empty" } }),
    new Request("http://localhost/api/sessions", { headers: { Origin: "http://10.0.0.2:30140" } }),
    new Request("http://localhost/api/sessions", { headers: { Referer: "http://10.0.0.2:30140/" } }),
    new Request("http://localhost/api/events/multiplex", { headers: { Accept: "text/event-stream" } }),
    new Request("http://localhost/api/sessions", {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    }),
  ];

  for (const req of browserRequests) {
    assert.equal(shouldSendBasicAuthChallenge(req), false);
    const headers = buildUnauthorizedHeaders(req, { "Cache-Control": "no-store" });
    assert.equal("WWW-Authenticate" in headers, false);
    assert.equal(headers["Cache-Control"], "no-store");
  }

  const cliReq = new Request("http://localhost/api/sessions", { headers: { "User-Agent": "curl/8.5.0" } });
  assert.equal(shouldSendBasicAuthChallenge(cliReq), true);
  assert.deepEqual(buildUnauthorizedHeaders(cliReq), {
    "Cache-Control": "no-store",
    "WWW-Authenticate": PI_WEB_BASIC_AUTH_CHALLENGE,
  });
});
