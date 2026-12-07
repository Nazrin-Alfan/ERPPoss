import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  encryptVaultData,
  decryptVaultData,
  initVault,
  setVaultSecret,
  getVaultSecret,
  listVaultSecrets,
  deleteVaultSecret,
  changeVaultPassword,
} from '../vault.mjs';

describe('Local Encrypted Security Vault', () => {
  let tempDir;
  let vaultPath;
  const masterPassword = 'SuperSecretMasterPassword!2026';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaypos-vault-'));
    vaultPath = path.join(tempDir, 'midtrans.vault');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('encrypts and decrypts secrets roundtrip using AES-256-GCM + scrypt', () => {
    const payload = {
      MIDTRANS_SERVER_KEY: { value: 'SB-Mid-server-123456', updatedAt: '2026-12-06T10:00:00Z' },
      MIDTRANS_CLIENT_KEY: { value: 'SB-Mid-client-abcdef', updatedAt: '2026-12-06T10:00:00Z' },
    };

    const envelope = encryptVaultData(payload, masterPassword);

    expect(envelope.version).toBe(1);
    expect(envelope.kdf).toBe('scrypt');
    expect(envelope.cipher).toBe('aes-256-gcm');
    expect(envelope.ciphertext).not.toContain('SB-Mid-server-123456');

    const decrypted = decryptVaultData(envelope, masterPassword);
    expect(decrypted).toEqual(payload);
  });

  it('generates unique salt and IV on every encryption', () => {
    const payload = { TEST_KEY: { value: 'same-value', updatedAt: '2026-12-06T10:00:00Z' } };
    const env1 = encryptVaultData(payload, masterPassword);
    const env2 = encryptVaultData(payload, masterPassword);

    expect(env1.salt).not.toBe(env2.salt);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ciphertext).not.toBe(env2.ciphertext);
  });

  it('rejects decryption with an incorrect master password', () => {
    const envelope = encryptVaultData(
      { MIDTRANS_SERVER_KEY: { value: 'secret', updatedAt: '2026-12-06T10:00:00Z' } },
      masterPassword
    );

    expect(() => decryptVaultData(envelope, 'WrongPassword!')).toThrow(/master password|decrypt/i);
  });

  it('rejects tampered ciphertext or authTag', () => {
    const envelope = encryptVaultData(
      { MIDTRANS_SERVER_KEY: { value: 'secret', updatedAt: '2026-12-06T10:00:00Z' } },
      masterPassword
    );

    const tampered = {
      ...envelope,
      ciphertext: envelope.ciphertext.slice(0, -2) + (envelope.ciphertext.endsWith('AA') ? 'BB' : 'AA'),
    };

    expect(() => decryptVaultData(tampered, masterPassword)).toThrow();
  });

  it('supports full file lifecycle: init, set, get, list, delete, and change-password', () => {
    initVault(vaultPath, masterPassword);
    expect(fs.existsSync(vaultPath)).toBe(true);

    setVaultSecret(vaultPath, masterPassword, 'MIDTRANS_MERCHANT_ID', 'G123456789');
    setVaultSecret(vaultPath, masterPassword, 'MIDTRANS_SERVER_KEY', 'Mid-server-xyz');
    setVaultSecret(vaultPath, masterPassword, 'SSH_PRIVATE_KEY', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----');

    expect(getVaultSecret(vaultPath, masterPassword, 'MIDTRANS_MERCHANT_ID')).toBe('G123456789');
    expect(getVaultSecret(vaultPath, masterPassword, 'SSH_PRIVATE_KEY')).toContain('OPENSSH PRIVATE KEY');

    const keys = listVaultSecrets(vaultPath, masterPassword);
    expect(keys.map((k) => k.key).sort()).toEqual([
      'MIDTRANS_MERCHANT_ID',
      'MIDTRANS_SERVER_KEY',
      'SSH_PRIVATE_KEY',
    ]);
    // list must never expose secret values
    expect(JSON.stringify(keys)).not.toContain('Mid-server-xyz');

    const deleted = deleteVaultSecret(vaultPath, masterPassword, 'MIDTRANS_SERVER_KEY');
    expect(deleted).toBe(true);
    expect(() => getVaultSecret(vaultPath, masterPassword, 'MIDTRANS_SERVER_KEY')).toThrow(/not found/i);

    const newPassword = 'NewStrongMasterPassword#2026';
    changeVaultPassword(vaultPath, masterPassword, newPassword);

    expect(() => getVaultSecret(vaultPath, masterPassword, 'MIDTRANS_MERCHANT_ID')).toThrow();
    expect(getVaultSecret(vaultPath, newPassword, 'MIDTRANS_MERCHANT_ID')).toBe('G123456789');
  }, 15000);

  it('prevents overwriting an existing vault on init without force', () => {
    initVault(vaultPath, masterPassword);
    expect(() => initVault(vaultPath, masterPassword)).toThrow(/already exists/i);
  });
});
