import type { Catalog } from '@clawket/inbox';

type Address = { createScriptURL(name: string): string };

let address: Address | undefined;

/** A page opened from a file may not fetch, so the words of a language come as a script. */
async function run(language: string): Promise<void> {
  // The web and desktop pages accept a script address only from a policy. This one names our own files.
  const rules: Address = { createScriptURL: (name) => `lang/${encodeURIComponent(name)}.js` };
  address ??= window.trustedTypes?.createPolicy('clawket-words', rules) ?? rules;
  const script = document.createElement('script');
  script.src = address.createScriptURL(language);
  try {
    await new Promise((done, fail) => {
      script.onload = done;
      script.onerror = () => fail(new Error(`No words for ${language}`));
      document.head.append(script);
    });
  } finally {
    script.remove();
  }
}

async function load(language: string): Promise<Catalog> {
  await run(language);
  const words = window.clawketWords;
  if (words?.language !== language) throw new Error(`No words for ${language}`);
  return words;
}

/** The words of a language, or the English ones when this build does not have it. */
export const loadWords = (language: string): Promise<Catalog> => load(language).catch(() => load('en'));
