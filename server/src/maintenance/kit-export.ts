import crypto from 'node:crypto';

/**
 * Password-protected Encryption Recovery Kit (v1).
 *
 * Wraps the 32-byte CloudNest master key using scrypt + AES-256-GCM so an owner
 * can safely export, verify, and later restore their encryption key in case of
 * disk failure or server migration. The plaintext master key is never exposed
 * in logs or API status responses — only its non-reversible SHA-256 fingerprint.
 */

export interface RecoveryKitV1 {
  format: 'cloudnest-recovery-kit';
  version: 1;
  createdAt: string;
  appVersion: string;
  keyFingerprint: string;
  kdf: {
    algorithm: 'scrypt';
    N: number;
    r: number;
    p: number;
    saltB64: string;
  };
  cipher: {
    algorithm: 'aes-256-gcm';
    ivB64: string;
    tagB64: string;
    ciphertextB64: string;
  };
}

const SCRYPT_N = 65536;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const MIN_PASSPHRASE_LENGTH = 12;

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** Short non-reversible fingerprint (first 16 hex chars of SHA-256) for UI display & matching. */
export function masterKeyFingerprint(masterKey: Buffer): string {
  return crypto.createHash('sha256').update(masterKey).digest('hex').slice(0, 16);
}

/** Wrap the 32-byte master key into a portable encrypted Recovery Kit JSON object. */
export function exportRecoveryKit(
  masterKey: Buffer,
  passphrase: string,
  appVersion: string,
): RecoveryKitV1 {
  if (masterKey.length !== 32) {
    throw new Error('masterKey must be exactly 32 bytes');
  }
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters long`);
  }

  const salt = crypto.randomBytes(32);
  const derivedKey = crypto.scryptSync(passphrase, salt, 32, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
  cipher.setAAD(Buffer.from('cloudnest-recovery-kit:v1', 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(masterKey), cipher.final()]);
  const tag = cipher.getAuthTag();

  derivedKey.fill(0);

  return {
    format: 'cloudnest-recovery-kit',
    version: 1,
    createdAt: new Date().toISOString(),
    appVersion,
    keyFingerprint: masterKeyFingerprint(masterKey),
    kdf: {
      algorithm: 'scrypt',
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      saltB64: salt.toString('base64'),
    },
    cipher: {
      algorithm: 'aes-256-gcm',
      ivB64: iv.toString('base64'),
      tagB64: tag.toString('base64'),
      ciphertextB64: ciphertext.toString('base64'),
    },
  };
}

/** Unwrap and return the 32-byte master key from a Recovery Kit JSON object. Throws on wrong passphrase or tampered kit. */
export function unwrapRecoveryKit(kit: unknown, passphrase: string): Buffer {
  if (!kit || typeof kit !== 'object') {
    throw new Error('Invalid recovery kit format');
  }
  const k = kit as Partial<RecoveryKitV1>;
  if (k.format !== 'cloudnest-recovery-kit' || k.version !== 1) {
    throw new Error('Unsupported recovery kit format or version');
  }
  if (!k.kdf || k.kdf.algorithm !== 'scrypt' || !k.cipher || k.cipher.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported recovery kit cryptographic parameters');
  }
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('Passphrase is required');
  }

  if (
    typeof k.kdf.saltB64 !== 'string' ||
    typeof k.cipher.ivB64 !== 'string' ||
    typeof k.cipher.tagB64 !== 'string' ||
    typeof k.cipher.ciphertextB64 !== 'string'
  ) {
    throw new Error('Corrupted recovery kit encoding');
  }
  const { N, r, p } = k.kdf;
  if (
    !isPowerOfTwo(N) || N < 16384 || N > 131072 ||
    !Number.isInteger(r) || r < 8 || r > 16 ||
    !Number.isInteger(p) || p < 1 || p > 4
  ) {
    throw new Error('Recovery kit KDF parameters out of safe bounds');
  }

  const salt = Buffer.from(k.kdf.saltB64, 'base64');
  const iv = Buffer.from(k.cipher.ivB64, 'base64');
  const tag = Buffer.from(k.cipher.tagB64, 'base64');
  const ciphertext = Buffer.from(k.cipher.ciphertextB64, 'base64');

  if (salt.length < 16 || iv.length !== 12 || tag.length !== 16 || ciphertext.length !== 32) {
    throw new Error('Corrupted recovery kit payload');
  }

  const derivedKey = crypto.scryptSync(passphrase, salt, 32, {
    N,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  });

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
    decipher.setAAD(Buffer.from('cloudnest-recovery-kit:v1', 'utf8'));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plain.length !== 32) {
      throw new Error('Recovered key length mismatch');
    }
    const fp = masterKeyFingerprint(plain);
    if (k.keyFingerprint && fp !== k.keyFingerprint) {
      throw new Error('Key fingerprint mismatch');
    }
    return plain;
  } finally {
    derivedKey.fill(0);
  }
}

/** Verify a Recovery Kit against the currently active server masterKey without exposing key bytes. */
export function verifyRecoveryKit(
  kit: unknown,
  passphrase: string,
  activeMasterKey: Buffer,
): { valid: boolean; matchesActiveKey: boolean; keyFingerprint: string | null; reason?: string } {
  try {
    const recovered = unwrapRecoveryKit(kit, passphrase);
    const fp = masterKeyFingerprint(recovered);
    const matches = crypto.timingSafeEqual(recovered, activeMasterKey);
    recovered.fill(0);
    return { valid: true, matchesActiveKey: matches, keyFingerprint: fp };
  } catch (err) {
    return {
      valid: false,
      matchesActiveKey: false,
      keyFingerprint: null,
      reason: err instanceof Error ? err.message : 'Verification failed',
    };
  }
}
