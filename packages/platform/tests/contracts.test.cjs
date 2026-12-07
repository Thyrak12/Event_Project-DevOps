const assert = require("node:assert/strict");
const { generateKeyPairSync, randomUUID } = require("node:crypto");
const test = require("node:test");
const jwt = require("jsonwebtoken");
const { domainEvent, domainSchema, issuer, signToken, verifyToken } = require("../dist");

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

test("separates access and refresh credentials", () => {
  const user = randomUUID();
  const access = signToken(privateKey, user, "access");
  const refresh = signToken(privateKey, user, "refresh", randomUUID());
  assert.equal(verifyToken(access, publicKey, "access").sub, user);
  assert.equal(verifyToken(refresh, publicKey, "refresh").sub, user);
  assert.throws(() => verifyToken(refresh, publicKey, "access"), { status: 401 });
  assert.throws(() => verifyToken(access, publicKey, "refresh"), { status: 401 });
  assert.throws(() => verifyToken(access.slice(0, -3) + "xyz", publicKey, "access"), { status: 401 });
});

test("validates expiration and audience", () => {
  const make = (audience, expiresIn) => jwt.sign({ purpose: "access" }, privateKey, {
    subject: randomUUID(), algorithm: "RS256", issuer, audience, expiresIn,
  });
  assert.throws(() => verifyToken(make("eventops-access", -1), publicKey, "access"), { status: 401 });
  assert.throws(() => verifyToken(make("unrelated-app", 60), publicKey, "access"), { status: 401 });
});

test("validates published domain envelopes", () => {
  const event = domainEvent("task.assigned", randomUUID(), randomUUID(), "http-request", {
    taskId: randomUUID(), assigneeId: randomUUID(), title: "Prepare the room",
  });
  assert.deepEqual(domainSchema.parse(event), event);
  assert.equal(domainSchema.safeParse({ ...event, version: 2 }).success, false);
  assert.equal(domainSchema.safeParse({ ...event, id: "invalid" }).success, false);
});
