/** Only deliberately user-facing errors may cross the authenticated Bridge boundary. */
export class DshFault extends Error {
  constructor(message: string) { super(message); this.name = 'DshFault'; }
}
