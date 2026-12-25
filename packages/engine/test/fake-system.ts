import type { NetworkInterfaceInfo } from 'node:os';
import type { RunOptions, System } from '../src/platform/system';

interface Call {
  program: string;
  args: readonly string[];
  options: RunOptions;
}
interface Fake {
  env?: NodeJS.ProcessEnv;
  hostname?: string;
  files?: Record<string, string>;
  links?: Record<string, string>;
  /** Interface and IPv4 address. */
  networks?: Record<string, string>;
  /** What each program prints, or the code it fails with. One that is not listed is not installed. */
  programs?: Record<string, string | number | ((args: readonly string[]) => string | undefined)>;
}

/** A computer that exists only in a test. Programs it does not have behave as missing ones do. */
export function fakeSystem(platform: NodeJS.Platform, fake: Fake = {}): System & { calls: Call[] } {
  const calls: Call[] = [];
  const network = (address: string): NetworkInterfaceInfo => ({
    address, family: 'IPv4', internal: address.startsWith('127.'), netmask: '255.255.255.0', mac: '02:00:00:00:00:00', cidr: `${address}/24`,
  });
  return {
    calls,
    platform,
    env: fake.env ?? {},
    home: '/home/someone',
    hostname: fake.hostname ?? '',
    networks: () => Object.fromEntries(Object.entries(fake.networks ?? {}).map(([name, address]) => [name, [network(address)]])),
    read: (path) => fake.files?.[path],
    readLink: (path) => fake.links?.[path],
    run: async (program, args, options = {}) => {
      calls.push({ program, args, options });
      const answer = fake.programs?.[program];
      if (typeof answer === 'number') return undefined;
      return typeof answer === 'function' ? answer(args) : answer;
    },
    launch: async (program, args, options = {}) => {
      calls.push({ program, args, options });
      const answer = fake.programs?.[program];
      return typeof answer === 'number' || answer === undefined ? answer : 0;
    },
  };
}
