import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { I18nManager, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type TextStyle, type TextLayoutEventData, type NativeSyntheticEvent } from 'react-native';
import { ArrowUpLeft, ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { QUOTE_PREVIEW_LINES, visibleQuote } from '../../chat/messageQuote';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Space } from '../../theme/tokens';

export const USER_MESSAGE_PREVIEW_LINES = 6;
const QUOTE_RULE = 2;
const QUOTE_LOOKUP_SPACE = IconSize.sm + Space.xs;
type Measurement = Readonly<{ text: string; width: number; fontSize: number; fontScale: number; lookupSpace: number }>;
type Disclosure = Measurement & Readonly<{ long: boolean; expanded: boolean }>;
const UNMEASURED = null;

function sameMeasurement(a: Measurement | null | undefined, b: Measurement): boolean {
  return Boolean(a && a.text === b.text && a.width === b.width && a.fontSize === b.fontSize
    && a.fontScale === b.fontScale && a.lookupSpace === b.lookupSpace);
}

/** Conversation-owned state, with subscriptions per row so measuring history does not redraw the list. */
function createDisclosureStore() {
  const entries = new Map<string, Disclosure>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    read: (id: string) => entries.get(id),
    subscribe(id: string, listener: () => void) {
      const row = listeners.get(id) ?? new Set();
      row.add(listener);
      listeners.set(id, row);
      return () => { row.delete(listener); if (!row.size) listeners.delete(id); };
    },
    write(id: string, entry: Disclosure) {
      const previous = entries.get(id);
      if (sameMeasurement(previous, entry) && previous?.long === entry.long && previous.expanded === entry.expanded) return;
      entries.set(id, entry);
      listeners.get(id)?.forEach(listener => listener());
    },
  };
}
type DisclosureStore = ReturnType<typeof createDisclosureStore>;
type FindQuote = (id: string, text: string) => void;
const DisclosureContext = createContext<{ store: DisclosureStore; onToggle: () => void; findQuote?: FindQuote } | null>(null);

export function UserMessageDisclosureProvider({ scope, onToggle, onFindQuote, children }: Readonly<{
  scope: string; onToggle: () => void; onFindQuote?: FindQuote; children: React.ReactNode;
}>): React.JSX.Element {
  const store = useMemo(createDisclosureStore, [scope]);
  // A delayed tap must never open an equal-looking row in a different chat.
  const handler = useMemo<{ current?: FindQuote }>(() => ({}), [store]);
  useLayoutEffect(() => {
    handler.current = onFindQuote;
    return () => { handler.current = undefined; };
  }, [handler, onFindQuote]);
  const available = !!onFindQuote;
  const value = useMemo(() => ({
    store, onToggle,
    findQuote: available ? (id: string, text: string) => handler.current?.(id, text) : undefined,
  }), [available, handler, store, onToggle]);
  return <DisclosureContext.Provider value={value}>{children}</DisclosureContext.Provider>;
}

/** Each hidden probe gets one more line than its corresponding native preview. */
export function UserMessageText({ id, text, width, fontSize, fontScale, color, textStyle, selectable = false, meta, metaSpacer, onLongPress, longPressDelay, allowQuoteLookup, find }: Readonly<{
  id: string;
  text: string;
  /** Maximum bubble content width; independent of the short bubble's intrinsic width. */
  width: number;
  fontSize: number;
  fontScale: number;
  color: string;
  textStyle: StyleProp<TextStyle>;
  selectable?: boolean;
  meta?: React.ReactNode;
  metaSpacer?: React.ReactNode;
  onLongPress?: () => void;
  longPressDelay?: number;
  allowQuoteLookup?: boolean;
  find?: { start: number; end: number; inverse: string; onPosition: (top: number) => void };
}>): React.JSX.Element {
  const context = useContext(DisclosureContext);
  const fallbackStore = useMemo(createDisclosureStore, []);
  const store = context?.store ?? fallbackStore;
  const { t } = useTranslation('chat');
  const quoted = useMemo(() => visibleQuote(text), [text]);
  const note = quoted?.note ?? text;
  const quoteSize = Math.round(fontSize * FontSize.secondary / FontSize.body);
  const quoteStyle = useMemo(() => [textStyle, {
    fontSize: quoteSize, lineHeight: Math.round(quoteSize * 1.4),
  }], [quoteSize, textStyle]);
  const findQuote = allowQuoteLookup && quoted && !quoted.source ? context?.findQuote : undefined;
  const lookupSpace = findQuote ? QUOTE_LOOKUP_SPACE : 0;
  const interactive = !!findQuote && !selectable;
  const QuoteIcon = I18nManager?.isRTL ? ArrowUpRight : ArrowUpLeft;
  const measurement = useMemo(() => ({ text, width, fontSize, fontScale, lookupSpace }), [text, width, fontSize, fontScale, lookupSpace]);
  const currentMeasurement = useRef(measurement);
  currentMeasurement.current = measurement;
  const subscribe = useCallback((listener: () => void) => store.subscribe(id, listener), [id, store]);
  const getSnapshot = useCallback(() => {
    const entry = store.read(id);
    return sameMeasurement(entry, measurement) ? entry! : UNMEASURED;
  }, [id, measurement, store]);
  const disclosure = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const previous = store.read(id);
  const current = disclosure ?? (previous?.text === text ? previous : null);
  const long = current?.long ?? false;
  const expanded = long && current?.expanded === true;
  // Expand this one message once. A reader's later collapse takes precedence.
  const revealed = useRef<((top: number) => void) | null>(null);
  useLayoutEffect(() => {
    if (!find || find.end <= find.start || !disclosure?.long || revealed.current === find.onPosition) return;
    revealed.current = find.onPosition;
    if (!disclosure.expanded) store.write(id, { ...disclosure, expanded: true });
  }, [disclosure, find, id, store]);
  // A quote's source, reference and note each start at their own native y.
  // Either layout event can arrive first. Only measure the selected block.
  const hit = find && find.end > find.start && disclosure && (!long || expanded) ? find : undefined;
  const position = useMemo(() => {
    if (!hit) return;
    const { start, end, onPosition } = hit;
    const offset = !quoted || start < quoted.referenceAt ? 0
      : start < quoted.noteAt ? quoted.referenceAt : quoted.noteAt;
    let blockTop: number | undefined = offset ? undefined : 0;
    let lineTop: number | undefined;
    const report = () => {
      if (blockTop !== undefined && lineTop !== undefined) onPosition(blockTop + lineTop);
    };
    return { offset, start: start - offset, end: end - offset, events: {
      onLayout: (event: LayoutChangeEvent) => { blockTop = event.nativeEvent.layout.y; report(); },
      onTextLayout: (event: NativeSyntheticEvent<TextLayoutEventData>) => {
        let length = 0;
        for (const line of event.nativeEvent.lines) {
          length += line.text.length;
          if (length > start - offset) { lineTop = line.y; report(); break; }
        }
      },
    } };
  }, [hit?.start, hit?.end, hit?.onPosition, quoted]);
  const highlight = (body: string, at: number) => {
    if (!hit || !position || position.offset !== at) return body;
    const { start, end } = position;
    return <>{body.slice(0, start)}<Text testID="user-message-hit"
      style={{ backgroundColor: color, color: hit.inverse }}>{body.slice(start, end)}</Text>{body.slice(end)}</>;
  };
  const noteAt = quoted?.noteAt ?? 0;
  // The quote and the comment wrap independently. A single disclosure opens
  // both. Ignore delayed probes for a recycled row or a different text size.
  const probes = useRef<{ measurement: Measurement; note?: boolean; reference?: boolean } | null>(null);
  const measure = useCallback((event: NativeSyntheticEvent<TextLayoutEventData>, reference = false) => {
    if (currentMeasurement.current !== measurement || !event.nativeEvent.lines.length) return;
    if (probes.current?.measurement !== measurement) probes.current = { measurement };
    const measured = probes.current;
    if (reference) measured.reference = event.nativeEvent.lines.length > QUOTE_PREVIEW_LINES;
    else measured.note = event.nativeEvent.lines.length > USER_MESSAGE_PREVIEW_LINES;
    if (measured.note === undefined || (quoted && measured.reference === undefined)) return;
    const previous = store.read(id);
    store.write(id, {
      ...measurement,
      long: measured.note || Boolean(measured.reference),
      expanded: previous?.text === text && previous.expanded,
    });
  }, [id, measurement, store, text, quoted]);
  const toggle = () => {
    if (!disclosure) return;
    context?.onToggle();
    store.write(id, { ...disclosure, expanded: !expanded });
  };
  const Icon = expanded ? ChevronUp : ChevronDown;
  const label = expanded ? t('Collapse message') : t('Expand message');
  return (
    <View style={[styles.body, long ? { width } : null]}>
      {quoted ? (
        <View style={[styles.quote, { borderStartColor: color, paddingEnd: lookupSpace }]}>
          {quoted.source ? <Text testID={`user-message-source-${id}`} selectable={selectable}
            key={position?.offset === 0 ? hit?.start : undefined} {...(position?.offset === 0 ? position.events : {})}
            style={[quoteStyle, styles.source]}>{highlight(quoted.source, 0)}</Text> : null}
          <Text testID={`user-message-quote-${id}`} selectable={selectable} style={quoteStyle}
            accessible={interactive ? false : undefined} importantForAccessibility={interactive ? 'no' : 'auto'}
            key={position?.offset === quoted.referenceAt ? hit?.start : undefined}
            {...(position?.offset === quoted.referenceAt ? position.events : {})}
            accessibilityActions={onLongPress ? [{ name: 'longpress' }] : undefined}
            onAccessibilityAction={onLongPress ? event => { if (event.nativeEvent.actionName === 'longpress') onLongPress(); } : undefined}
            textBreakStrategy="simple" numberOfLines={expanded ? undefined : QUOTE_PREVIEW_LINES}
            ellipsizeMode="tail">{highlight(quoted.reference, quoted.referenceAt)}</Text>
          {interactive ? (
            <Pressable testID={`user-message-lookup-${id}`} accessibilityRole="button"
              accessibilityLabel={quoted.reference} accessibilityHint={t('Find quote in earlier messages')}
              onPress={() => findQuote(id, text)} delayLongPress={longPressDelay} onLongPress={onLongPress}
              accessibilityActions={onLongPress ? [{ name: 'longpress' }] : undefined}
              onAccessibilityAction={onLongPress ? event => { if (event.nativeEvent.actionName === 'longpress') onLongPress(); } : undefined}
              style={({ pressed }) => [styles.lookup, { opacity: pressed ? 0.55 : 1 }]}>
              <QuoteIcon size={IconSize.sm} color={color} strokeWidth={1.75} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <Text testID={`user-message-text-${id}`} selectable={selectable} style={textStyle}
        key={position?.offset === noteAt ? hit?.start : undefined} {...(position?.offset === noteAt ? position.events : {})}
        accessibilityActions={onLongPress ? [{ name: 'longpress' }] : undefined}
        onAccessibilityAction={onLongPress ? event => { if (event.nativeEvent.actionName === 'longpress') onLongPress(); } : undefined}
        textBreakStrategy="simple" numberOfLines={expanded || disclosure?.long === false ? undefined : USER_MESSAGE_PREVIEW_LINES} ellipsizeMode="tail">
        {highlight(note, noteAt)}{long ? null : metaSpacer}
      </Text>
      {!disclosure ? <Text testID={`user-message-measure-${id}`} accessible={false} accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants" pointerEvents="none"
        style={[textStyle, styles.measurement, { width }]} textBreakStrategy="simple"
        numberOfLines={USER_MESSAGE_PREVIEW_LINES + 1} onTextLayout={event => measure(event)}>{note}</Text> : null}
      {quoted && !disclosure ? <Text testID={`user-message-quote-measure-${id}`} accessible={false} accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants" pointerEvents="none" textBreakStrategy="simple"
        style={[quoteStyle, styles.measurement, { width: Math.max(0, width - QUOTE_RULE - Space.sm - lookupSpace) }]}
        numberOfLines={QUOTE_PREVIEW_LINES + 1} onTextLayout={event => measure(event, true)}>{quoted.reference}</Text> : null}
      {long ? (
        <View testID={`user-message-footer-${id}`} style={styles.footer}>
          <Pressable testID={`user-message-toggle-${id}`} accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ expanded, disabled: selectable }} disabled={selectable}
            onPress={event => { event.stopPropagation(); toggle(); }} onLongPress={onLongPress}
            style={({ pressed }) => [styles.toggle, { opacity: pressed ? 0.65 : 1 }]}>
            <Text style={[styles.label, { color }]}>{label}</Text>
            <Icon size={14} color={color} strokeWidth={1.75} />
          </Pressable>
          {meta ? <View style={styles.footerMeta}>{meta}</View> : null}
        </View>
      ) : meta ? <View style={styles.metaOverlay}>{meta}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { position: 'relative' },
  quote: { borderStartWidth: QUOTE_RULE, paddingStart: Space.sm, marginBottom: Space.xs, opacity: 0.82 },
  lookup: { position: 'absolute', start: 0, end: 0, top: 0, bottom: 0, alignItems: 'flex-end' },
  source: { fontWeight: FontWeight.semibold },
  measurement: { position: 'absolute', top: 0, left: 0, opacity: 0 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Space.sm },
  toggle: { minHeight: ControlSize.floatingButton, minWidth: ControlSize.floatingButton, flexDirection: 'row', alignItems: 'center', gap: Space.xs, flexShrink: 1 },
  label: { fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontWeight: FontWeight.semibold, flexShrink: 1 },
  footerMeta: { marginStart: 'auto', paddingVertical: Space.xs },
  metaOverlay: { position: 'absolute', right: 0, bottom: 0 },
});
