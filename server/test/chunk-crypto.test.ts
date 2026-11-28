import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
  CHUNK_ENVELOPE_OVERHEAD,
  createChunkEncryptStream,
  decryptChunkEnvelope,
} from '../src/uploads/chunk-crypto.js';

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) {
    parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as unknown as Uint8Array));
  }
  return Buffer.concat(parts);
}

test('streaming AES-256-GCM chunk envelope round-trips exact bytes and hides plaintext', async () => {
  const masterKey = crypto.randomBytes(32);
  const plaintext = Buffer.from('CloudNest zero-trust secret payload '.repeat(500), 'utf8');
  const enc = createChunkEncryptStream(masterKey, 'file-123', 0);
  const envelope = await streamToBuffer(Readable.from([plaintext.subarray(0, 100), plaintext.subarray(100)]).pipe(enc));

  assert.equal(envelope.length, plaintext.length + CHUNK_ENVELOPE_OVERHEAD);
  assert.equal(envelope.includes(Buffer.from('zero-trust secret')), false, 'ciphertext must not contain plaintext');

  const decrypted = decryptChunkEnvelope(masterKey, 'file-123', 0, envelope);
  assert.ok(decrypted.equals(plaintext));
});

test('tampered ciphertext, wrong AAD context, or wrong key fails authentication', async () => {
  const masterKey = crypto.randomBytes(32);
  const otherKey = crypto.randomBytes(32);
  const plaintext = crypto.randomBytes(4096);
  const envelope = await streamToBuffer(Readable.from([plaintext]).pipe(createChunkEncryptStream(masterKey, 'file-abc', 2)));

  // 1-bit tamper in ciphertext
  const tampered = Buffer.from(envelope);
  tampered[25] = (tampered[25] ?? 0) ^ 0x01;
  assert.throws(() => decryptChunkEnvelope(masterKey, 'file-abc', 2, tampered));

  // swapped fileId or chunkIndex (AAD mismatch)
  assert.throws(() => decryptChunkEnvelope(masterKey, 'file-xyz', 2, envelope));
  assert.throws(() => decryptChunkEnvelope(masterKey, 'file-abc', 3, envelope));

  // wrong master key
  assert.throws(() => decryptChunkEnvelope(otherKey, 'file-abc', 2, envelope));
});
