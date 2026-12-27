# Pro plan management

Owner-authorized scope (2026-09-14): Settings → Clawket Pro → membership card opens the purchase surface for free and paid members. Monthly and annual members can change billing period or buy lifetime. Prices always come from the active RevenueCat offering. No pricing changes or release submission are part of this change.

## Catalog audit

Read from the signed-in RevenueCat project `a1dae9eb`. Current/default offering is `default` (`ofrng33ae98cfd7`), not the historical release checklist's `pro`. Both stores expose `$rc_monthly`, `$rc_annual`, `$rc_lifetime`, all attached to entitlement `Clawket Pro` (`entl0f8b002683`). These existing mappings require no changes.

| Package | App Store product | Google Play product/base plan |
| --- | --- | --- |
| Monthly | `com.p697.clawket.pro.monthly` | `com.p697.clawket.pro.monthly:monthly` |
| Annual | `com.p697.clawket.pro.yearly` | `com.p697.clawket.pro.monthly:yearly` |
| Lifetime | `com.p697.clawket.pro.buyout` | `com.p697.clawket.pro.lifetime` |

The iOS lifetime identifier is `buyout`; never replace it with the obsolete `.lifetime` checklist value. Analytics recognizes both store-specific lifetime identifiers. Existing historical annual-to-lifetime presentation/repurchase protection is preserved.

## Console audit and changes (2026-09-14)

- App Store: both recurring products are approved in group `21966828`; buyout is approved and non-consumable. After the owner adjusted the grouping, a fresh console read confirmed monthly and annual both at level 1 on 2026-09-14. The equal-access service-level configuration is complete; native store timing remains part of sandbox acceptance.
- Apple notifications: used RevenueCat's `Apply in App Store Connect` action, then independently read App Store App Information. Both Production Server URL and Sandbox Server URL point to this app's RevenueCat endpoint. In-app purchase and App Store Connect credentials show valid. Apple notification delivery and real refund processing remain part of sandbox acceptance; do not log the endpoint's secret path.
- Google Play: monthly/yearly are active auto-renewing base plans under the same subscription; lifetime has one active purchase option. Enabled and saved real-time developer notifications to the existing RevenueCat topic `projects/clawket/topics/Play-Store-Notifications`, including subscriptions, voided purchases and all one-time products. The console confirmed the save and the selected notification scope.
- Google Cloud: the existing `clawket` project has Pub/Sub enabled, the Play notification service account already has publisher access to the topic, and the active `RevenueCat-Subscriber-appcbb07b62f6` subscription pushes to RevenueCat. No API, IAM, credentials or topic modifications were needed. RevenueCat briefly displayed an API-enablement error linking to a different project (`clawket-493708`); delivery verification supersedes that initial diagnosis, not an unverified API change.
- End-to-end notification check: two Play test sends were reflected in RevenueCat's `Last received`, advancing from 2026-09-13 15:19 UTC to 15:44 UTC. Cloud metrics also showed push acknowledgements with no backlog. These are test notifications, not verified production purchase/refund transactions.
- RevenueCat catalog and entitlement mappings were retained. Its option to discover previously unknown purchases from notifications remains unchanged; app purchases continue through the SDK's existing identity/restore policy.
- The Clawket project in PostHog requires no event preregistration. Verify ingestion after running the updated app.
- The Google Payments merchant profile was reviewed without changing settings or submitting documents. Keep account details and follow-up in the private console. Customer purchase acceptance is a separate check.

## Purchase semantics

Completed purchase-status pages (verification pending, scheduled changes, and lifetime renewal guidance) separate Manage subscription and Done by 16 points, retaining primary/secondary emphasis and the safe-area inset.

- Explicit member navigation is separate from automatic launch/feature gates. The latter still return access immediately for Pro users. Members see their owned plan (marked `Current plan`, locked, raised on `surface` and never dimmed) plus every plan they can still move to; locked alternatives are omitted rather than greyed, so a lifetime owner sees one card. A purchasable alternative is initially selected where available. When the selection is the owned plan there is nothing to buy, so no checkout button or billing caption is rendered and store management is the only action; failure notices still render. If the owned plan cannot be matched to the catalog, the full locked catalog is shown as before.
- Refresh CustomerInfo before opening native checkout. Reject owned plans, foreign-store subscription changes, ambiguous recurring identity and family-shared recurring changes. No optimistic entitlement grant.
- Compare Android product plus base-plan identity. Within one subscription Google permits `WITHOUT_PRORATION` or `CHARGE_FULL_PRICE`; this app chooses the former (SDK 9.11.2 name `PRORATION_MODE.IMMEDIATE_WITHOUT_PRORATION`, value 3), with the old product's subscription ID. The new plan can become active immediately with charging at the next billing date. Across different subscription IDs use `PRORATION_MODE.DEFERRED` (value 6). Do not apply `DEFERRED` to the live same-product monthly/yearly catalog.
- Apple same-group, same-level changes between different durations take effect at renewal. The app presents store-confirmed timing rather than promising an immediate annual charge or a prorated refund.
- Internal purchase outcome `scheduled` means a successful recurring plan-change submission (including Google's next-billing-date mode), not revenue realization. Persist the returned actual entitlement. A store success retaining the old plan is not a new annual entitlement. The installed CustomerInfo API does not expose a reliable pending renewal product; pending changes are reviewed in the store, not invented from local state.
- Lifetime requires the selected product to be the active non-expiring entitlement. Historical non-subscription transactions alone do not prove current ownership after refunds. Lifetime checkout never carries a subscription replacement parameter.
- Preserve per-subscription renewal data separately from the winning entitlement. Display the original-subscription renewal warning before lifetime checkout and a persistent management completion screen afterwards. Buying lifetime does not cancel/refund the old subscription. Management opens RevenueCat's `managementURL` with official store fallback. Foreground refresh reconciles changes after returning.
- Cancellation is silent; pending payments and unconfirmed target access are not successes. Plan-change and lifetime-management completion screens remain dismissible and never run a stale feature continuation. Ordinary new Pro activation keeps the existing two-second success flow.

## Analytics

`paywall_plan_change_submitted` carries the existing package summary and paywall context; it is not an immediate-revenue event. `paywall_manage_subscription_tapped` records the store-management action. `paywall_purchase_succeeded` is reserved for verified activation. Both new events use the central privacy whitelist; no receipts, transaction IDs, purchase tokens or management URLs are captured. PostHog requires no preregistration to ingest them. Actual revenue must be reconciled with store/RevenueCat transactions.

## Verification

Automated regression covers actual catalog structures, both Android replacement modes, iOS period changes, current/lifetime/foreign-store locks, refunded history, overlapping lifetime and recurring renewal, refresh-before-purchase, cancellation/pending results, member navigation and reviewable completion UI. Tests do not charge a real account.

Native store acceptance must use sandbox/license-test accounts: monthly → annual, annual → monthly, monthly/annual → lifetime, cancel checkout, pending approval, restore on fresh install, return from subscription management, and reopen after renewal. Check current/next price and billing date in each store's confirmation. Verify original recurring renewal can be stopped after buyout and actual lifetime access survives subscription expiry. Run on both OpenClaw and Hermes connections without changing their transport or entitlement gate behavior.

References: [Apple subscriptions](https://developer.apple.com/app-store/subscriptions/), [Google replacement-mode restrictions](https://developer.android.com/google/play/billing/subscriptions), [RevenueCat subscription management](https://www.revenuecat.com/docs/subscription-guidance/managing-subscriptions), [RevenueCat non-subscriptions](https://www.revenuecat.com/docs/platform-resources/non-subscriptions), [Google notification setup](https://www.revenuecat.com/docs/platform-resources/server-notifications/google-server-notifications), [Apple notification setup](https://www.revenuecat.com/docs/platform-resources/server-notifications/apple-server-notifications).
