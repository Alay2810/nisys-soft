const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const STORE_PATH = path.join(__dirname, "credentials.json");
const KEY = (process.env.CRED_KEY || "")
  .padEnd(32, "0")
  .slice(0, 32);

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(KEY), iv);
  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");
  const tag = cipher.getAuthTag();
  return { encrypted, iv: iv.toString("hex"), tag: tag.toString("hex") };
}

function decrypt(payload) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(KEY),
    Buffer.from(payload.iv, "hex")
  );
  decipher.setAuthTag(Buffer.from(payload.tag, "hex"));
  let decrypted = decipher.update(payload.encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

function loadStore() {
  if (!fs.existsSync(STORE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2));
}

function saveCredential(name, credential) {
  const store = loadStore();
  const payload = encrypt(JSON.stringify(credential));
  store[name] = payload;
  saveStore(store);
}

function getCredential(name) {
  const store = loadStore();
  const payload = store[name];
  if (!payload) return null;
  const raw = decrypt(payload);
  return JSON.parse(raw);
}

function listCredentialNames() {
  const store = loadStore();
  return Object.keys(store);
}

function deleteCredential(name) {
  const store = loadStore();
  if (!Object.prototype.hasOwnProperty.call(store, name)) return false;
  delete store[name];
  saveStore(store);
  return true;
}

module.exports = {
  saveCredential,
  getCredential,
  listCredentialNames,
  deleteCredential,
};
