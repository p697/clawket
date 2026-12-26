/** The 3.x registry contains only real connections. A linked Agent has a separate entitlement id. */
export const isLinkSlot = (id: string) => /^link:l[a-f0-9]{16}\/[a-z][a-z0-9-]{0,39}$/.test(id);
