#!/usr/bin/env node

import { chmod, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, randomBytes, webcrypto } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const outputPath = join(here, "..", ".secrets.generated.json");

function toBase64Url(value) {
  return Buffer.from(value).toString("base64url");
}

async function main() {
  const encryptionKey = randomBytes(32);
  const keyPair = generateKeyPairSync("ed25519");
  const privateKeyDer = keyPair.privateKey.export({
    type: "pkcs8",
    format: "der",
  });
  const publicJwk = keyPair.publicKey.export({ format: "jwk" });

  if (typeof publicJwk.x !== "string") {
    throw new Error("Could not export the Ed25519 public key.");
  }

  const values = {
    CLOUDFLARE_TOKEN_ENCRYPTION_KEY: toBase64Url(encryptionKey),
    GATEWAY_PRIVATE_KEY: toBase64Url(privateKeyDer),
    GATEWAY_PUBLIC_KEY: publicJwk.x,
  };

  // Validate the exact encodings accepted by the Cloudflare Worker before
  // writing any secret material to disk.
  const importedPrivate = await webcrypto.subtle.importKey(
    "pkcs8",
    Buffer.from(values.GATEWAY_PRIVATE_KEY, "base64url"),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const importedPublic = await webcrypto.subtle.importKey(
    "raw",
    Buffer.from(values.GATEWAY_PUBLIC_KEY, "base64url"),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const challenge = randomBytes(32);
  const signature = await webcrypto.subtle.sign(
    { name: "Ed25519" },
    importedPrivate,
    challenge,
  );
  const matches = await webcrypto.subtle.verify(
    { name: "Ed25519" },
    importedPublic,
    signature,
    challenge,
  );
  if (!matches || Buffer.from(values.GATEWAY_PUBLIC_KEY, "base64url").length !== 32) {
    throw new Error("Generated gateway key pair failed its self-check.");
  }

  const contents = JSON.stringify(
    {
      warning: "Secret material. Never commit, upload, or paste this file into chat.",
      generated_at: new Date().toISOString(),
      ...values,
    },
    null,
    2,
  ) + "\n";

  // wx prevents accidental replacement of an existing key set.
  await writeFile(outputPath, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
  await chmod(outputPath, 0o600);
  process.stdout.write(
    "Generated and self-verified Cloudflare control-plane keys:\n" +
    outputPath + "\n\n" +
    "Copy the three values into the matching Cloudflare Worker variables/secrets. " +
    "Do not commit or share the generated file. Delete it after securely storing the values.\n",
  );
}

main().catch((error) => {
  if (error?.code === "EEXIST") {
    process.stderr.write(
      "Refusing to overwrite existing key material: " + outputPath + "\n" +
      "Use the existing values or deliberately remove the file before generating a new key set.\n",
    );
    process.exitCode = 1;
    return;
  }
  process.stderr.write("Key generation failed: " + (error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
});
