import { createPublicKey, randomBytes, generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const keys = new URL(".eventops/", root);
await mkdir(keys, { recursive: true, mode: 0o700 });
await chmod(keys, 0o700);
const privatePath = new URL("jwt-private.pem", keys);
const publicPath = new URL("jwt-public.pem", keys);
const privateKey = await readFile(privatePath, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (!privateKey) {
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await writeFile(privatePath, keys.privateKey, { flag: "wx", mode: 0o644 });
  await writeFile(publicPath, keys.publicKey, { flag: "wx", mode: 0o644 });
} else {
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  await writeFile(publicPath, publicKey, { mode: 0o644 });
}
const envPath = new URL(".env", root);
let env = await readFile(envPath, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return "";
});
for (const key of ["EVENTOPS_INTERNAL_TOKEN", "RABBITMQ_PASSWORD"]) {
  const value = env.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();
  if (!value) {
    env = env.replace(new RegExp(`^${key}=.*\n?`, "m"), "");
    env = `${env.trimEnd()}\n${key}=${randomBytes(32).toString("base64url")}\n`;
  }
}
await writeFile(envPath, env.trimStart(), { mode: 0o600 });
await chmod(envPath, 0o600);
console.log("Local EventOps keys and service credentials are ready.");
