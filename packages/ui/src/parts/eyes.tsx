/** Two eyes that watch for you. Everything that is still going on shows them. */
export const Eyes = ({ writing = false }: { writing?: boolean }) => (
  <span className={writing ? 'eyes write' : 'eyes'} aria-hidden="true">
    <i />
    <i />
  </span>
);
