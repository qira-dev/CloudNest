import crypto from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * Zero-Trust At-Rest Chunk Encryption (Phase D).
 *
 * Binary Envelope Format (`aes-256-gcm-v1`):
 *   [0..5]   Magic:    "CNENC1" (6 bytes ASCII)
 *   [6]      Version:  0x01     (1 byte)
 *   [7]      Flags:    0x00     (1 byte)
 *   [8..19]  Nonce:    random 12-byte GCM IV
 *   [20..N]  Ciphertext (exact length of plaintext)
 *   [N..N+15] GCM Auth Tag (16 bytes)
 *
 * Total overhead: 36 bytes fixed (20-byte header + 16-byte trailer).
 * Per-chunk 256-bit key is derived via HKDF-SHA256 from the install master key,
 * salted with the random 12-byte nonce and bound via info + GCM AAD to
 * `cloudnest:chunk:v1:<fileId>:<chunkIndex>` so ciphertext can never be
 * swapped across files or chunk indices.
 */

export const CHUNK_ENCRYPTION_ALG = 'aes-256-gcm-v1' as const;
const MAGIC = Buffer.from('CNENC1', 'ascii');
const VERSION = 0x01;
const FLAGS = 0x00;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 2 + NONCE_BYTES; // 20 bytes
export const CHUNK_ENVELOPE_OVERHEAD = HEADER_BYTES + TAG_BYTES; // 36 bytes

function chunkContext(fileId: string, chunkIndex: number): Buffer {
  return Buffer.from(`cloudnest:chunk:v1:${fileId}:${chunkIndex}`, 'utf8');
}

function deriveChunkKey(masterKey: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, nonce, aad, 32));
}

/**
 * Single-pass streaming transform that emits the 20-byte header, streams
 * AES-256-GCM ciphertext with backpressure, and appends the 16-byte auth tag.
 */
export class ChunkEncryptTransform extends Transform {
  private readonly cipher: crypto.CipherGCM;
  private headerSent = false;
  private readonly header: Buffer;

  constructor(masterKey: Buffer, fileId: string, chunkIndex: number) {
    super();
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const aad = chunkContext(fileId, chunkIndex);
    const key = deriveChunkKey(masterKey, nonce, aad);
    this.cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    this.cipher.setAAD(aad);
    this.header = Buffer.concat([MAGIC, Buffer.from([VERSION, FLAGS]), nonce]);
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      if (!this.headerSent) {
        this.push(this.header);
        this.headerSent = true;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as unknown as Uint8Array);
      const encrypted = this.cipher.update(buf);
      if (encrypted.length > 0) this.push(encrypted);
      callback();
    } catch (err) {
      callback(err as Error);
    }
  }

  override _flush(callback: TransformCallback): void {
    try {
      if (!this.headerSent) {
        this.push(this.header);
        this.headerSent = true;
      }
      const finalBytes = this.cipher.final();
      if (finalBytes.length > 0) this.push(finalBytes);
      const tag = this.cipher.getAuthTag();
      if (tag.length !== TAG_BYTES) {
        callback(new Error('unexpected GCM tag length'));
        return;
      }
      this.push(tag);
      callback();
    } catch (err) {
      callback(err as Error);
    }
  }
}

export function createChunkEncryptStream(
  masterKey: Buffer,
  fileId: string,
  chunkIndex: number,
): ChunkEncryptTransform {
  return new ChunkEncryptTransform(masterKey, fileId, chunkIndex);
}

/**
 * Verify and decrypt a full chunk envelope in memory (bounded by DownloadService's
 * 128 MiB MemoryBudget). Throws on any header, AAD, key, or auth-tag mismatch.
 */
export function decryptChunkEnvelope(
  masterKey: Buffer,
  fileId: string,
  chunkIndex: number,
  envelope: Buffer,
): Buffer {
  if (envelope.length < CHUNK_ENVELOPE_OVERHEAD) {
    throw new Error('chunk_envelope_truncated');
  }
  if (!envelope.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('chunk_envelope_bad_magic');
  }
  if (envelope[6] !== VERSION) {
    throw new Error('chunk_envelope_unsupported_version');
  }
  const nonce = envelope.subarray(8, HEADER_BYTES);
  const tag = envelope.subarray(envelope.length - TAG_BYTES);
  const ciphertext = envelope.subarray(HEADER_BYTES, envelope.length - TAG_BYTES);

  const aad = chunkContext(fileId, chunkIndex);
  const key = deriveChunkKey(masterKey, nonce, aad);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
