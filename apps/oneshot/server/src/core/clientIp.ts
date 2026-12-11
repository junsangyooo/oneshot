import { BlockList, isIP } from "node:net";

// Who is really asking, behind Cloudflare → reverse proxy (nginx / Caddy) →
// Docker. Express ("trust proxy" = EXPRESS_TRUST_PROXY) already skips our own
// private hops, so `request.ip` is the address that connected to the reverse
// proxy: a Cloudflare edge for normal traffic, or the caller itself when
// someone goes around Cloudflare. Only in the first case does
// CF-Connecting-IP mean anything — from anywhere else it is just a header a
// client typed, and keying a rate limit on it would hand out unlimited buckets.

/** Private hops we own (loopback, Docker bridge, LAN). Never `true`: that
 * would let any client pick its own address with X-Forwarded-For. */
export const EXPRESS_TRUST_PROXY = "loopback, linklocal, uniquelocal";

// https://www.cloudflare.com/ips/ — changes rarely. Override (replace) with
// TRUSTED_CDN_CIDRS when it does. A stale list only degrades to one bucket per
// Cloudflare edge address, never to a spoofable key.
export const CLOUDFLARE_CIDRS: readonly string[] = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

const stripMapped = (address: string): string =>
  address.toLowerCase().startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;

export const parseCidrList = (raw: string | undefined): string[] | null => {
  const items = (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : null;
};

export type ClientIpResolver = (request: {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}) => string;

export const createClientIpResolver = (cdnCidrs: readonly string[] = CLOUDFLARE_CIDRS): ClientIpResolver => {
  const cdn = new BlockList();
  for (const cidr of cdnCidrs) {
    const [network, prefix] = cidr.split("/");
    const family = isIP(network ?? "");
    const bits = Number(prefix);
    if (family === 0 || !Number.isInteger(bits)) {
      continue;
    }
    cdn.addSubnet(network!, bits, family === 6 ? "ipv6" : "ipv4");
  }
  const fromCdn = (address: string): boolean => {
    const family = isIP(address);
    return family !== 0 && cdn.check(address, family === 6 ? "ipv6" : "ipv4");
  };

  return (request) => {
    const peer = stripMapped(request.ip ?? "");
    if (fromCdn(peer)) {
      const header = request.headers["cf-connecting-ip"];
      const claimed = stripMapped((Array.isArray(header) ? header[0] : header)?.trim() ?? "");
      if (isIP(claimed) !== 0) {
        return claimed;
      }
    }
    return peer;
  };
};
