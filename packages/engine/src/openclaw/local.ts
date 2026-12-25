import { getOpenClawMediaDir, getOpenClawStateDir, readOpenClawInfo, resolveGatewayAuth, resolveGatewayUrl } from '@clawket/bridge-runtime/engine';

/** How to reach the Gateway of this computer. */
export interface Gateway {
  url: string;
  auth: { token?: string; password?: string };
  /** With TLS: SHA-256 of the one certificate it may have. Null when that is not known, and then nobody connects. */
  certificate?: string | null;
}

/** What is known about OpenClaw from the files of this computer. Read again each time, because the user may change it. */
export interface Local {
  /** Undefined: OpenClaw has never been set up here. */
  gateway(): Gateway | undefined;
  /** Where the Gateway puts the files that people send it. */
  readonly media: string;
  /** Where it keeps its conversations. */
  readonly state: string;
}

/** The same rules as those of `clawket pair`. */
export const here: Local = {
  gateway() {
    const info = readOpenClawInfo();
    if (!info.configFound) return undefined;
    const { password, token } = resolveGatewayAuth();
    return {
      // Without an argument it is always a loopback address.
      url: resolveGatewayUrl(),
      auth: token ? { token } : password ? { password } : {},
      ...(info.gatewayTlsEnabled ? { certificate: info.gatewayTlsFingerprint ?? null } : {}),
    };
  },
  get media() {
    return getOpenClawMediaDir();
  },
  get state() {
    return getOpenClawStateDir();
  },
};
