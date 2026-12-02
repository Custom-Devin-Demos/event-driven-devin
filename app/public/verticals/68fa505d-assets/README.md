# Orange Business — Test d'éligibilité et devis assets

Source: https://www.orange-business.com/fr (home page, December 2026). The page reproduces its layout: black utility bar (Orange Pro, Orange Jobs, country selector, Assistance, Espace client) and black main navigation, split hero with the grey search panel ("Que cherchez-vous ?", popular searches) and a photo on the right, "Nos expertises à votre service" card carousel, analyst band, solutions, testimonials, key figures, black footer and the floating "Une question ? Nous contacter" button. The eligibility view (`#eligibilite`) adds the Internet & Réseaux eligibility test and quote request: photo stage on the left, offer / speed & site / verification steps on the right.

| File | Origin |
|------|--------|
| `logo-mark.svg` | Drawn for the mock (plain orange square, not the Orange Business logo) |
| `hero.jpg`, `expertises/*.jpg` | AI-generated photos made for the mock: no Orange photography, logos or brand marks |
| `offres/<offerId>.jpg` | One generated photo per offer, shown on the stage in step 1 |
| `sites/<siteId>.jpg` | One generated photo per customer site, shown on the stage from step 2 |

No original site scripts, images, fonts or analytics are included. Offers, prices, network coverage, the customer account and testimonials are fixtures. Asset URLs carry `?v=N`; bump it when an asset changes so devindemos.com does not serve a cached copy. All trademarks remain the property of their owners. Unlisted; nothing reaches Orange Business.

## Incident flow

1. Open `/orange-business` and click **Testez l'éligibilité de vos sites** (or go straight to `/orange-business#eligibilite`).
2. Keep the pre-selected **Evolution Platform**, press **continuer**; keep **1 Gbit/s** and the pre-selected **Siège social – Annecy** (nouveau), press **continuer**.
3. Press **vérifier l'éligibilité et recevoir mon devis**. The API returns HTTP 500 `OBS-ELIG-5021` / `TypeError: Cannot read properties of undefined (reading 'technologies')` and the page shows the failure panel with the quote reference.
4. Pick **Centre R&D – Grenoble** or **Plateforme logistique – Saint-Ouen-sur-Seine** and the same request returns a quote.
5. Root cause: the Annecy address carries the INSEE code of the commune déléguée Annecy-le-Vieux (74011); the coverage table only lists the commune nouvelle Annecy (74010) and `siteCoverage` never resolves it through `COMMUNES_DELEGUEES`.
6. The service captures Sentry telemetry and invokes the instant alert/session flow to #oncall-alerts (one alert per `ORANGE_BUSINESS_ALERT_COOLDOWN_MS`, default 60 s). `?reports=off` keeps the failure without alerting.
