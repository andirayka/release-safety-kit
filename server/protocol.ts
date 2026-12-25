// The parts of the Expo Updates v1 protocol this server needs.
// https://docs.expo.dev/technical-specs/expo-updates-1/
import { randomUUID, sign } from 'node:crypto';

/** Reads the strings of a structured-header list: `"a", "b"`. */
export function parseStringList(header: string | undefined): string[] {
  return [...(header ?? '').matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => unescape(m[1]));
}

/** Reads the string members of a structured-header dictionary: `a="1", b="2"`. */
export function parseStringDict(header: string | undefined): Record<string, string> {
  const members = (header ?? '').matchAll(/([a-z*][a-z0-9_.*-]*)="((?:\\.|[^"\\])*)"/g);
  return Object.fromEntries([...members].map((m) => [m[1], unescape(m[2])]));
}

const unescape = (s: string) => s.replace(/\\(["\\])/g, '$1');

/**
 * One manifest or directive as a multipart response. With a private key the exact bytes of the
 * JSON are signed, and the app refuses the part if the signature does not match its certificate.
 */
export function multipart(name: 'manifest' | 'directive', body: object, privateKey?: string) {
  const json = JSON.stringify(body);
  const boundary = `b-${randomUUID()}`;
  const headers = [
    `content-disposition: form-data; name="${name}"`,
    'content-type: application/json',
  ];
  if (privateKey) {
    const signature = sign('RSA-SHA256', Buffer.from(json), privateKey).toString('base64');
    headers.push(`expo-signature: sig="${signature}", keyid="main"`);
  }
  return {
    contentType: `multipart/mixed; boundary=${boundary}`,
    body: `--${boundary}\r\n${headers.join('\r\n')}\r\n\r\n${json}\r\n--${boundary}--\r\n`,
  };
}
