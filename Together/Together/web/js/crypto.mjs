// Everything people say or share is encrypted here, in the browser, with a key
// made from the room code (and password, if there is one). The server gets:
//   room - a fingerprint of the code, so it can match people up
//   auth - proof that you know the code and password
// It cannot turn either of them back into the code or the key.

const te = new TextEncoder();
const td = new TextDecoder();
const ROUNDS = 210_000;
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
export const CODE_LENGTH = 10;

export const secure = () => !!globalThis.crypto?.subtle;

export const b64 = (buf) => {
  let s = '';
  const a = new Uint8Array(buf);
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function newCode() {
  let out = '';
  while (out.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && out.length < CODE_LENGTH) out += ALPHABET[b % 31]; // 248 = 31 * 8, keeps it unbiased
    }
  }
  return out;
}

/** Forgiving: ignores spaces, dashes, case, and anything that is never in a code. */
export const cleanCode = (s) => [...String(s).toUpperCase()].filter((c) => ALPHABET.includes(c)).join('').slice(0, CODE_LENGTH);
export const prettyCode = (c) => (c.length > 5 ? `${c.slice(0, 5)}-${c.slice(5)}` : c);

async function stretch(text, salt) {
  const k = await crypto.subtle.importKey('raw', te.encode(text), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-512', salt: te.encode(salt), iterations: ROUNDS }, k, 512));
}

/** code + password -> { room, secret }. `secret` holds the login proof and the key. */
export async function derive(code, password = '') {
  const [id, key] = await Promise.all([
    stretch(code, 'together/room/v1'),
    stretch(`${code}\n${password.normalize('NFKC')}`, 'together/key/v1'),
  ]);
  return { room: b64(id.subarray(0, 24)), secret: b64(key) };
}

export class Box {
  static async open(secret) {
    const raw = unb64(secret);
    const box = new Box();
    box.auth = b64(raw.subarray(32));
    box.key = await crypto.subtle.importKey('raw', raw.subarray(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return box;
  }

  /** `label` ties a message to its type and sender, so it cannot be passed off as another. */
  async seal(label, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(label) }, this.key, te.encode(JSON.stringify(value)));
    const out = new Uint8Array(12 + ct.byteLength);
    out.set(iv);
    out.set(new Uint8Array(ct), 12);
    return b64(out);
  }

  /** Returns null for anything that was not written by someone with the key. */
  async unseal(label, text) {
    try {
      const raw = unb64(text);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: te.encode(label) }, this.key, raw.subarray(12));
      return JSON.parse(td.decode(pt));
    } catch { return null; }
  }
}
