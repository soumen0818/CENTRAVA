// Random, valid Stellar addresses for tests: strkey is base32 (RFC 4648, no padding) of a version
// byte, a 32-byte key and a CRC16-XModem checksum (little-endian). movements.test.ts checks the
// output with @centrava/stellar's addressKind, so a mistake here cannot go unnoticed.
import { randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET.charAt((value << (5 - bits)) & 31);
  return out;
}

function encode(versionByte: number): string {
  const payload = new Uint8Array(35);
  payload[0] = versionByte;
  payload.set(randomBytes(32), 1);
  const checksum = crc16xmodem(payload.subarray(0, 33));
  payload[33] = checksum & 0xff;
  payload[34] = checksum >> 8;
  return base32(payload);
}

/** A random contract address (`C…`). */
export const randomContractAddress = () => encode(2 << 3);

/** A random account address (`G…`). */
export const randomAccountAddress = () => encode(6 << 3);
