/* Test-only server: real HTTP security/AuthModule, explicit in-memory auth double. */
"use strict";
require("reflect-metadata");
const { Controller, Get, Post, Req } = require("@nestjs/common");
const { Test } = require("@nestjs/testing");
const { AuthModule } = require("./dist/src/auth/auth.module");
const { AuthService } = require("./dist/src/auth/auth.service");
const { SESSION_COOKIE_SECURE } = require("./dist/src/auth/auth.config");
const {
  InvalidSessionError,
  InvalidCredentialsError,
} = require("./dist/src/auth/auth.errors");
const { Public } = require("./dist/src/auth/route-access.decorator");
const { configureHttpSecurity } = require("./dist/src/http-security");
const token = "u".repeat(43);
const user = {
  id: "fixture",
  email: "fixture@example.invalid",
  createdAt: "2026-01-01T00:00:00.000Z",
};
class FixtureController {
  identity(req) {
    return { ip: req.ip, protocol: req.protocol };
  }
  share(req) {
    return this.identity(req);
  }
  protected() {
    return { authenticated: true };
  }
}
Controller("api")(FixtureController);
for (const [name, route] of [
  ["identity", "identity"],
  ["share", "share/:id"],
]) {
  const descriptor = Object.getOwnPropertyDescriptor(
    FixtureController.prototype,
    name,
  );
  Get(route)(FixtureController.prototype, name, descriptor);
  Public()(FixtureController.prototype, name, descriptor);
  Req()(FixtureController.prototype, name, 0);
}
Post("analyze")(
  FixtureController.prototype,
  "protected",
  Object.getOwnPropertyDescriptor(FixtureController.prototype, "protected"),
);
async function main() {
  const module = await Test.createTestingModule({
    imports: [AuthModule],
    controllers: [FixtureController],
  })
    .overrideProvider(AuthService)
    .useValue({
      authenticateSession: (value) =>
        value === token
          ? Promise.resolve(user)
          : Promise.reject(new InvalidSessionError()),
      login: (email, password) =>
        email === user.email && password === "fixture-password"
          ? Promise.resolve({
              user,
              token,
              expiresAt: new Date(Date.now() + 3600000),
            })
          : Promise.reject(new InvalidCredentialsError()),
    })
    .overrideProvider(SESSION_COOKIE_SECURE)
    .useValue(true)
    .compile();
  const app = module.createNestApplication();
  configureHttpSecurity(app);
  app.enableShutdownHooks();
  await app.listen(3001, "0.0.0.0");
}
main().catch(() => {
  console.error("FAIL isolated proxy fixture startup");
  process.exitCode = 1;
});
