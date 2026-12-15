import {validConnectId} from '../domain/pairing';
import {PinnedGateway} from '../native/PinnedGateway';
import {hmacSha256} from './crypto';
import {decodeBase64Url, encodeBase64Url} from './protocol';
import {utf8ToBytes} from './utf8';

/** Rank trusted LAN candidates, without discovering addresses or relaxing certificate checks. */
export async function preferNearby(candidates: string[], id?: string) {
  if (!validConnectId(id) || candidates.length < 2 || !PinnedGateway.localPrefixes) return candidates;
  const prefixes = await PinnedGateway.localPrefixes().catch(() => [] as string[]);
  if (!prefixes.length) return candidates;
  const nearby = candidates.filter(url => {
    const host = new URL(url).hostname;
    return /^\d+\.\d+\.\d+\.\d+$/.test(host) && prefixes.some(prefix => host.startsWith(prefix));
  });
  return [...nearby, ...candidates.filter(url => !nearby.includes(url))];
}

/** Only a domain-separated derivative crosses the tunnel bridge, never the pairing key. */
export function openRoute(handle: string, desktop: string, secret: string) {
  const capability = hmacSha256(decodeBase64Url(secret), utf8ToBytes('Anywhere Connect capability v1'));
  return PinnedGateway.openTunnel(handle, desktop, encodeBase64Url(capability));
}
