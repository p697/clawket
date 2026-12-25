import { isPrivateAddress } from '@clawket/link';
import { system, windowsProgram, type System } from './system';

/** Tunnels and the networks of virtual machines and containers: a phone in the same room cannot reach them. */
const VIRTUAL: Partial<Record<NodeJS.Platform, RegExp>> = {
  darwin: /^(?:utun|ipsec|ppp|bridge|vmnet|vmenet|vnic|feth|awdl|llw|anpi|ap|gif|stf|tun|tap)\d*$/,
  linux: /^(?:docker|podman|br-|veth|virbr|vmnet|vboxnet|vnet|lxc|lxd|cni|flannel|cali|cilium|tun|tap|wg|zt|ppp)/,
  win32: /vEthernet|Hyper-V|WSL|VirtualBox|VMware|Docker|TAP-|Wintun|WireGuard|OpenVPN|ZeroTier|Loopback|Bluetooth/i,
};
/** Of those, the ones that never stand in for the real network, even when everything goes through them. */
const TUNNEL = /^(?:utun|ipsec|ppp|tun|tap|wg|zt|feth)|TAP-|Wintun|WireGuard|OpenVPN|ZeroTier/i;

const isTailscale = (address: string): boolean => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);
const isSelfMade = (address: string): boolean => address.startsWith('169.254.');

/** The interface, or its address, that leads to the internet. */
async function defaultRoute(sys: System): Promise<string | undefined> {
  if (sys.platform === 'darwin') return /interface: (\S+)/.exec((await sys.run('/sbin/route', ['-n', 'get', 'default'])) ?? '')?.[1];
  if (sys.platform === 'win32') {
    const rows = (await sys.run(windowsProgram(sys, 'ROUTE.EXE'), ['print', '-4', '0.0.0.0'])) ?? '';
    // Only the rows of numbers are the same in every language: network, mask, gateway, interface, metric.
    const routes = [...rows.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+\S+\s+([\d.]+)\s+(\d+)/gm)];
    return routes.sort((a, b) => Number(a[2]) - Number(b[2]))[0]?.[1];
  }
  // Interface, destination, gateway, flags, use counts, metric, mask.
  const rows = (sys.read('/proc/net/route') ?? '').split('\n').map((row) => row.split('\t'));
  const routes = rows.filter((row) => row[1] === '00000000' && row[7] === '00000000');
  return routes.sort((a, b) => Number(a[6]) - Number(b[6]))[0]?.[0];
}

/**
 * The private IPv4 addresses other devices may reach this computer at, the likeliest first: the interface that
 * leads to the internet, the other real ones, then Tailscale.
 */
export async function lanAddresses(sys: System = system): Promise<string[]> {
  const route = await defaultRoute(sys);
  const found = Object.entries(sys.networks()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter(({ family, internal, address }) => family === 'IPv4' && !internal && isPrivateAddress(address) && !isSelfMade(address))
      .map(({ address }) => ({ name, address, leads: (name === route || address === route) && !TUNNEL.test(name) })),
  );
  const rank = ({ name, address, leads }: (typeof found)[number]): number => {
    if (isTailscale(address)) return 2;
    if (leads) return 0;
    return VIRTUAL[sys.platform]?.test(name) ? NaN : 1;
  };
  const ranked = found.map((one) => ({ ...one, rank: rank(one) })).filter((one) => !Number.isNaN(one.rank));
  return [...new Set(ranked.sort((a, b) => a.rank - b.rank).map(({ address }) => address))];
}
