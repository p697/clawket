import { isPrivateAddress } from '@clawket/link';
import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { lanAddresses } from './net';
import { system } from './system';

const mac = (route: string, networks: Record<string, string>) =>
  fakeSystem('darwin', { networks, programs: { '/sbin/route': `   route to: default\n  gateway: 192.168.1.1\n  interface: ${route}\n      flags: <UP,GATEWAY>\n` } });
const linux = (rows: string[], networks: Record<string, string>) =>
  fakeSystem('linux', { networks, files: { '/proc/net/route': ['Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU', ...rows].join('\n') } });
const row = (name: string, destination: string, metric: number) => [name, destination, '0101A8C0', '0003', '0', '0', metric, '00000000', '0'].join('\t');
/** As a German Windows prints it, with two default routes. */
const windows = (networks: Record<string, string>, routes: [string, number][]) =>
  fakeSystem('win32', { networks, programs: { 'C:\\Windows\\System32\\ROUTE.EXE': [
    'Schnittstellenliste', ' 12...02 00 00 00 00 00 ......Ethernet', 'IPv4-Routentabelle', 'Aktive Routen:',
    '     Netzwerkziel    Netzwerkmaske          Gateway    Schnittstelle Metrik',
    ...routes.map(([address, metric]) => `          0.0.0.0          0.0.0.0      192.168.1.1     ${address}     ${metric}`),
  ].join('\r\n') } });

describe('addresses on the local network', () => {
  it('begin with the interface that leads to the internet', async () => {
    expect(await lanAddresses(mac('en7', { lo0: '127.0.0.1', en0: '192.168.1.4', en7: '10.0.0.8' }))).toEqual(['10.0.0.8', '192.168.1.4']);
    expect(await lanAddresses(linux([row('wlan0', '00000000', 600), row('eth0', '00000000', 100), row('eth0', '0001A8C0', 1)], { wlan0: '192.168.1.5', eth0: '192.168.1.4' }))).toEqual(['192.168.1.4', '192.168.1.5']);
    expect(await lanAddresses(windows({ 'WLAN 2': '192.168.1.5', Ethernet: '192.168.1.4' }, [['192.168.1.5', 50], ['192.168.1.4', 25]]))).toEqual(['192.168.1.4', '192.168.1.5']);
  });

  it('leave out virtual adapters and tunnels, but not a virtual switch that carries the real network', async () => {
    const adapters = { 'vEthernet (WSL)': '172.20.0.1', 'VirtualBox Host-Only Network': '192.168.56.1', 'VMware Network Adapter VMnet8': '192.168.80.1' };
    expect(await lanAddresses(windows({ ...adapters, Ethernet: '192.168.1.4' }, [['192.168.1.4', 25]]))).toEqual(['192.168.1.4']);
    expect(await lanAddresses(windows({ ...adapters, 'vEthernet (LAN)': '192.168.1.4' }, [['192.168.1.4', 25]]))).toEqual(['192.168.1.4']);
    expect(await lanAddresses(mac('utun4', { utun4: '10.8.0.2', bridge100: '192.168.64.1', en0: '192.168.1.4' }))).toEqual(['192.168.1.4']);
    expect(await lanAddresses(linux([row('wg0', '00000000', 0)], { wg0: '10.8.0.2', docker0: '172.17.0.1', 'br-1f2e': '172.18.0.1', veth12: '172.19.0.1', br0: '192.168.1.4' }))).toEqual(['192.168.1.4']);
  });

  it('are private ones only, with Tailscale last', async () => {
    const found = await lanAddresses(mac('en0', { en1: '100.101.1.2', utun3: '100.64.0.9', en0: '203.0.113.7', en5: '169.254.3.4', en6: '172.16.9.9', en8: '100.128.0.1' }));
    expect(found).toEqual(['172.16.9.9', '100.101.1.2', '100.64.0.9']);
  });

  it('are still found when the system does not say which interface leads out', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(await lanAddresses(fakeSystem(platform, { networks: { eth0: '192.168.1.4' } })), platform).toEqual(['192.168.1.4']);
      expect(await lanAddresses(fakeSystem(platform)), platform).toEqual([]);
    }
  });

  it('are read from this computer', async () => {
    const found = await lanAddresses(system);
    expect(found.every(isPrivateAddress)).toBe(true);
  });
});
