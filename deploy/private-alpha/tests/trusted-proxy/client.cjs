"use strict";
const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const { networkInterfaces } = require("node:os");
const scenario = process.argv[2];
const ca = Buffer.from(process.env.HOI4_PROXY_TEST_CA || "", "base64");
assert(ca.length > 0, "Fixture Caddy CA must be supplied explicitly");
const ownAddresses = Object.values(networkInterfaces())
  .flat()
  .filter(Boolean)
  .map((entry) => entry.address);
const basic = `Basic ${Buffer.from("fixture:fixture-password").toString("base64")}`;
function send(
  path,
  { direct = false, headers = {}, method = "GET", data } = {},
) {
  return new Promise((resolve, reject) => {
    const body = data === undefined ? undefined : JSON.stringify(data);
    const req = (direct ? http : https).request(
      {
        hostname: direct ? "backend" : "edge",
        port: direct ? 3001 : 4443,
        path,
        method,
        timeout: 5000,
        // Trust only this isolated Caddy's public CA; keep hostname/chain checks.
        ca,
        servername: "localhost",
        headers: {
          Host: "localhost:4443",
          Authorization: basic,
          ...(body
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }
            : {}),
          ...headers,
        },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => {
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            /* HTML expected for frontend */
          }
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
            json,
          });
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("Fixture request timed out")),
    );
    req.on("error", reject);
    req.end(body);
  });
}
async function identity() {
  const response = await send("/api/identity", {
    headers: {
      "X-Forwarded-For": "203.0.113.77, 192.0.2.88",
      "X-Real-IP": "192.0.2.99",
      Forwarded: "for=192.0.2.99;proto=http",
      "X-Forwarded-Proto": "http",
    },
  });
  assert.equal(response.status, 200);
  assert(
    ownAddresses.includes(response.json.ip),
    "Caddy must report the actual client connection",
  );
  assert.equal(response.json.protocol, "https");
  const frontend = await send("/");
  assert.equal(frontend.status, 200);
  assert(frontend.text.includes("PROXY_FRONTEND_FIXTURE"));
}
async function main() {
  await identity();
  if (scenario === "first-bucket") {
    for (let index = 0; index < 60; index++)
      assert.equal((await send("/api/share/test")).status, 200);
    assert.equal((await send("/api/share/test")).status, 429);
  } else if (scenario === "second-bucket") {
    assert.equal((await send("/api/share/test")).status, 200);
    const direct = await send("/api/identity", {
      direct: true,
      headers: { "X-Forwarded-For": "203.0.113.77" },
    });
    assert(
      ownAddresses.includes(direct.json.ip),
      "Untrusted sibling must not supply an IP identity",
    );
    assert.equal(direct.json.protocol, "http");
    // The successful proxied request above already used one token for this IP.
    // Direct access must share that identity, not create a fresh 60-request bucket.
    for (let index = 0; index < 59; index++)
      assert.equal(
        (
          await send("/api/share/test", {
            direct: true,
            headers: {
              "X-Forwarded-For": `198.51.100.${index}`,
              "X-Real-IP": `192.0.2.${index}`,
              Forwarded: `for=192.0.2.${index}`,
            },
          })
        ).status,
        200,
      );
    assert.equal((await send("/api/share/test", { direct: true })).status, 429);
  } else if (scenario === "auth") {
    assert.equal(
      (
        await send("/api/identity", {
          headers: { Authorization: "Basic invalid" },
        })
      ).status,
      401,
    );
    const bootstrap = await send("/api/auth/csrf");
    assert.equal(bootstrap.status, 200);
    assert(
      bootstrap.headers["set-cookie"].some((value) =>
        /; Secure(?:;|$)/.test(value),
      ),
    );
    const csrf = bootstrap.json.csrfToken;
    assert.equal(typeof csrf, "string");
    const login = await send("/api/auth/login", {
      method: "POST",
      headers: {
        Origin: "https://localhost:4443",
        Cookie: `hoi4_csrf=${csrf}`,
        "X-CSRF-Token": csrf,
      },
      data: { email: "fixture@example.invalid", password: "fixture-password" },
    });
    assert.equal(login.status, 200);
    assert(
      login.headers["set-cookie"].some(
        (value) => /hoi4_session=/.test(value) && /; Secure(?:;|$)/.test(value),
      ),
    );
    const session = `hoi4_csrf=${csrf}; hoi4_session=${"u".repeat(43)}`;
    assert.equal((await send("/api/analyze", { method: "POST" })).status, 401);
    assert.equal(
      (
        await send("/api/analyze", {
          method: "POST",
          headers: { Cookie: session },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await send("/api/analyze", {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: "https://localhost:4443",
            "X-CSRF-Token": csrf,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await send("/api/analyze", {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: "https://attacker.example.invalid",
            "X-CSRF-Token": csrf,
          },
        })
      ).status,
      403,
    );
  }
  console.log(`PASS isolated proxy ${scenario}`);
}
main().catch((error) => {
  console.error(`FAIL isolated proxy ${scenario}: ${error.message}`);
  process.exitCode = 1;
});
