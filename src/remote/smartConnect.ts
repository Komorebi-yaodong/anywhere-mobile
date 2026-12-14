import {PinnedGateway} from '../native/PinnedGateway';
import {hmacSha256} from './crypto';
import {decodeBase64Url, encodeBase64Url} from './protocol';
import {utf8ToBytes} from './utf8';

/** Only a domain-separated derivative crosses the tunnel bridge, never the pairing key. */
export function openRoute(handle: string, desktop: string, secret: string) {
  const capability = hmacSha256(decodeBase64Url(secret), utf8ToBytes('Anywhere Connect capability v1'));
  return PinnedGateway.openTunnel(handle, desktop, encodeBase64Url(capability));
}
