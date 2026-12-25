import assert from "node:assert/strict";
import test from "node:test";
import { accessDeniedMessage, accessOrigins, aniscanOrigins, parseConfig, signInPrompts } from "./config.js";

const config = {
  backend: { baseUrl: "https://wl.artloop.ru" },
  whitelist: {
    cabinetUrl: "https://prop.scalpee.ru/",
    sutUrl: "https://sut.scalpee.ru",
    gosutUrl: "wss://gosut.scalpee.ru/ws",
    positionUrl: "https://sut.scalpee.ru/api/v1/trader/positions/",
  },
};

test("parseConfig requires schema 3 cabinet addresses", () => {
  const parsed = parseConfig({
    schemaVersion: 3,
    backend: {
      baseUrl: "https://wl.artloop.ru",
      sessionPath: "/session",
      channelPath: "/channel",
      pulsePath: "/pulse",
      publicKey: "abc",
    },
    whitelist: config.whitelist,
    update: { latestVersion: "2.0.0" },
  });
  assert.equal(parsed.whitelist.cabinetUrl, "https://prop.scalpee.ru/");
  assert.throws(() => parseConfig({ schemaVersion: 2, backend: {}, whitelist: {}, update: {} }));
});

test("position access does not include AniScan", () => {
  const origins = accessOrigins(config);
  assert.deepEqual(origins, [
    "https://wl.artloop.ru/*",
    "https://sut.scalpee.ru/*",
    "https://prop.scalpee.ru/*",
    "https://gosut.scalpee.ru/*",
  ]);
  for (const origin of aniscanOrigins()) assert.equal(origins.includes(origin), false);
});

test("access message names only the services that are missing", () => {
  assert.equal(accessDeniedMessage(), "");
  assert.equal(accessDeniedMessage({ cabinet: true }), "Нужен доступ к кабинету и стенду. Откройте расширение.");
  assert.equal(accessDeniedMessage({ aniscan: true }), "Нужен доступ к AniScan. Откройте расширение.");
  assert.equal(
    accessDeniedMessage({ cabinet: true, aniscan: true }),
    "Нужен доступ к кабинету, стенду и AniScan. Откройте расширение."
  );
});

test("sign-in asks for the missing permission and does not send the user to log in instead", () => {
  const cabinetOnly = signInPrompts({
    permissionGranted: false,
    aniscanPermission: true,
    robotsEnabled: true,
    aniscanOpen: true,
    aniscanUrl: "https://aniscan.ru/",
    cabinetUrl: "https://prop.scalpee.ru/",
    cabinetOpen: false,
    accessError: accessDeniedMessage({ cabinet: true }),
  });
  assert.deepEqual(cabinetOnly, [{ text: "Нужен доступ к кабинету и стенду. Откройте расширение." }]);
});

test("sign-in login links appear only after that service is allowed", () => {
  const lines = signInPrompts({
    permissionGranted: true,
    aniscanPermission: true,
    robotsEnabled: true,
    aniscanOpen: false,
    aniscanUrl: "https://aniscan.ru/",
    cabinetUrl: "https://prop.scalpee.ru/",
    cabinetOpen: false,
    accessError: "",
  });
  assert.deepEqual(lines, [
    { text: "Чтобы видеть позиции, войдите в кабинет.", href: "https://prop.scalpee.ru/" },
    { text: "Чтобы следить за роботами, войдите в AniScan.", href: "https://aniscan.ru/" },
  ]);
});
