// What a reply says at its end, per script. Several languages share a table where their phrases do
// not collide. Every phrase here is evidence that somebody waits, so add one only together with an
// example of a finished reply that comes close to it (tests/judge).

export type Script = 'latin' | 'cyrillic' | 'han' | 'kana' | 'hangul' | 'thai' | 'devanagari' | 'arabic';

export interface Rules {
  /** Goodbyes and "anything else?". They hide nothing and ask nothing. */
  closing: RegExp;
  /** "The rest is done", said behind an open question. */
  rest: RegExp;
  /** A question about what the Agent should do. It counts even when something follows it. */
  directed: RegExp;
  /** A question without its mark, at the very end. */
  unmarked: RegExp;
  /** A question whose answer the writer gives next. */
  why: RegExp;
  /** The beginning of an answer. */
  answer: RegExp;
  /** The reader has to do something before it can go on. */
  request: RegExp;
  /** The people the result is for. What they have to do, or cannot do, is not the reader's or the writer's. */
  people: RegExp;
  /** A sentence about a condition or about what is not needed. It asks for nothing. */
  about: RegExp;
  /** "If it cannot continue, …" tells what to do then, not that it happened. */
  condition: RegExp;
  /** The writer says of itself that it cannot go on. */
  stuck: RegExp;
  /** Something cannot go on, without saying whose work that is. It is nobody's here when the sentence names people. */
  halted: RegExp;
  /** What was in the way no longer is. */
  solved: RegExp;
  /** What an official summary says is needed. Shorter than a sentence of a reply. */
  need: RegExp;
}

type Phrases = { [K in keyof Rules]: string };

/** One spelling for what people write in several: apostrophes, the Turkish İ, ё, Arabic vowels and alefs. */
export const sameLetters = (text: string): string => text.normalize('NFC')
  .replace(/[’ʼ]/g, "'")
  .replace(/İ/g, 'I').replace(/ё/g, 'е').replace(/Ё/g, 'Е')
  .replace(/[\u064b-\u0652\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي');

// A phrase between two letters is a part of another word, so none may end with a space: the letter
// behind it would rule the phrase out. `$` and `^` end a phrase as they are.
const START = '(?<![\\p{L}\\p{M}])';
const FINISH = '(?![\\p{L}\\p{M}])';
// Where a request can begin. "Tell me which" asks for something, "the logs tell me which" does not.
const CLAUSE = '(?<=(?:^|[,;:،؛(–—-]\\s*)(?:(?:please|then|and|or|just|so|you|bitte|dann|und|oder|also|et|puis|alors|ou|y|o|luego|entonces|e|poi|allora|então|depois|'
  + 'por favor|per favore|ve|sonra|lütfen|và|rồi|hãy|bạn|vui lòng|пожалуйста|и|а|потом|затем|тогда|просто|будь ласка|і|та|потім|тоді|ثم|من فضلك),?\\s+){0,2})';
/** `…` stands for the rest of a word, `~` for its end and up to 60 more characters, `>` for the start of a clause. */
const expand = (phrases: string) => sameLetters(phrases).replace(/>/g, CLAUSE).replace(/…/g, '\\p{L}*').replace(/~/g, `${FINISH}.{0,60}?`);
const spaced = (phrases: string[]) => new RegExp(`${START}(?:${phrases.map(expand).join('|')})${FINISH}`, 'iu');
const unspaced = (phrases: string[]) => new RegExp(phrases.join('|').normalize('NFC'), 'u');

function table(of: (phrases: string[]) => RegExp, ...languages: Phrases[]): Rules {
  const rules = {} as Record<keyof Rules, RegExp>;
  for (const key of Object.keys(languages[0]!) as (keyof Rules)[]) rules[key] = of(languages.map((language) => language[key]).filter(Boolean));
  return rules;
}

const english: Phrases = {
  closing: "let me know if|(?:feel free|don't hesitate|happy|glad) to|(?:reach out|shout|ping me|just ask) (?:if|any)|(?:is there )?(?:anything|something) else~|"
    + "(?:does|did|do) (?:that|this|it) (?:help|make sense|answer)~|(?:is|was) (?:that|this) (?:clear|helpful)|make sense|any (?:other |further )?(?:questions|thoughts|feedback)\\W*$|"
    + "(?:what|which) (?:would you like|do you want|should (?:i|we))~ next|what's next|if (?:you have|there are) (?:any )?(?:questions|issues|problems)~|i'm here|please~ if (?:you (?:have|see|notice|find|spot) |there(?:'s| is| are) )?(?:any|some|issues?|problems?|questions?|feedback)…|if (?:you (?:have|see|notice|find|spot) |there(?:'s| is| are) )?(?:any|some|issues?|problems?|questions?|feedback)…~ please|(?:hope|glad) (?:this|that|it) help…",
  rest: '(?:everything|all) else|the (?:rest|others?)|otherwise',
  directed: "(?:should|shall|may|could|can) (?:i|we)|(?:do|would) you (?:want|like|prefer)|want me to|would you rather|(?:ok|okay|fine) (?:to|if)|(?:which|what|where|how)~ (?:do you|should i|would you)",
  unmarked: "^(?:so |and |also )*(?:(?:should|shall|may) (?:i|we)|(?:do|would) you (?:want|like|prefer)|(?:can|could) you|which (?:one|of)~ (?:do|would|should))~.*",
  why: '^(?:so |but )*(?:why|how come|what (?:happened|changed|went|caused|was))',
  answer: "^(?:yes|no|because|the answer|it (?:is|was|does|did)|i(?:'ve| have)? (?:kept|removed|deleted|dropped) (?:it|them|that|this)(?!~ (?:for now|until|so far))|i(?:'ve| have)? (?:decided|opted|went with))",
  request: ">(?:tell|show) me (?:which|what|when|where|how|whether|once|to|if i)|let me know (?:which|what|when|where|how|whether|once)|(?:pick|choose|select) (?:one|between|which)|^(?:please |now |so )*(?:pick|choose|select) (?:an?|the|from)|^(?:please )?confirm (?:that|whether|if|which)|"
    + "i(?:'ll)?(?: still| also)? need (?:you|your|to know|the~ from you|a decision)|(?:i'm )?waiting (?:for|on) (?:you|your)|i(?:'ll| will) wait for (?:you|your)|"
    + "please (?:log|sign) in|please (?:approve|confirm|choose|pick|select|decide|send|provide|share|paste|enter|unlock|connect|grant|allow|answer|reply|upload|accept)|"
    + "(?<!^(?:i|we|i've|we've) .{0,90})so (?:that )?i can (?:continue|proceed|finish|go on|carry on)|before i can (?:continue|proceed|finish|start|go on|do)|"
    + "(?:once|after|as soon as) you(?:'ve| have)?~ i(?:'ll| will| can)|up to you|(?:it's |that's |this is |>)your (?:call|decision|choice)\\W*$|>(?:reply|answer) with|>(?:send|give) me (?:the|your|an?)",
  people: "(?:users?(?! (?:table|list|data|ids?|names?))|people|customers?|visitors?|clients?|readers?|guests?|they|anyone)",
  about: "if you (?:need|want|have) to|you asked|^(?:pick|choose|select)~ (?:press|tap|click|save)|(?:don't|doesn't|didn't|do not|does not|no longer|never) need|no need|nothing(?: \\p{L}+)? i need|without (?:asking|having)|asks? (?:for|you|to)|already",
  condition: '^if',
  stuck: "i(?:'m| am| was)? (?:can't|cannot|can not|couldn't|could not|unable to|wasn't able to|not able to) (?:continue|proceed|finish|complete|go (?:on|any)|do this|carry on)~|"
    + "(?:i am|i'm|we're) (?:still )?(?:blocked|stuck)|i (?:still )?(?:don't|do not) have (?:the )?(?:permission|access|rights)|i (?:had|have) to stop(?: here| there)?(?:\\s*[:.,;]| because)",
  halted: "(?:this is|it's|still) (?:still )?(?:blocked|stuck)|(?<!\\bnothing )(?:is|are) blocked\\s*:|no way to (?:continue|proceed|finish)|(?:did not|didn't|could not|couldn't) (?:finish|complete|be (?:finished|completed))~ (?:because|due to)",
  solved: "so i(?!(?:'m| am| was)(?: still| now)? (?:blocked|stuck|waiting|unable|not)| (?:still |only )?(?:stopped|paused|had to|have to|can't|cannot|can not|couldn't|could not|didn't|did not|need|wait))|(?:fixed|solved|resolved|repaired|restored|worked around|unblocked)|(?:now|again) (?:works?|passes|runs?|builds?|succeeds)|(?:works?|passes|runs?|builds?|working|running)(?: \\p{L}+)? (?:now|again)",
  need: "(?:choose|pick|select|confirm|approve|decide|answer|reply|log ?in|sign ?in|provide|share|send|grant|allow|review|tell|clarify|specify|decision|approval|permission|confirmation|choice|input|which|whether)",
};

const german: Phrases = {
  closing: "(?:meld… dich|melden sie sich|sag…~ bescheid|gib~ bescheid|geben sie~ bescheid|sag mir|schreib… mir|frag…)~ (?:wenn|falls|bei)~|(?:wenn|falls|bei)~ (?:meld… dich|melden sie sich|bescheid|frag…|schreib…)~|"
    + "(?:kann|darf) ich~ noch (?:etwas|was)~|(?:brauchst|benötigst|möchtest|brauchen) (?:du|sie)~ noch (?:etwas|was)|sonst noch (?:etwas|was)~|(?:hilft|passt) (?:dir |ihnen )?das~|(?:ist|war) das~ (?:klar|verständlich|hilfreich)|"
    + "(?:noch |weitere )?fragen\\W*$|gern geschehen|(?:bitte|schick… mir|send… mir)~ (?:wenn|falls)~ (?:etwas|was|irgend…|fehler|fragen|probleme|anmerkungen)~|(?:wenn|falls)~ (?:etwas|irgend…|fehler|fragen|probleme|anmerkungen)~ (?:bitte|schick… mir|send… mir)|ich hoffe~ hilft",
  rest: 'ansonsten|der rest|(?:alles|alle) (?:andere|übrige)…|sonst ist',
  directed: '(?:soll|darf|sollte) ich|sollen wir|(?:möchtest|willst|magst) du|(?:möchten|wollen) sie|(?:ist es )?(?:ok|okay|in ordnung),? wenn ich|welche…~ soll…',
  unmarked: '^(?:und |also )*(?:soll ich|sollen wir|darf ich|(?:möchtest|willst|kannst|könntest|magst) du|(?:möchten|wollen|können|könnten) sie|welche…~ soll…).*',
  why: '^(?:warum|wieso|weshalb|was (?:ist|war|hat|hatte))',
  answer: '^(?:ja|nein|weil|die antwort|ich habe (?:sie|ihn|es|das) (?:behalten|gelöscht|entfernt)|ich habe mich (?:für|dafür|dazu|entschieden))',
  request: '>(?:sag|sagt|sage|nenn|nenne|schreib) mir~ (?:welche…|was|wann|wie|ob|wo|dann|sobald)|>(?:sagen|nennen) sie mir~|bitte~ (?:melde dich|melden sie sich)~ an|'
    + 'bitte~ (?:bestätig…|wähl…|entscheid…|schick…|send…|gib|geben|nenn…|erlaub…|genehmig…|gib~ frei|teil…|antwort…|entsperr…)|^(?:bitte )?(?:wähl|wähle|wählen|such|suche|suchen)(?: sie)?~ (?:eine?…|zwischen|aus)|^(?:bestätig|bestätige|bestätigen sie)~ (?:dass|ob|mir)|'
    + 'ich (?:brauche|benötige)~ (?:von dir|von ihnen|deine?…|ihre?…|dass du|dass sie)|(?<!^ich .{0,90})damit ich~ (?:weiter…|fort…|abschließen|fertig…)|bevor ich~ (?:kann|weiter…|abschließ…|fertig…)|'
    + 'ich warte auf (?:dich|sie|deine?…|ihre?…|eine antwort)|du entscheidest|(?:das ist |es ist |>)deine entscheidung\\W*$|(?:das )?liegt (?:bei|an) dir|sobald du~ ich|>(?:schick|schicke|schickt|schicken sie) mir',
  people: '(?:nutzer|benutzer|anwender|kunden?|besucher|leser)…',
  about: '^(?:wähl|wähle|wählen|such|suche)~ (?:drück|klick|tipp)…|du hast~ gefragt|du~ gefragt|nicht (?:mehr )?(?:nötig|notwendig)|(?:brauchst|musst) (?:du )?(?:nicht|nichts|kein…)|brauche(?: \\p{L}+)? (?:nichts|keine…)|bereits',
  condition: '^(?:wenn|falls)',
  stuck: '(?:ich (?:komme|kam)|(?:komme|kam) ich)~ nicht weiter|(?:ich kann|kann ich)~ nicht (?:fortfahren|weitermachen|weiter|abschließen|fertigstellen|beenden)|(?:ich konnte|konnte ich)~ nicht (?:abschließen|fertigstellen|beenden)|ich~ bin (?:hier |derzeit |noch )?blockiert|'
    + '(?:habe|besitze) (?:ich )?(?:hier |dafür )?(?:keine|nicht die) (?:berechtigung…|rechte|zugriff…)|habe~ keinen zugriff|(?:musste ich|ich musste) (?:hier |leider |an dieser stelle )*(?:aufhören|abbrechen|anhalten|stoppen)|(?:hänge|stecke)~ fest',
  halted: 'kann~ nicht (?:fortfahren|weitermachen|weiter|abschließen|fertigstellen|beenden)|konnte~ nicht (?:abschließen|fertigstellen|beenden)|(?:das|es|hier)~ (?:ist|bleibt|sind) (?:hier |derzeit |noch )?blockiert|(?<!nichts )(?:ist|sind) blockiert\\s*:|nicht (?:fertig|abgeschlossen|beendet)…~ (?:weil|da)',
  solved: '(?:behoben|gelöst|repariert|korrigiert)|(?:funktioniert|läuft|klappt|geht|baut)~ (?:jetzt|wieder|nun|durch|inzwischen)|(?:jetzt|inzwischen|nun|wieder)~ (?:funktioniert|läuft|klappt|geht|baut)…',
  need: '(?:wähl|auswähl|bestätig|entscheid|genehmig|freigab|freigeb|anmeld|einlogg|antwort|angeb|angab|auswahl|zustimm|erlaub|erlaubnis|mitteil|klär)…|welche…',
};

const french: Phrases = {
  closing: "n'hésite…~|(?:fais|faites)-moi (?:signe|savoir) (?:si|en cas)~|(?:dis|dites)-(?:le-)?moi si~|(?:préviens|prévenez)-moi si~|si (?:tu|vous|besoin|quelque)~ (?:dis-moi|dites-moi|écri…|fais-moi|faites-moi|demande…|préviens-moi)~|"
    + "(?:puis-je|est-ce que je peux|je peux)~ (?:autre chose|d'autre)|(?:besoin|envie) (?:d'autre chose|d'aide)~|autre chose \\?|(?:as-tu|avez-vous|des)~ questions ?\\?|"
    + "(?:est-ce que )?(?:c'est|ça|cela)~ (?:clair|aide|utile|sens|convient)|j'espère que~|"
    + "(?:envoie|envoyez|partage|partagez|transmets|transmettez|merci|s'il (?:te|vous) plaît)~ (?:si~ (?:quelque chose|jamais|problème…|question…|remarque…|erreur…)|en cas)~|si~ (?:quelque chose|jamais|problème…|question…|remarque…|erreur…)~ (?:envoie|envoyez|partage|partagez|transmets|transmettez|merci)",
  rest: "(?:tout )?le reste|tout est (?:par ailleurs|sinon)|sinon,? tout|les autres",
  directed: "(?:dois|puis|devrais)-je|est-ce que je (?:dois|peux|devrais)|(?:veux|souhaites|préfères|voudrais)-tu|(?:voulez|souhaitez|préférez)-vous|(?:tu veux|vous voulez|tu préfères|vous préférez) que|on (?:garde|supprime|publie)",
  unmarked: "^(?:et |alors )*(?:(?:dois|puis)-je|(?:veux|souhaites|préfères|peux|pourrais)-tu|(?:voulez|souhaitez|préférez|pouvez|pourriez)-vous|quel…~ (?:dois-je|préfères-tu|préférez-vous)).*",
  why: "^(?:pourquoi|comment (?:est-ce|cela|ça)|qu'est-ce qui)",
  answer: "^(?:oui|non|parce que|la réponse|car|je l(?:'ai|es ai) (?:gardé|supprimé|retiré|conservé)…|j'ai (?:décidé|opté))",
  request: "(?:dis|dites|indique|indiquez|précise|précisez)-moi (?:laquelle|lequel|lesquel…|quel…|quand|comment|ce que|où|de|si je|quoi)|(?:choisis|choisissez|sélectionne…) (?:l'une?|entre|parmi|laquelle|lequel)|^(?:choisis|choisissez|sélectionne…) (?:une?|la|le)|(?:confirme|confirmez)-moi|"
    + "(?:j'ai|il me faut|j'aurais)~ besoin (?:que tu|que vous|de (?:ton|ta|tes|votre|vos|savoir))|(?:connecte-toi|connectez-vous)~ (?:puis|et|pour|afin)|"
    + "(?:approuve|confirme|valide|autorise|accepte)(?:z|s)?~ (?:pour que je|afin que je|et je|que je)|pour que je (?:puisse|continue|termine|finisse)|(?:envoie|donne|fournis|transmets|partage|envoyez|donnez|fournissez|transmettez)-(?:moi|le-moi|la-moi|les-moi)|"
    + "j'attends (?:ta|ton|tes|votre|vos|que)|(?:c'est )?à (?:toi|vous) de (?:choisir|décider|voir)|dès que (?:tu|vous)~ je|avant que je puisse|s'il (?:te|vous) plaît,? (?:choisi|confirme|connecte|envoie|donne)…",
  people: '(?:utilisateur|client|visiteur|lecteur)…',
  about: "^(?:choisis|choisissez|sélectionne…)~ (?:appuie|clique|touche)…|si (?:tu|vous) (?:veux|voulez|dois|devez)|tu demandais|vous demandiez|pas besoin|plus besoin|déjà",
  condition: "^(?:si|s'il)",
  stuck: "je ne (?:peux|parviens|arrive|pouvais)(?: donc| toujours)? pas~ (?:continuer|terminer|finir|aller plus loin|poursuivre|avancer)|(?:je suis|je reste) (?:encore |toujours )?bloqué…|j'ai dû m'arrêter|"
    + "je n'ai pas~ (?:l'autorisation|les droits|la permission|accès|les permissions)|je n'ai pas (?:pu|réussi à) (?:terminer|finir|continuer)",
  halted: "impossible (?:de |d')(?:continuer|terminer|finir|poursuivre|aller plus loin|avancer)|(?:c'est|tout est) (?:encore |toujours )?bloqué…|(?<!\\bn')(?:est|sont) bloqué…\\s*:|(?:n'a pas pu|n'a pas été|ne s'est pas)~ (?:termin|achev|about)…~ (?:car|parce que)",
  solved: "(?:corrigé|résolu|réparé|réglé|rétabli)(?:e|s|es)?|(?:fonctionne|marche|passe|tourne|compile)(?:nt)? (?:maintenant|à nouveau|de nouveau|désormais)|(?:maintenant|désormais),? (?:tout |ça |cela |elle |il )?(?:fonctionne|marche|passe|compile)",
  need: "(?:choisi|choix|confirm|approuv|approbation|décid|décision|autoris|connexion|répon|réponse|fourni|envoy|précis|indiqu)…|connecte(?:r|z)?|valide(?:r|z)|quel…|laquelle|lequel",
};

const spanish: Phrases = {
  closing: "(?:avísame|avisame|avíseme|dime|dígame|dímelo|cuéntame|escríbeme|pregúntame|házmelo saber|hazme saber|me dices|me avisas) (?:si|cualquier)~|"
    + "(?:si|cualquier)~ (?:avísame|avisame|avíseme|dime|dímelo|dígame|decírmelo|decirme|me dices|me avisas|escríbeme|pregunta…|aquí estoy|no dudes|házmelo saber|hazme saber)~|no dud…~|aquí estoy|"
    + "(?:necesitas|necesita|quieres|quiere|hay|puedo|deseas)~ algo más~|algo más\\W*$|(?:te|le) (?:sirve|queda claro|ayuda|resulta útil)|(?:está|queda|quedó) (?:todo )?claro|(?:alguna|tienes|tiene)~ (?:duda|pregunta)s?|espero que~|"
    + "(?:enví|mánda|manda|compart|por favor)…~ (?:si|cualquier)~ (?:algo|algún|alguna|alguno|dudas|problemas|errores|comentarios)~|si~ (?:algo|algún|alguna|dudas|problemas|errores|comentarios)~ (?:por favor|enví…|mánda…|manda…|compart…)",
  rest: '(?:todo )?lo demás|el resto|los demás',
  directed: '(?:quieres|quiere|queréis|quieren|prefieres|prefiere|preferís|te gustaría) que|(?:debo|debería|puedo|podría)|te parece (?:bien )?(?:si|que)|(?:cuál|qué|dónde)~ (?:quieres|prefieres|uso|debo)',
  unmarked: '^(?:y |entonces )*(?:quieres que|quiere que|cuál (?:prefieres|prefiere|quieres)|qué~ (?:prefieres|prefiere)).*',
  why: '^¿?(?:y )?(?:por qué|a qué se (?:debe|debía)|qué (?:pasó|pasaba|cambió|era))',
  answer: '^(?:sí|no|porque|la respuesta|(?:lo|la|los|las) (?:he )?(?:conserv|borr|elimin|mantuv|mantenid|quit)…|(?:he )?(?:decidí|decidido|opté|optado))',
  request: "(?:dime|dígame|cuéntame|indícame|indíqueme|dinos|avísame|dame a saber) (?:cuál…|qué|cuándo|cómo|dónde|si debo|cuando|para)|(?:elige|elija|escoge|escoja|selecciona|seleccione) (?:entre|cuál|qué|una? de)|^(?:elige|elija|escoge|escoja|selecciona|seleccione) (?:una?|el|la)|confírm(?:ame|eme)|^(?:confirma|confirme) (?:que|si|cuál)|"
    + "(?:necesito|necesitaría) (?:que (?:me|tú|usted|\\p{L}+(?:es|as|e|a))|saber|tu|su|tus)|(?:pásame|mándame|envíame|dame|facilítame|compárteme|páseme|envíeme)|"
    + "(?:inicia|inicie) sesión~ (?:y|para|luego|después)~ (?:dime|avísame|dígame|avíseme|continuar|seguir|que)|por favor,? (?:inicia|inicie|elige|confirma|confirme|aprueba|envía|indica|escribe|responde|autoriza)…|"
    + "(?:aprueba|confirma|autoriza|acepta|apruebe|confirme|autorice|acepte)~ para (?:que|poder)|para que pueda (?:continuar|seguir|terminar|acabar)|(?:espero|esperando|a la espera de) (?:tu|su|tus|que me)|"
    + "(?:tú decides|usted decide|es tu decisión)|en cuanto (?:me )?\\p{L}+~ (?:sigo|continúo|termino|lo)",
  people: '(?:usuari|client|visitant|lector)…',
  about: '^(?:elige|elija|escoge|escoja|selecciona|seleccione)~ (?:pulsa|pulse|toca|toque|presiona|presione|haz clic|haga clic)|preguntaste|preguntabas|(?:no|ya no|sin) (?:hace falta|es necesario|necesito|necesitas|tienes que|necesidad)|si (?:necesitas|quieres|tienes)',
  condition: "^(?:si|s'il)",
  stuck: 'no (?:puedo|pude|he podido|consigo|logro|logré|conseguí) (?:continuar|seguir|terminar|avanzar|completar…|acabar)|(?<!\\bno )(?:estoy|me quedé|sigo) (?:bloquead|trabad|atascad)…|'
    + '(?:tuve|he tenido) que (?:detenerme|pararme|parar(?: aquí| ahí)?\\s*[:.,])|no tengo (?:los )?(?:permisos?|acceso|autorización)',
  halted: 'no (?:es|fue) posible (?:continuar|seguir|avanzar|terminar)|(?:esto está|todo está) (?:bloquead|trabad|atascad)…|(?<!\\b(?:no|nada) )(?:está|quedó|sigue) (?:bloquead|trabad|atascad)…\\s*:|'
    + 'no (?:terminó|ha terminado|se completó|se ha completado|alcanzó a terminar|pudo terminar|ha podido terminar)~ (?:porque|ya que)',
  solved: '(?:solucionad|resuelt|corregid|arreglad|reparad)…|(?:se )?resolvió|(?:ya|ahora) (?:funciona|compila|pasa|está (?:listo|resuelt…))|(?:funciona|compila|pasa)~ (?:de nuevo|otra vez|ahora)|vuelve a funcionar',
  need: '(?:elegi|elij|escog|confirm|aprob|aprueb|decid|decisión|autoriz|inicia|iniciar|respuesta|proporcion|envi|permiso|elección)…|respond(?:e|a|er)|indi(?:ca|car|que)|cuál…',
};

const italian: Phrases = {
  closing: "(?:fammi|mi faccia) sapere se~|(?:dimmi|scrivimi|chiedimi|avvisami|chiedi)~ (?:se|pure)~|se~ (?:fammi sapere|scrivimi|chiedi|dimmi|avvisami|sono qui|contattami|scrivi)~|non esitare~|"
    + "(?:posso|ti serve|serve|hai bisogno|c'è|vuoi)~ (?:altro|qualcos'altro|qualcosa d'altro)|(?:ti è|è|tutto|ti risulta) (?:tutto )?(?:utile|chiaro|d'aiuto)|(?:hai )?(?:altre )?domande\\W*$|spero che~|"
    + "(?:mandami|inviami|condividi|per favore)~ se~ (?:qualcosa|qualche|problemi|domande|errori|commenti)~|se~ (?:qualcosa|qualche|problemi|domande|errori|commenti)~ (?:mandami|inviami|condividi|per favore)",
  rest: 'tutto il resto|il resto|per il resto|gli altri',
  directed: "(?:vuoi|vuole|preferisci|preferisce)|devo|(?:posso|dovrei)|ti va (?:bene )?se|(?:quale|dove|come)~ (?:devo|preferisci|vuoi)",
  unmarked: "^(?:e |allora )*(?:vuoi che|vuole che|preferisci|quale~ (?:preferisci|vuoi)|puoi (?:mandarmi|darmi|dirmi|inviarmi|confermar…)).*",
  why: "^(?:perché|come mai|cosa (?:è successo|era|è cambiato))",
  answer: "^(?:sì|no|perché|la risposta|(?:l'ho|li ho|le ho) (?:tenut|eliminat|conservat|cancellat|rimoss)…|ho (?:deciso|optato))",
  request: "(?:dimmi|mi dica|fammi sapere|indicami|indicatemi) (?:quale|quali|cosa|quando|come|dove|di|se devo|che)|(?:scegli|scelga|seleziona) (?:tra|fra|quale|una? di|una delle|uno dei)|^(?:scegli|scelga|seleziona) (?:una?|uno|il|la)|confermami|^(?:conferma|confermi) (?:che|se|quale)|"
    + "ho bisogno (?:che|di sapere|del tuo|della tua|dei tuoi|delle tue|di una tua)|(?:mandami|inviami|dammi|passami|mandameli|mandamelo|mandamela|inviameli|inviamelo|forniscimi)|"
    + "accedi~ (?:poi|e|così)~ (?:dimmi|fammi|avvisami|continuo)|(?:approva|conferma|autorizza|accetta)~ (?:così|per (?:farmi|permettermi|poter))|(?<!^(?:ho|abbiamo) .{0,90})così (?:posso|continuo|finisco)~|"
    + "(?:aspetto|attendo|in attesa di) (?:la tua|il tuo|una tua|che tu)|decidi tu|a te la scelta|sta a te|per favore,? (?:accedi|scegli|conferma|approva|invia|indica|rispondi)|non appena~ (?:continuo|procedo|finisco)",
  people: '(?:utent|client|visitator|lettor)…',
  about: "^(?:scegli|scelga|seleziona)~ (?:premi|prema|tocca|clicca)|chiedevi|hai chiesto|(?:non|senza) (?:serve|è necessario|bisogno|ho bisogno|occorre)|se (?:vuoi|devi|hai)|già",
  condition: '^se',
  stuck: "non (?:posso|riesco a|sono riuscit… a|ho potuto) (?:continuare|proseguire|finire|terminare|completare|andare avanti|procedere)|(?<!\\bnon )(?:sono|resto|rimango) (?:ancora )?bloccat[oa]|"
    + "(?:mi sono dovut[oa] fermare|ho dovuto (?:fermarmi|interrompermi))|non ho (?:i permessi|il permesso|accesso|l'autorizzazione|l'accesso)",
  halted: 'impossibile (?:continuare|proseguire|completare|procedere|andare avanti)|tutto è (?:ancora )?bloccato|(?<!\\b(?:non|nulla|niente) )(?:è|resta|rimane) (?:ancora )?bloccat…\\s*:|non (?:è|si è) (?:terminat|conclus|completat)…~ (?:perché|poiché)',
  solved: "(?:risolt|sistemat|corrett|riparat|ripristinat)…|(?:ora|adesso) (?:funziona|passa|compila|è (?:risolto|a posto))|funziona~ (?:ora|di nuovo|adesso)|(?:è|sono) di nuovo",
  need: "(?:scegli|scelta|sceglier|conferm|approv|decid|decisione|autorizz|acced|accesso|rispo|forni|invia|indica)…|quale",
};

const portuguese: Phrases = {
  closing: "(?:me (?:avise|avisa|diga|fale|chame)|avise-me|avisa-me|diz-me|diga-me|fala comigo)~ (?:se|caso)~|(?:se|caso|qualquer)~ (?:me avise|avise-me|avisa-me|me diga|diz-me|diga-me|é só~|estou~ aqui|diz|chama|à disposição|não hesit…|fala comigo)|"
    + "não hesit…~|qualquer (?:coisa|dúvida)~|(?:posso|precisa|precisas|quer|queres|há|tem|tens|deseja)~ (?:mais alguma coisa|algo mais|mais algo|outra coisa)|mais alguma (?:coisa|dúvida)\\W*$|"
    + "(?:ficou|está|é|faz|tudo) (?:claro|sentido|útil)|ajud(?:ou|a-te)|(?:isso|isto) ajuda~|espero que~|"
    + "(?:envi|mand|compartilh|partilh|por favor)…~ (?:se|caso)~ (?:algo|algum|alguma|houver|dúvidas|problemas|erros|comentários)~|(?:se|caso)~ (?:algo|algum|alguma|houver|dúvidas|problemas|erros|comentários)~ (?:por favor|envi…|mand…|compartilh…|partilh…)",
  rest: 'o resto|todo o resto|o restante|tudo o mais|as demais|os demais',
  directed: "(?:quer|queres|deseja|desejas|gostaria|gostarias|prefere|preferes)|devo|(?:posso|poderia)|tudo bem se|(?:qual|que|onde)~ (?:devo|prefere|preferes|quer)",
  unmarked: "^(?:e |então )*(?:(?:você )?quer que|queres que|qual~ (?:prefere|preferes|devo)|(?:pode|podes|poderia|podias)~ (?:me (?:enviar|mandar|passar|dizer|dar)|(?:enviar|mandar|passar|dizer|dar)-m…)).*",
  why: '^(?:por ?que|porquê|o que (?:aconteceu|mudou|era|causou))',
  answer: '^(?:sim|não|porque|a resposta|(?:eu )?(?:o|a|os|as) (?:mantive|apaguei|removi|excluí|eliminei)|(?:mantive|apaguei|removi|eliminei)-(?:o|a|os|as)|(?:eu )?(?:decidi|optei))',
  request: ">(?:me diga|diga-me|diz-me|me avise|avise-me|avisa-me|me fala|me conta|me informe|indica-me|indique-me) (?:qual|quais|o que|quando|como|onde|se devo|para)|(?:escolha|escolhe|selecione|seleciona) (?:entre|qual|uma? d[aeo]s?)|^(?:escolha|escolhe|selecione|seleciona) (?:uma?|o|a)|(?:confirma|confirme)-me|me confirm[ae]|^(?:confirma|confirme) (?:que|se|qual)|"
    + "(?:preciso|necessito) (?:que|saber|do seu|da sua|do teu|da tua|de sua|de uma resposta)|>(?:me (?:mande|manda|envie|envia|passe|passa|mostre|mostra)|manda-me|envia-me|envie-me|mande-me|passa-me|dá-me)|"
    + "(?:entre|entra|faça login|inicia sessão|inicie sessão)~ (?:e|depois)~ (?:me avise|me diga|diz-me|avisa-me|diga-me|avise-me)|(?:aprove|aprova|confirme|confirma|autorize|autoriza|aceite|aceita)~ para|"
    + "para (?:que )?eu (?:poder|possa|continuar|terminar|seguir|acabar|prosseguir)|(?:aguardo|à espera d…|esperando) (?:a |o )?(?:sua|seu|tua|teu)|(?:você decide|tu decides|a decisão é (?:sua|tua))|"
    + "por favor,? (?:entre|escolha|escolhe|confirme|confirma|aprove|aprova|envie|envia|indique|indica|responda|responde|autorize)|assim que (?:você |me )?\\p{L}+~ (?:continuo|termino|sigo)",
  people: '(?:usuári|utilizador|client|visitant|leitor)…',
  about: '^(?:escolha|escolhe|selecione|seleciona)~ (?:toque|toca|clique|clica|carrega|carregue|pressione)|(?:você )?perguntou|perguntaste|(?:não|já não|sem) (?:preciso|precisa|precisas|é necessário|necessidade)|se (?:precisa|quiser|tiver|quiseres)',
  condition: '^(?:se|caso)',
  stuck: 'não (?:consigo|consegui|posso|pude) (?:continuar|avançar|prosseguir|terminar|concluir|seguir|acabar)|(?<!\\bnão )(?:estou|fiquei) (?:bloquead|travad|parad)…|'
    + 'tive (?:que|de) parar(?: aqui| por aqui)?\\s*[:.,]|não tenho (?:a )?(?:permiss|acesso|autorizaç)…',
  halted: 'não (?:é|foi) possível (?:continuar|prosseguir|avançar|seguir|concluir)|(?:isto está|isso está|tudo está) (?:bloquead|travad|parad)…|(?<!\\b(?:não|nada) )(?:está|ficou|continua) (?:bloquead|travad|parad)…\\s*:|'
    + 'não (?:terminou|acabou|foi concluíd[oa])~ (?:porque|pois)',
  solved: '(?:resolvid|corrigid|consertad|reparad|restaurad)…|voltou a funcionar|(?:já|agora) (?:funciona|passa|compila|está a funcionar)|funciona~ (?:de novo|agora|novamente|outra vez)',
  need: '(?:escolh|confirm|aprov|decid|decisão|autoriz|login|inici|respost|forne|envi|permiss)…|qual',
};

const turkish: Phrases = {
  closing: "(?:olursa|varsa|istersen|istersen…|görürsen…|gerekirse|takılırsa…)~ (?:haber ver|söyle|yaz|sor|bildir|ilet)…|(?:haber ver|söyle|yaz)…~ (?:olursa|varsa)|başka (?:bir )?\\p{L}+~ (?:var m[ıi]|ister mi|gerek)…|çekinme…~|"
    + "yardımcı ol(?:du|abil)…~ m[ıiuü]|(?:anlaşıldı|açık|net|anlaşılır) m[ıi]|(?:bir şey|sorun|hata|soru|yorum)…~ (?:olursa|varsa|görürsen…|fark edersen…)~ (?:lütfen|gönder…|paylaş…)",
  rest: 'geri kalan…|kalan(?:lar)?|diğer her şey|gerisi',
  directed: "\\p{L}+[ae]y[ıi]m m[ıi]|\\p{L}+[ae]l[ıi]m m[ıi]|(?:ister|tercih eder) mi…|(?:kalsın|olsun|\\p{L}+s[ıiuü]n) m[ıiuü]|hangi…~ (?:kullanayım|seçeyim|istersin…)",
  unmarked: '.*\\s(?:m[ıiuü](?:s[ıiuü]n(?:[ıiuü]z)?|y[ıiuü][mz])?)\\.?$|hangi…~ (?:istersin…|edersin…|\\p{L}+[ae]y[ıi]m|\\p{L}+[ae]l[ıi]m)\\.?$',
  why: '^(?:neden|niye|niçin|ne (?:oldu|değişti))',
  answer: '^(?:evet|hayır|çünkü|cevap|(?:onu |onları |yenisini |eskisini |ilkini |ikincisini )?(?:sakladım|sildim|kaldırdım|seçtim|kullandım)|karar verdim)',
  request: "hangisini~ (?:söyle|seç|yaz|bildir)…|(?:birini|arasından|seçenekten)~ seç…|(?:giriş yap|oturum aç)…~ (?:söyle|haber ver|devam ed)…|"
    + "lütfen~ (?:seç|gönder|onayla|söyle|bildir|paylaş|giriş yap|oturum aç|izin ver|yanıtla|cevapla)…|(?:devam ed|devam edeb|tamamla|tamamlayab|bitir|bitireb)…m için~|"
    + "(?:gönder|onayla|seç|söyle|paylaş|ver|karar ver|giriş yap)(?:men|meniz|man|manız) (?:gerek|lazım)…|(?:senden|sizden|yanıtını|yanıtınızı|onayını|onayınızı|cevabını|kararını)~ bekliyorum|karar (?:senin|sizin)|sana kalmış|bana~ (?:gönder|söyle|yaz)",
  people: '(?:kullanıcı|müşteri|ziyaretçi)…',
  about: 'sormuştun…|(?:gerekmiyor|gerek yok|gerekmez)|gereken~ yok',
  condition: '^(?:eğer|\\p{L}+ \\p{L}+(?:rsa|rse))',
  stuck: "(?:devam ede|ilerleye|bitire|tamamlaya)m(?:iyoru|ıyoru|edi|adı|e|a)[mzk]|(?:takıldım|tıkandım)|(?:iznim|yetkim|erişimim)~ yok|durmak zorunda kal(?:dım|ıyorum)",
  halted: "(?:devam ede|ilerleye|bitire|tamamlaya)m(?:iyor|ıyor|edi|adı|ez|az)…|(?:tıkandı|takılı kaldı…)|tamamlanamadı|bitirilemedi",
  solved: "(?:düzeltildi|düzeldi|çözüldü|çözdüm|düzelttim|giderildi|onarıldı)|(?:şimdi|artık|yeniden|tekrar)~ (?:çalışıyor|geçiyor)",
  need: '(?:seç|onay|karar|giriş|oturum|yanıt|cevap|gönder|izin|bildir|belirt)…|hangi…',
};

const vietnamese: Phrases = {
  closing: "(?:nếu|có gì|khi nào|cần gì|còn gì)~ (?:cho tôi biết|báo (?:cho )?tôi|hỏi tôi|nói (?:với )?tôi|nhắn (?:cho )?tôi|cứ (?:hỏi|nói|nhắn|báo))~|(?:cho tôi biết|báo tôi|nhắn tôi) nếu~|"
    + "(?:cần|muốn|còn)~ (?:gì thêm|gì nữa|thêm gì|gì khác)~|(?:rõ|hiểu|ổn|hữu ích)~ (?:chưa|không)\\W*$|có giúp~ không|hy vọng~|"
    + "(?:vui lòng|hãy|gửi|nhắn)~ nếu~ có (?:gì|vấn đề|lỗi|câu hỏi|góp ý)~|nếu~ có (?:gì|vấn đề|lỗi|câu hỏi|góp ý)~ (?:vui lòng|hãy|gửi)",
  rest: 'mọi thứ khác|phần còn lại|những thứ khác|các phần khác',
  directed: '(?:bạn|anh|chị) (?:có )?(?:muốn|thích|đồng ý)|tôi (?:có )?(?:nên|xóa|xoá|làm|tiếp tục|phát hành|dùng|giữ)|có nên',
  unmarked: '(?:bạn|anh|chị) (?:có )?(?:muốn|cần|thích|đồng ý|chọn)~.*(?:không|chưa|nhé|hả)\\.?$',
  why: '^(?:vì sao|tại sao|sao)',
  answer: '^(?:có|không|đúng)(?=[,.])|^(?:vì(?! vậy| thế)|câu trả lời)|^tôi đã (?:giữ lại|chọn|quyết định|xóa nó|xoá nó)',
  request: "(?:vui lòng|làm ơn|xin|nhờ bạn)~ (?:chọn|xác nhận|đăng nhập|cho tôi biết|gửi|cung cấp|phê duyệt|chấp thuận|quyết định|cấp quyền|trả lời)|hãy (?:chọn|cho tôi biết|gửi cho tôi|quyết định)|"
    + ">(?:cho tôi biết|nói cho tôi|báo cho tôi) (?:bạn|cách|phương án|tên|cái|nào|khi)|tôi (?:cần|đang chờ|chờ|đợi) (?:bạn|anh|chị)|(?<=\\p{L},? )để tôi (?:tiếp tục|hoàn thành|làm tiếp|làm nốt|có thể)|"
    + "(?:bạn|anh|chị) (?:gửi|quyết định|xác nhận|chọn giúp)~ (?:tôi|nhé)|tùy (?:bạn|anh|chị)|^(?:bạn )?(?:hãy )?(?:gửi (?:cho )?tôi|cho tôi biết)",
  people: 'người dùng|khách…',
  about: '^(?:hãy )?chọn~ (?:nhấn|bấm|chạm)|không cần|(?:bạn|anh|chị) (?:đã )?hỏi',
  condition: '^nếu',
  stuck: "tôi(?: \\p{L}+)? (?:không|chưa) thể (?:tiếp tục|làm tiếp|hoàn thành|hoàn tất|đi tiếp)|tôi (?:đang )?bị (?:chặn|kẹt|tắc)|(?:phải|đành) dừng (?:ở đây|lại ở đây|tại đây)|tôi không có quyền",
  halted: "không thể (?:tiếp tục|làm tiếp|hoàn thành|hoàn tất|đi tiếp)|đang bị (?:chặn|kẹt|tắc)|(?:chưa|không) (?:hoàn tất|hoàn thành|xong)~ vì|(?:chưa thể|không) (?:hoàn thành|tiếp tục|làm tiếp) (?:được)",
  solved: 'đã (?:khắc phục|sửa|xử lý|giải quyết|được sửa|hoạt động)|(?:giờ|hiện|bây giờ)~ (?:chạy được|hoạt động|đạt)|hoạt động (?:lại|bình thường)|hết lỗi',
  need: '(?:chọn|xác nhận|phê duyệt|chấp thuận|quyết định|đăng nhập|trả lời|cung cấp|gửi|cho phép|cấp quyền)|nào',
};

const russian: Phrases = {
  closing: "(?:дай|дайте|напиши|напишите|пиши|пишите|скажи|скажите|обращай…|спрашивай…|сообщи|сообщите)(?: знать| мне)?,? (?:(?:если|как)~ (?:понадоб|захо|буд|что|возник|нуж)|когда (?:понадоб|захо))…~|"
    + "(?:если|возникнут)~ (?:пиши|пишите|напиши…|дай…|обращай…|спрашивай…|скажи…|сообщи…)~|(?:могу|можно|нужно|нужна|надо)~ (?:еще)~ (?:помочь|сделать|что-нибудь|что-то)~|(?:что|чем)-(?:нибудь|то) еще|еще (?:что|чем)-(?:нибудь|то)~|"
    + "(?:все|это) (?:понятно|ясно|устраивает|помогло)|(?:есть|остались)~ вопросы|надеюсь~|"
    + "(?:пришл|отправ|напиш|сообщ|пожалуйста)…~ если (?:что|возник|замет|найд|увид|есть (?:вопрос|замеч|ошиб))…~|если (?:что|возник|замет|найд|увид|есть (?:вопрос|замеч|ошиб))…~ (?:пришли|пришлите|отправь|отправьте|пожалуйста)",
  rest: '(?:все )?остальн…|в остальном',
  directed: "(?:хочешь|хотите|предпочитаешь|предпочитаете)|(?:нужно|стоит|можно) ли|мне \\p{L}+(?:ать|ить|еть|уть|ять|ти)|^\\p{L}+(?:ать|ить|еть|уть|ять|ти)|как(?:ой|ую|ое|ие)~ (?:взять|выбрать|использовать)",
  unmarked: "^(?:и |а )*(?:хочешь|хотите|(?:нужно|стоит|можно) ли|мне (?:продолжать|удалить|опубликовать)|(?:можешь|можете|не мог… бы)~ (?:прислать|сказать|подтвердить|дать)).*",
  why: '^(?:почему|зачем|отчего|что (?:случилось|изменилось|произошло))',
  answer: '^(?:да|нет|потому что|ответ|я (?:(?:его|ее|их|это) )?(?:решил|выбрал)…|я (?:его|ее|их|это) (?:оставил|удалил|сохранил)…)',
  request: "(?:скажи|скажите|сообщи|сообщите|напиши|напишите|подскажи|подскажите|уточни|уточните),?~ (?:как(?:ой|ая|ое|ие|ую|ого)|что|когда|где|сколько|нужно ли|стоит ли|продолж…)|^(?:подтверди|подтвердите)|^(?:выбери|выберите|реши|решите|определись|определитесь)|"
    + "(?:мне|для этого) (?:нужно|нужен|нужна|нужны|не хватает|требуется),?~ (?:чтобы (?:ты|вы)|от (?:тебя|вас)|тво…|ваш…)|(?:войди|войдите|авторизуйся|авторизуйтесь)~ (?:скажи|сообщи|напиши|продолж|чтобы я)…|"
    + "^(?:пришли|пришлите|отправь|отправьте|предоставь|предоставьте|укажи|укажите)|пожалуйста,? (?:войди|подтверди|выбери|пришли|отправь|укажи|разреши|введи|ответь)…|"
    + "(?:подтверди|подтвердите|одобри|одобрите|разреши|разрешите)~ (?:чтобы я|и я|тогда я)|тогда я (?:продолжу|закончу|смогу)|и я (?:продолжу|закончу|доделаю)|чтобы я (?:мог|могла|смог|смогла|продолжил|закончил)…|"
    + "жду (?:тво|ваш|ответ|решени|подтвержден)…|решать (?:тебе|вам)|выбор за (?:тобой|вами)",
  people: '(?:пользовател|клиент|посетител|читател)…',
  about: '^(?:выбери|выберите)~ (?:нажми|нажмите)|ты спрашивал…|вы спрашивали|не (?:нужно|требуется|надо)|уже',
  condition: '^если',
  stuck: "(?:не могу|я~ не смог(?:ла)?)~ (?:продолж|законч|заверш|двигаться|двинуться|дальше)…|дальше~ не могу|я (?:заблокирован|застрял)…|"
    + "(?:прав|доступа|разрешения)~ у меня нет|у меня~ нет (?:прав|доступа|разрешения)|(?:пришлось|вынужден|вынуждена) (?:здесь |тут )?остановиться",
  halted: "(?:не смог|не смогла|не удалось|не получается|невозможно)~ (?:продолж|законч|заверш|двигаться|двинуться|дальше)…|дальше~ не (?:получается|продвинуться)|(?<!не )(?:заблокирован|застрял)…\\s*:|не (?:завершил|закончил)…~ (?:потому что|так как|из-за)",
  solved: '(?:исправлен|исправил|починил|починен|восстановлен|устранен|решен|решил)…|(?:снова|теперь|уже)~ (?:работает|проходит|собирается)|работает~ (?:снова|теперь)|заработал…',
  need: '(?:выбрать|выбер|выбор|подтверд|одобр|реши|решени|разреш|войти|войди|вход|ответ|предостав|отправ|указа|уточн)…|как(?:ой|ую|ое|ие)',
};

const ukrainian: Phrases = {
  closing: "(?:дай|дайте|напиши|напишіть|пиши|пишіть|скажи|скажіть|звертай…|питай…|повідом|повідомте)(?: знати| мені)?,? (?:(?:якщо|як)~ (?:знадоб|захо|буд|що|виник|потріб)|коли (?:знадоб|захо))…~|"
    + "якщо~ (?:пиши|пишіть|напиши…|дай…|звертай…|питай…|скажи…|повідом…)~|(?:можу|можна|потрібно|треба)~ ще~ (?:допомогти|зробити|щось|чимось)~|(?:щось|чимось|що-небудь) ще|ще (?:щось|чимось|що-небудь)~|"
    + "(?:усе|все|це) (?:зрозуміло|ясно|влаштовує|допомогло)|(?:є|маєш|маєте)~ запитання|сподіваюс…~|"
    + "(?:надішл|пришл|відправ|напиш|повідом|будь ласка)…~ якщо (?:щось|що|виник|поміт|знайд|побач|є (?:питан|зауваж|помил))…~|якщо (?:щось|що|виник|поміт|знайд|побач|є (?:питан|зауваж|помил))…~ (?:надішли|надішліть|відправ|відправте|будь ласка)",
  rest: '(?:усе|все) інше|решта',
  directed: "(?:хочеш|хочете|волієш|волієте)|чи (?:варто|потрібно|можна|мені|хочеш|хочете)|мені \\p{L}+(?:ати|ити|іти|ути|яти)|^\\p{L}+(?:ати|ити|іти|ути|яти)|як(?:ий|у|е|і)~ (?:взяти|вибрати|використати)",
  unmarked: "^(?:і |а )*(?:хочеш|хочете|чи (?:варто|потрібно|можна|мені|хочеш|хочете|можеш|можете)).*",
  why: '^(?:чому|навіщо|що (?:сталося|змінилося))',
  answer: '^(?:так|ні|тому що|бо|відповідь|я (?:(?:його|її|їх|це) )?(?:вирішив|вирішила|вибрав|вибрала|обрав|обрала)|я (?:його|її|їх|це) (?:залишив|залишила|видалив|видалила|зберіг|зберегла))',
  request: "(?:скажи|скажіть|повідом|повідомте|напиши|напишіть|підкажи|підкажіть|уточни|уточніть),?~ (?:як(?:ий|а|е|і|у|ого)|що|коли|де|скільки|чи (?:потрібно|варто)|продовж…)|^(?:підтверди|підтвердіть)|^(?:вибери|виберіть|обери|оберіть|виріши|вирішіть)|"
    + "(?:мені|для цього) (?:потрібно|потрібен|потрібна|потрібні|бракує|треба),?~ (?:щоб (?:ти|ви)|від (?:тебе|вас)|тв[оі]…|ваш…)|(?:увійди|увійдіть|авторизуйся|авторизуйтеся)~ (?:скажи|повідом|напиши|продовж|щоб я)…|"
    + "^(?:надішли|надішліть|відправ|відправте|надай|надайте|вкажи|вкажіть)|будь ласка,? (?:увійди|підтверди|вибери|надішли|вкажи|дозволь|введи|дай)…|"
    + "(?:підтверди|підтвердіть|схвали|схваліть|дозволь|дозвольте)~ (?:щоб я|і я|тоді я)|тоді я (?:продовжу|закінчу|зможу)|і я (?:продовжу|закінчу|дороблю)|щоб я (?:міг|могла|зміг|змогла|продовжив|закінчив)…|"
    + "чекаю (?:на )?(?:тв|ваш|відповід|рішення|підтвердження)…|вирішувати (?:тобі|вам)|вибір за (?:тобою|вами)",
  people: '(?:користувач|клієнт|відвідувач|читач)…',
  about: '^(?:вибери|виберіть|обери|оберіть)~ (?:натисни|натисніть)|ти питав…|ви питали|не (?:потрібно|треба)|вже',
  condition: '^якщо',
  stuck: "(?:не можу|я~ не (?:зміг|змогла))~ (?:продовж|закінч|заверш|рухатися|далі)…|далі~ не можу|я (?:заблокован|застряг)…|"
    + "(?:прав|доступу|дозволу)~ (?:не маю|в мене немає|у мене немає)|(?:у мене|в мене)~ немає (?:прав|доступу|дозволу)|не маю (?:прав|доступу|дозволу)|(?:довелося|мусив|мусила|змушен…) (?:тут )?зупинитися",
  halted: "(?:не зміг|не змогла|не вдалося|не виходить|неможливо)~ (?:продовж|закінч|заверш|рухатися|далі)…|далі~ не (?:виходить|просунутися)|(?<!не )(?:заблокован|застряг)…\\s*:|не (?:завершил|закінчил)…~ (?:бо|тому що|через)",
  solved: '(?:виправлен|виправив|полагоди|полагоджен|відновлен|усунен|вирішен|вирішив)…|(?:знову|тепер|вже)~ (?:працює|проходить|збирається)|працює~ (?:знову|тепер)|запрацю…',
  need: '(?:вибрати|вибер|вибір|обрати|підтверд|схвал|виріш|рішення|дозвол|увійти|увійди|вхід|відповід|надати|надіслати|вказати|уточн)…|як(?:ий|у|е|і)',
};

const chinese: Phrases = {
  closing: '(?:如果|要是|若|[还還]有|有|哪[里裡])[^。]{0,20}(?:需要|[问問][题題]|疑[问問]|不[对對]|[别別]的|其他|想法|不合[适適])[^。]{0,20}(?:[随隨][时時]|再|告[诉訴]我|(?:跟|和)我[说說]|叫我|找我|[联聯][系繫]|[说說]|[问問]我)|'
    + '[随隨][时時](?:告[诉訴]我|叫我|找我|[说說]|[问問])|[还還](?:有|需要)[^。]{0,8}(?:什[么麼]|[别別]的|其他)[^。]{0,16}(?:[吗嗎么]|[?？])|'
    + '(?:[这這][样樣]|以上)[^。]{0,10}(?:清楚|可以理解|明白|有[帮幫]助|解[释釋])[^。]{0,6}(?:[吗嗎么]|[?？]|吧)|(?:清楚|明白|理解)了?[吗嗎]|希望[^。]{0,10}(?:[帮幫]助|[帮幫]到)|需要的[话話][^。]{0,12}(?:告[诉訴]我|叫我|[说說])|有需要再',
  rest: '^(?:其他|其它|其[余餘]|[别別]的|剩下)',
  directed: '[用选選要]哪|要不要|需不需要|是否(?:要|需要)|需要我|要我|[你您](?:想|要|希望|[觉覺]得|更喜[欢歡])|可以(?:[开開]始|[继繼][续續]|[删刪]|直接)|(?:[现現]在|直接|[顺順]便|一起|先|留着|留著).{0,16}[吗嗎]|[还還]是',
  unmarked: '[吗嗎][。.~～]?$|(?:哪|什[么麼]|多少|(?<!那)[几幾]|怎[么麼]|[谁誰]|是否|要不要|[还還]是)[^。，,]{0,20}呢[。.]?$|[你您]?(?:想|要|用|[选選]|喜[欢歡])[^。，,]{0,6}哪[^。]{0,16}$|(?:要不要|需不需要|是不是要|行不行|好不好|可不可以|能不能)[^。，,]{0,30}$',
  why: '^(?:[为為]什[么麼]|怎[么麼][会會]|原因)',
  answer: '^(?:是的|不是|[对對]|因[为為]|答案|我的做法是|我(?:已[经經])?(?:[决決]定|[选選][择擇擇]?了|保留了|[删刪]掉?了|留下了)|[会會]的|不[会會])',
  request: '(?:^|[，,；;：:]|[请請]|[好完到定]了|然[后後]|再|直接|[你您])(?:告[诉訴]|回复|回覆|回)我(?:一[声聲]|[你选選哪是要]|就行|[继繼][续續]|怎[么麼]|[结結]果)|跟我[说說](?:一[声聲]|[你哪])|'
    + '(?:等|由)[你您][来來]?(?:定|[决決]定|[选選]|[确確][认認]|拍板|回复|回覆|[给給]|提供|答[复覆]|登[录入]|[授受][权權]|同意|批准|[点點][头頭])|[你您][来來]?(?:定|拍板|[决決]定|[选選])(?:一下|一[个個]|就行|吧)?[。:：]?$|'
    + '需要[你您](?:先|[来來]|再|去|[帮幫]忙|手[动動])?[^。]{0,10}(?:登[录入]|授[权權]|[确確][认認]|[决決]定|提供|[选選]|解[锁鎖]|[连連]|[点點]|同意|批准|[给給]|告[诉訴]|[输輸]入|[扫掃]|[处處]理|操作|回答|[补補]充)|'
    + '(?:[请請]|麻[烦煩])[你您]?(?:先|再)?[^。]{0,12}(?:登[录入]|授[权權]|[确確][认認](?:一下|[后後]|是否|要)|[选選]一|[选選][择擇]|提供|[发發][给給]我|告[诉訴]我|回复|回覆|[点點]一下|按一下|允[许許]|同意)|[你您][选選](?:一|哪)|'
    + '^把[^。]{1,20}(?:[发發]|[传傳]|[给給]|[贴貼]|告[诉訴])[给給]?我(?!了|[过過])|我才能(?:[继繼][续續]|接[着著]|往下|完成|[开開]始)|[你您](?:[确確][认認]|同意|[选選]好|登[录入]|[给給]我|[发發]我|定了)[^。]{0,10}(?:我就|[后後]我|我再|我[马馬]上|我立刻)',
  people: '(?:用[户戶]|使用者|客[户戶]|[顾顧]客|[访訪]客)(?!端|列表|清[单單]|表|名|[数數][据據]|[资資]料|信息|[组組]|目[录錄])',
  about: '不(?:需要|用)[你您]|[无無]需|不必|[没沒]有?[^。，,；;：:]{0,6}(?:需要|要)[你您]|(?:[删刪]除|提交|付款|[发發]送|保存|退出|[离離][开開])[^。]{0,6}(?:前|[时時])[^。]{0,10}(?:需要|[会會]|要)|[你您][问問]|已[经經][^。]{0,6}(?:登[录入]|授[权權]|[确確][认認])',
  condition: '^(?:如果|要是|若|一旦)',
  stuck: '我[^。，,]{0,6}(?<!不[会會]?再?|[没沒][有再被]{0,3}|未)卡住|我[^。，,用客使顾顧访訪]{0,6}(?:[无無]法|[没沒]法|不能|[没沒][办辦]法)再?(?:[继繼][续續]|往下|[进進]行|完成)|我[^。，,]{0,8}[没沒]有?(?:足[够夠]的)?(?:[权權]限|[访訪][问問][权權])|我[^。，,没沒未]{0,6}被(?:[拦攔]住|[挡擋]住|拒[绝絕])',
  halted: '(?:[这這][一]?步|[导導]入|[构構建]建|上[传傳]|[还還]是?)[^。，,]{0,6}(?<!不[会會]?再?|[没沒][有再被]{0,3}|未)卡住|(?<![没沒]有?|未)卡在[^。，,]{0,10}(?:步|[这這][里裡])|做不下去|(?:[无無]法|[没沒]法|不能|[没沒][办辦]法)再?(?:[继繼][续續]|往下|[进進]行|完成)|只[能好]先?停在|(?:[满滿]了|[过過]期|[坏壞]|失[败敗]|[断斷])[^。]{0,16}(?<![还還])[没沒]有?[^。]{0,4}完|推[进進]不(?:了|下去)|[没沒]能完成',
  solved: '已[经經]?[^。]{0,8}(?:解[决決]|修好|修[复復]|恢[复復]|能|可以|正常|通[过過]|好了)|(?:解[决決]|修好|修[复復]|恢[复復]|搞定|[绕繞][开開過过])了|[现現]在(?:已[经經])?(?:能|可以|正常|好)|不再',
  need: '[选選]|[确確][认認]|[决決]定|拍板|登[录入]|授[权權]|批准|同意|提供|告[诉訴]|回[复覆]|回答|[补補]充|允[许許]|哪|[吗嗎]|是否|要不要',
};

const japanese: Phrases = {
  closing: '(?:他|ほか|その他|何か|ご不明|気になる|不明|問題|必要|ご?質問)[^。]{0,24}(?:あれば|ありましたら|あったら|ございましたら|なら|でしたら|場合は)[^。]{0,30}(?:知らせ|教えて|声をかけ|お声|聞いて|連絡|おっしゃ|どうぞ|申し付け|言って)|'
    + '(?:他|ほか)[^。]{0,12}(?:何か|お手伝い|必要)[^。]{0,24}か[？?。]?$|(?:おかし|気になる|変な|問題|不具合|ご?質問|ご?意見)[^。]{0,24}(?:あれば|ありましたら|あったら|ございましたら|場合は)[^。]{0,30}(?:送って|お送り|書いて)|いかがでしょうか|お役に立て|(?:お分かり|ご理解)いただけ',
  rest: '^(?:ほか|他|その他|残り|それ以外)(?:は|の)',
  directed: 'ましょうか|いいですか|よろしいですか|しますか|たいですか|残しますか|(?:どちら|どれ|どの).{0,30}か[？?]',
  unmarked: '(?:ます|です|ました|ません|でしょう|ましょう|たい|どう)か[。.]?$',
  why: 'なぜ|どうして|理由は|かどうか',
  answer: '^(?:はい|いいえ|なぜなら|答えは|理由は)|ことにし(?:ました|た)。?$',
  request: '(?:選んで|選択して|お選び|決めて|お決め|ログインして|サインインして|承認して|許可して|入力して|送って|共有して|提供して|接続して|ロックを解除して|回答して|返信して)(?:、?(?:教えて|お?知らせ(?:て)?|伝えて|返信して))?(?:ください|くださ|もらえ|いただけ|いただき)|ご(?:返信|返事|回答|指示|判断|承認)ください|'
    + '(?:どちら|どれ|どの|いつ|何時|どう)[^。]{0,30}(?:教えて|知らせて|指定して)(?:くださ|いただ|もらえ|ほしい|$)|を(?:教えて|お知らせ)ください|(?:でき|終わっ|届い|決まっ|揃っ|完了し)たら、?(?:教えて|知らせて|お知らせ)ください|(?:ログイン|サインイン|承認|許可)[^。]{0,24}(?:教えて|知らせて|続けて|伝えて)|'
    + '(?:許可|承認|確認|ログイン|返事|回答)(?:され|でき|いただけ|を|し)?(?:たら|れば|次第)[^。]{0,20}(?:続け|進め|再開|始め)|(?:お?返事|ご?判断|ご?指示|ご?回答|ご?承認)(?:を|待ち)[^。]{0,6}(?:お?待ち|待って)',
  people: '(?:利用者|ユーザー|お客様)(?!の?(?:一覧|リスト|名|テーブル|データ|情報|表))',
  about: '必要はありません|不要|(?<!続ける|進める|進む|完了する|再開する)には、|(?:求めたら|求められたら|表示されたら|出たら|聞かれたら)|ように(?:しました|なりました|なります|案内)|かどうか|(?:済み|ました)[^。]{0,6}$',
  condition: '(?:続け|進め|進む|継続|続行|完了)[^。、]{0,6}ない(?:場合|とき|時|なら)',
  stuck: '(?:私|作業)[^。、]{0,8}(?:続け|進め|継続|続行|完了)(?:ら)?(?:れ|でき)(?:ません|ない)|ここで(?:止まって|中断|停止)(?!は?い(?:ません|ない))|行き詰ま(?!っては?い(?:ません|ない))',
  halted: '(?:続け|進め|継続|続行|完了|先に進)(?:ら)?(?:れ|でき)(?:ません|ない)|(?:先[にへ]|これ以上)[^。]{0,6}進め(?:ません|ない)',
  solved: '解決し|直し|直り|復旧|修正し|(?:今は|現在は|もう)[^。]{0,12}(?:動|正常|問題な)|動くようになり|解消',
  need: '選|確認|承認|決め|判断|ログイン|サインイン|許可|回答|返信|提供|教えて|入力|どちら|どの|どれ|か[？?。]?$',
};

const korean: Phrases = {
  closing: '(?:필요|궁금|이상|문제|질문|다른|더)[^.]{0,24}(?:있으면|있으시면|생기면|하시면|이라면|면)[^.]{0,20}(?:알려|말씀|말해|물어|연락|얘기)|(?:더|다른)[^.]{0,16}(?:도와|필요|도움|일)[^.]{0,16}(?:까요|나요|신가요)|(?:이상|문제|질문|의견|오류)[^.]{0,24}(?:있으면|있으시면|생기면)[^.]{0,20}(?:보내|남겨)|언제든|'
    + '도움이 (?:되|됐|되었|되셨)|이해(?:되|가 되|하셨)',
  rest: '^(?:나머지|그 외|그 밖|다른 (?:것|부분))',
  directed: '까요|시겠(?:어요|습니까)|원하(?:시나요|세요|십니까)|괜찮(?:나요|으세요|습니까)',
  unmarked: '(?:까요|나요|습니까|입니까|래요|시겠어요|[은는한인]가요|건가요)[.]?$',
  why: '^(?:왜|어째서|무엇이 문제)',
  answer: '^(?:네|예|아니요|왜냐하면|답은)|기로 (?:했|하였)(?:습니다|어요|다)\\.?$',
  request: '(?:골라|선택해|정해|결정해|보내|제공해|입력해|허용해|승인해|로그인해|답변해|답해) ?(?:주세요|주시|줘)|(?:뒤|후|다음|어느|어떤|무엇|몇|언제|어디|어떻게|누구)[^.]{0,30}알려 ?(?:주세요|주시)|[을를] 알려 ?주세요|(?:되|끝나|도착하|정해지)면 알려 ?주세요|'
    + '그래야[^.]{0,20}(?:계속|진행|마칠|이어|끝낼)|(?:승인|확인|답변|결정|답|선택)을 기다리|(?:승인|로그인|확인|선택|결정|허용)(?:해 ?주시면|하시면|되면)[^.]{0,20}(?:계속|진행|이어|마무리)',
  people: '(?:사용자|고객|방문자)(?! ?(?:목록|테이블|데이터|정보|이름))',
  about: '필요 ?(?:는|가)? ?없|이미|라고 안내',
  condition: '수(?:가|는)? ?없(?:으면|는 경우|을 때)',
  stuck: '제(?:게|가|겐)[^.]{0,16}(?:권한(?:이|도|은)? ?없|(?:진행|계속)(?:할|하는)? ?수(?:가|는)? ?없)|여기서 (?:막혔|멈췄|중단)',
  halted: '(?:진행|계속)(?:할|하는|해|하기)? ?수(?:가|는)? ?없|(?:진행|계속)(?:하지|이) ?못|(?:끝내지|완료하지|마치지) 못',
  solved: '해결(?:했|됐|되었|하였)|고쳤|복구|수정했|(?:지금은|이제(?:는)?)[^.]{0,16}(?:됩니다|작동|정상)|정상(?:으로|적으로)? ?(?:작동|동작|돌아)',
  need: '선택|확인|승인|결정|로그인|허용|답변|제공|입력|알려|골라|어느|어떤|까요',
};

const thai: Phrases = {
  closing: '(?:หาก|ถ้า|มีอะไร|มีคำถาม).{0,40}(?:บอก|แจ้ง|ถาม|ทัก)|มีอะไร(?:ให้ช่วย|เพิ่ม|อีก).{0,16}(?:ไหม|มั้ย|หรือเปล่า)|ต้องการอะไร(?:เพิ่ม|อีก).{0,10}(?:ไหม|มั้ย)|(?:เข้าใจ|ชัดเจน|ช่วยได้|โอเค).{0,6}(?:ไหม|มั้ย|หรือเปล่า|หรือยัง)|หวังว่า|(?:กรุณา|โปรด|ส่ง).{0,60}(?:หาก|ถ้า)(?:พบ|มี|เห็น)?(?:อะไร|ปัญหา|ข้อผิดพลาด|คำถาม)|(?:หาก|ถ้า)(?:พบ|มี|เห็น)?(?:อะไร|ปัญหา|ข้อผิดพลาด|คำถาม).{0,40}ส่ง',
  rest: '^(?:ที่เหลือ|ส่วนที่เหลือ|อย่างอื่น|เรื่องอื่น|นอกนั้น)',
  directed: '(?:ให้|ต้องการ|อยาก|จะ|ควร).{0,60}(?:ไหม|มั้ย|หรือไม่|หรือเปล่า|ดี)|ควรใช้',
  unmarked: '(?:ไหม|มั้ย|หรือไม่|หรือเปล่า|หรือยัง)(?:ครับ|คะ|ค่ะ|นะ)?$',
  why: '^(?:ทำไม|เพราะอะไร|เกิดอะไร)',
  answer: '^(?:ใช่|ไม่ใช่|เพราะ|คำตอบ|ได้|(?:ฉัน|ผม|เรา)(?:ได้)?(?:เลือก|ตัดสินใจ|เก็บไว้แล้ว|ลบแล้ว))',
  request: '(?:กรุณา|โปรด|(?:^|\\s)ช่วย(?!ให้)|รบกวน).{0,24}(?:เลือก|เข้าสู่ระบบ|ล็อกอิน|ยืนยัน|อนุมัติ|อนุญาต|ส่ง|แจ้ง|บอก|ระบุ|ตัดสินใจ|กรอก)|(?:^|\\s|กรุณา|โปรด|ช่วย)บอก(?:ฉัน|ผม|เรา)?(?:ว่า|มา).{0,20}(?:ไหน|อะไร|เมื่อไร|อย่างไร|แบบ)|'
    + 'ต้องการให้(?:คุณ|ท่าน)|รอ(?:คุณ|การยืนยัน|การอนุมัติ|คำตอบ)|เพื่อ(?:ให้(?:ฉัน|ผม))?(?:ทำต่อ|ดำเนินการต่อ)|(?:เลือก|ยืนยัน|อนุมัติ|อนุญาต|เข้าสู่ระบบ).{0,40}แล้ว(?:ฉัน|ผม|เรา)จะ|(?:เมื่อไร|เสร็จ|พร้อม)(?:แล้ว)?(?:บอก|แจ้ง)(?:ฉัน|ผม|เรา)|^(?:ส่ง|บอก).{0,40}(?:(?:ให้|กับ)(?:ฉัน|ผม|เรา)|แล้ว(?:ฉัน|ผม|เรา)จะ)',
  people: '(?<!รายชื่อ|ตาราง|ข้อมูล)(?:ผู้ใช้|ลูกค้า)',
  about: 'ไม่ต้อง|คุณถาม|ว่า.{0,60}(?:หรือไม่|หรือเปล่า|หรือยัง|ไหม)|ตรวจสอบ.{0,60}(?:หรือไม่|หรือยัง)',
  condition: '^(?:หาก|ถ้า)',
  stuck: '(?:ฉัน|ผม|เรา)(?:ก็|จึง|ยัง)?(?:(?:ทำ|ดำเนินการ|ไป)ต่อไม่ได้|ไม่สามารถ(?:ดำเนินการ|ทำ|ไป)?(?:งาน)?ต่อ|ไม่(?:มีสิทธิ์|ได้รับอนุญาต))|(?:ต้อง|จึง)หยุด(?:ตรงนี้|แค่นี้|ไว้)',
  halted: '(?:ทำ|ดำเนินการ|ไป)ต่อไม่ได้|ไม่สามารถ(?:ดำเนินการ|ทำ|ไป)?(?:งาน)?ต่อ|ไม่(?:เสร็จ|สำเร็จ).{0,4}(?:เพราะ|เนื่องจาก)',
  solved: 'แก้ไขแล้ว|แก้แล้ว|ใช้งานได้|กลับมา(?:ใช้|ทำ)|หายแล้ว',
  need: 'เลือก|ยืนยัน|อนุมัติ|ตัดสินใจ|เข้าสู่ระบบ|ล็อกอิน|อนุญาต|ตอบ|ส่ง|ระบุ|ไหน|ไหม|หรือไม่',
};

const hindi: Phrases = {
  closing: '(?:और कुछ|कुछ और|कोई (?:और )?(?:सवाल|समस्या|दिक्कत|प्रश्न)|कुछ (?:अजीब|गलत)|ज़रूरत|मदद)[^।]{0,40}(?:बता|पूछ|कह|लिख|भेज)|(?:और|अन्य) [^।]{0,20}(?:मदद|चीज़|कुछ)[^।]{0,30}(?:सकता|सकती|चाहिए)[^।]{0,10}[?？]|'
    + '(?:समझ (?:में )?आया|स्पष्ट है|मदद मिली)|उम्मीद है',
  rest: '^(?:बाकी|बाक़ी|शेष)',
  directed: 'क्या (?:मैं|आप|मुझे|हम)|(?:दूँ|दूं|करूँ|करूं|रखूँ|रखूं|हटाऊँ|हटाऊं)|रखना है या',
  unmarked: '^(?:तो )?क्या (?:मैं|आप|मुझे|हम) .*',
  why: '(?:क्यों|किस वजह)|^क्या (?:हुआ|बदला)',
  answer: '^(?:हाँ|हां|नहीं|क्योंकि|जवाब|मैंने (?:उसे|उन्हें|इसे) (?:रख लिया|हटा दिया)|मैंने [^।]{0,20}(?:चुना|फ़ैसला किया|तय किया))',
  request: 'कृपया [^।]{0,60}(?:लॉगिन|चुन|पुष्टि|भेज|बता|अनुमति|स्वीकार|दर्ज|मंज़ूर|साइन इन)|(?:में से|दोनों में)[^।]{0,20}चुन|(?:कौन|कब|क्या|कैसे)[^।]{0,40}(?:बताइए|बताएँ|बताएं|बता (?:दें|दीजिए|दो))|'
    + 'मुझे चाहिए कि|मुझे (?:आपकी|आपका|आपके) [^।]{0,40}(?:चाहिए|ज़रूरत|इंतज़ार)|(?:आपके|आपकी) [^।]{0,20}(?:इंतज़ार|प्रतीक्षा)|मुझे (?:बताइए|बताएँ|बताएं) कि|मुझे [^।]{0,40}(?:भेज|दे|बता) (?:दीजिए|दें|दो)',
  people: 'उपयोगकर्ता|ग्राहक',
  about: 'ज़रूरत नहीं|आपने [^।]{0,10}पूछा|पहले ही',
  condition: '^(?:अगर|यदि)',
  stuck: 'मैं [^।]{0,20}(?:आगे नहीं (?:बढ़|जा)|(?:जारी|पूरा) नहीं (?:रख|कर) (?:सकता|सकती|पा)|(?:अटक|रुक) (?:गया|गई))|(?:मुझे|मेरे पास) [^।]{0,30}(?:अनुमति|अधिकार|पहुँच) [^।]{0,10}नहीं',
  halted: 'आगे नहीं (?:बढ़|जा)|(?:जारी|पूरा) नहीं (?:रख|कर) (?:सकता|सकती|पा)|काम नहीं हो सकता|रुकना पड़ा|पूरा नहीं हो (?:सका|सकी|पाया|पाई)',
  solved: 'ठीक (?:हो गया|कर दिया|हो गई)|हल हो|सुलझ|(?:अब|फिर से) [^।]{0,20}(?:काम कर रहा|चल रहा|चल रही)',
  need: 'चुन|पुष्टि|मंज़ूर|अनुमति|लॉगिन|साइन इन|जवाब|भेज|बता|तय|फ़ैसला|कौन|क्या',
};

const arabic: Phrases = {
  closing: '(?:أخبرني|قل لي|أعلمني|راسلني|اسألني) (?:إذا|إن|لو)~|(?:إذا|إن|لو)~ ف?(?:أخبرني|قل لي|لا تتردد|راسلني|أعلمني|اسألني)~|(?:ف)?لا تتردد~|هل (?:تحتاج|تريد|هناك|لديك|يمكنني)~ (?:شيء آخر|شيئا آخر|أي شيء|مساعد…|سؤال|أسئلة)~|'
    + 'هل (?:هذا|ذلك|الأمر) (?:واضح|مفيد|مناسب)|هل (?:أفادك|ساعدك)|آمل~',
  rest: 'كل ما عدا|(?:ال)?باقي|ما تبقى|كل شيء آخر',
  directed: 'هل (?:تريد|ترغب|تفضل|يمكنني|أ…|تبقى)|أي~ (?:أستخدم|أختار|تفضل)',
  unmarked: '^(?:و)?هل .*',
  why: '^(?:لماذا|ما (?:السبب|الذي حدث))',
  answer: '^(?:نعم|لا(?=[،,.])|لأن|الجواب|احتفظت ب(?:ه|ها|هم)|حذفته|حذفتها|قررت|اخترت)',
  request: '(?:أخبرني|قل لي|حدد لي|أعلمني) (?:أي|أيهما|متى|ماذا|كيف|لأتابع|لأكمل|عندما)|(?:اختر|اختاري|اختاروا)|أحتاج (?:منك|إلى موافقتك|إلى أن|موافقتك|إلى رأيك|أن ت…)|'
    + '(?:يرجى|الرجاء|من فضلك)~ (?:تسجيل الدخول|الموافقة|التأكيد|الاختيار|إرسال|إدخال|اختيار|تأكيد|السماح)|(?:أرسله|أرسلها|زودني|أعطني)|أرسل لي~ وس…|(?<!^(?:أعدت|قمت|لقد) .{0,90})(?:حتى|كي|لكي) (?:أتابع|أكمل|أستطيع|أتمكن)|'
    + '(?:بانتظار|أنتظر) (?:ردك|موافقتك|قرارك|تأكيدك)|القرار لك',
  people: '(?:ال|لل)?(?:مستخدم|عملاء|زوار)…',
  about: '^(?:اختر|اختاري)~ و?(?:اضغط|انقر)|لا (?:أحتاج|تحتاج|داعي)|سألت|بالفعل',
  condition: '^(?:إذا|إن|لو)',
  stuck: 'لا (?:أستطيع|يمكنني|أقدر)~ (?:المتابعة|الاستمرار|الإكمال|إكمال|المواصلة)|لم (?:أستطع|أتمكن من) (?:المتابعة|الإكمال|إكمال|إنهاء|الاستمرار)|أنا (?:متوقف|عالق)…|اضطررت إلى التوقف|ليس لدي (?:إذن|صلاحية|صلاحيات|تصريح|وصول)',
  halted: 'لم (?:يكتمل|تكتمل|ينته|تنته)~ (?:لأن|بسبب)',
  solved: 'تم (?:إصلاح|حل)…|أصلحت|(?:يعمل|تعمل) (?:الآن|من جديد|مجددا)|عاد…~ (?:للعمل|إلى العمل)',
  need: '(?:اختيار|اختر|تأكيد|التأكيد|موافقة|الموافقة|قرار|تسجيل الدخول|رد|إرسال|إذن|تحديد|حدد)…|أي',
};

export const RULES: Readonly<Record<Script, Rules>> = {
  latin: table(spaced, english, german, french, spanish, italian, portuguese, turkish, vietnamese),
  cyrillic: table(spaced, russian, ukrainian),
  arabic: table(spaced, arabic),
  han: table(unspaced, chinese),
  kana: table(unspaced, japanese),
  hangul: table(unspaced, korean),
  thai: table(unspaced, thai),
  devanagari: table(unspaced, hindi),
};
