import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const VAULT_VERSION = 1;
const KDF_ALGO = 'scrypt';
const CIPHER_ALGO = 'aes-256-gcm';
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 32;
const SALT_LENGTH = 32;
const IV_LENGTH = 12;
const DEFAULT_VAULT_FILE = 'midtrans.vault';

function deriveKey(masterPassword, saltBuffer) {
  if (typeof masterPassword !== 'string' || masterPassword.length === 0) {
    throw new Error('Master password must be a non-empty string.');
  }
  return crypto.scryptSync(masterPassword, saltBuffer, KEY_LENGTH, SCRYPT_PARAMS);
}

/**
 * Encrypts a secrets map into an authenticated AES-256-GCM vault envelope.
 */
export function encryptVaultData(secretsMap, masterPassword) {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveKey(masterPassword, salt);

  const cipher = crypto.createCipheriv(CIPHER_ALGO, key, iv);
  const plaintext = Buffer.from(JSON.stringify(secretsMap), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  key.fill(0);

  return {
    version: VAULT_VERSION,
    kdf: KDF_ALGO,
    cipher: CIPHER_ALGO,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

/**
 * Decrypts and verifies an authenticated AES-256-GCM vault envelope.
 */
export function decryptVaultData(envelope, masterPassword) {
  if (!envelope || typeof envelope !== 'object' || envelope.version !== VAULT_VERSION) {
    throw new Error('Invalid or unsupported vault format.');
  }
  if (envelope.kdf !== KDF_ALGO || envelope.cipher !== CIPHER_ALGO) {
    throw new Error('Unsupported vault cryptographic parameters.');
  }

  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const key = deriveKey(masterPassword, salt);

  try {
    const decipher = crypto.createDecipheriv(CIPHER_ALGO, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    throw new Error('Failed to decrypt vault: incorrect master password or corrupted file.');
  } finally {
    key.fill(0);
  }
}

function readEnvelope(vaultPath) {
  if (!fs.existsSync(vaultPath)) {
    throw new Error(`Vault file not found: ${vaultPath}`);
  }
  const raw = fs.readFileSync(vaultPath, 'utf8');
  return JSON.parse(raw);
}

function writeEnvelope(vaultPath, envelope) {
  const dir = path.dirname(vaultPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(vaultPath, JSON.stringify(envelope, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function initVault(vaultPath, masterPassword, { force = false } = {}) {
  if (fs.existsSync(vaultPath) && !force) {
    throw new Error(`Vault already exists at ${vaultPath}.`);
  }
  const envelope = encryptVaultData({}, masterPassword);
  writeEnvelope(vaultPath, envelope);
}

export function setVaultSecret(vaultPath, masterPassword, keyName, value) {
  if (typeof keyName !== 'string' || !keyName.trim()) {
    throw new Error('Secret key name must be a non-empty string.');
  }
  if (typeof value !== 'string') {
    throw new Error('Secret value must be a string.');
  }

  const normalizedKey = keyName.trim();
  const envelope = readEnvelope(vaultPath);
  const secrets = decryptVaultData(envelope, masterPassword);

  secrets[normalizedKey] = {
    value,
    updatedAt: new Date().toISOString(),
  };

  writeEnvelope(vaultPath, encryptVaultData(secrets, masterPassword));
}

export function getVaultSecret(vaultPath, masterPassword, keyName) {
  const envelope = readEnvelope(vaultPath);
  const secrets = decryptVaultData(envelope, masterPassword);
  const entry = secrets[keyName];
  if (!entry) {
    throw new Error(`Secret "${keyName}" not found in vault.`);
  }
  return entry.value;
}

export function listVaultSecrets(vaultPath, masterPassword) {
  const envelope = readEnvelope(vaultPath);
  const secrets = decryptVaultData(envelope, masterPassword);
  return Object.entries(secrets).map(([key, meta]) => ({
    key,
    updatedAt: meta.updatedAt,
  }));
}

export function deleteVaultSecret(vaultPath, masterPassword, keyName) {
  const envelope = readEnvelope(vaultPath);
  const secrets = decryptVaultData(envelope, masterPassword);
  if (!(keyName in secrets)) {
    return false;
  }
  delete secrets[keyName];
  writeEnvelope(vaultPath, encryptVaultData(secrets, masterPassword));
  return true;
}

export function changeVaultPassword(vaultPath, oldPassword, newPassword) {
  const envelope = readEnvelope(vaultPath);
  const secrets = decryptVaultData(envelope, oldPassword);
  writeEnvelope(vaultPath, encryptVaultData(secrets, newPassword));
}

// --- Interactive CLI Helpers ---

function promptLine(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function promptHidden(question) {
  if (!process.stdin.isTTY) {
    return promptLine(question);
  }
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let input = '';
    const onData = (char) => {
      if (char === '\r' || char === '\n' || char === '\u0004') {
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(input);
      } else if (char === '\u0003') {
        stdin.setRawMode(Boolean(wasRaw));
        process.stdout.write('\n');
        process.exit(130);
      } else if (char === '\u007f' || char === '\b') {
        if (input.length > 0) {
          input = input.slice(0, -1);
          process.stdout.write('\b \b');
        }
      } else {
        input += char;
        process.stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function promptNewMasterPassword(label = 'Master Password') {
  const pwd1 = await promptHidden(`${label}: `);
  if (pwd1.length < 8) {
    throw new Error('Master password must be at least 8 characters long.');
  }
  const pwd2 = await promptHidden(`Confirm ${label}: `);
  if (pwd1 !== pwd2) {
    throw new Error('Master passwords do not match.');
  }
  return pwd1;
}

function parseArgs(argv) {
  const args = [];
  let vaultFile = DEFAULT_VAULT_FILE;

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--vault' && argv[i + 1]) {
      vaultFile = argv[i + 1];
      i += 1;
    } else {
      args.push(argv[i]);
    }
  }

  return {
    vaultPath: path.resolve(process.cwd(), vaultFile),
    command: args[0],
    rest: args.slice(1),
  };
}

function printUsage() {
  console.log(`
Relaypos Local Security Vault (AES-256-GCM + scrypt)
Usage: node scripts/vault.mjs [--vault <file>] <command>

Commands:
  init                      Create a new encrypted vault (default: midtrans.vault)
  midtrans-setup            Interactive wizard for Midtrans keys (creates vault if missing)
  set <KEY>                 Store or update a secret (masked input)
  set-file <KEY> <PATH>     Store a multi-line secret from file (e.g., SSH private key)
  get <KEY>                 Decrypt and print a secret
  list                      List stored secret keys and timestamps
  delete <KEY>              Remove a secret from the vault
  change-password           Re-encrypt the vault with a new Master Password
`);
}

async function runCli() {
  const { vaultPath, command, rest } = parseArgs(process.argv.slice(2));

  if (!command || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  if (command === 'init') {
    const pwd = await promptNewMasterPassword();
    initVault(vaultPath, pwd);
    console.log(`Vault initialized at ${vaultPath}`);
    return;
  }

  if (command === 'midtrans-setup') {
    let pwd;
    if (!fs.existsSync(vaultPath)) {
      console.log(`Creating new vault at ${vaultPath}`);
      pwd = await promptNewMasterPassword();
      initVault(vaultPath, pwd);
    } else {
      pwd = await promptHidden('Master Password: ');
      listVaultSecrets(vaultPath, pwd);
    }

    const envInput = (await promptLine('MIDTRANS_ENV (sandbox/production) [sandbox]: ')).trim() || 'sandbox';
    const merchantId = (await promptLine('MIDTRANS_MERCHANT_ID: ')).trim();
    const clientKey = (await promptHidden('MIDTRANS_CLIENT_KEY: ')).trim();
    const serverKey = (await promptHidden('MIDTRANS_SERVER_KEY: ')).trim();

    if (envInput) setVaultSecret(vaultPath, pwd, 'MIDTRANS_ENV', envInput);
    if (merchantId) setVaultSecret(vaultPath, pwd, 'MIDTRANS_MERCHANT_ID', merchantId);
    if (clientKey) setVaultSecret(vaultPath, pwd, 'MIDTRANS_CLIENT_KEY', clientKey);
    if (serverKey) setVaultSecret(vaultPath, pwd, 'MIDTRANS_SERVER_KEY', serverKey);

    console.log('Midtrans credentials encrypted and saved.');
    return;
  }

  if (command === 'set') {
    const keyName = rest[0];
    if (!keyName) throw new Error('Usage: set <KEY>');
    const pwd = await promptHidden('Master Password: ');
    const value = await promptHidden(`Value for ${keyName}: `);
    setVaultSecret(vaultPath, pwd, keyName, value);
    console.log(`Secret "${keyName}" saved.`);
    return;
  }

  if (command === 'set-file') {
    const [keyName, filePath] = rest;
    if (!keyName || !filePath) throw new Error('Usage: set-file <KEY> <PATH>');
    const resolvedFile = path.resolve(process.cwd(), filePath);
    const content = fs.readFileSync(resolvedFile, 'utf8');
    const pwd = await promptHidden('Master Password: ');
    setVaultSecret(vaultPath, pwd, keyName, content);
    console.log(`File secret "${keyName}" saved from ${resolvedFile}.`);
    return;
  }

  if (command === 'get') {
    const keyName = rest[0];
    if (!keyName) throw new Error('Usage: get <KEY>');
    const pwd = await promptHidden('Master Password: ');
    const value = getVaultSecret(vaultPath, pwd, keyName);
    console.log(value);
    return;
  }

  if (command === 'list') {
    const pwd = await promptHidden('Master Password: ');
    const items = listVaultSecrets(vaultPath, pwd);
    if (items.length === 0) {
      console.log('(Vault is empty)');
      return;
    }
    for (const item of items) {
      console.log(`- ${item.key} (updated: ${item.updatedAt})`);
    }
    return;
  }

  if (command === 'delete') {
    const keyName = rest[0];
    if (!keyName) throw new Error('Usage: delete <KEY>');
    const pwd = await promptHidden('Master Password: ');
    const removed = deleteVaultSecret(vaultPath, pwd, keyName);
    console.log(removed ? `Secret "${keyName}" deleted.` : `Secret "${keyName}" not found.`);
    return;
  }

  if (command === 'change-password') {
    const oldPwd = await promptHidden('Current Master Password: ');
    const newPwd = await promptNewMasterPassword('New Master Password');
    changeVaultPassword(vaultPath, oldPwd, newPwd);
    console.log('Master password updated and vault re-encrypted.');
    return;
  }

  printUsage();
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runCli().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
