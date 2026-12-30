# B2B Entity & Counterparty Intelligence (GLEIF + SEC + USAspending + OpenFDA)

Verify companies in **one API or MCP tool call**. This lightweight, pure-HTTP Apify Actor fuses **four official public registries** into a single normalized KYB/due-diligence dossier with deterministic risk flags and verifiable source citations.

Zero headless browser overhead. Zero proxy fees. No dossier fee on unmatched queries (Apify's `$0.00005` actor-start fee applies per run).

> **Scope note:** Queries GLEIF LEI, SEC EDGAR, USAspending, and OpenFDA only. It does **not** perform sanctions, PEP, or watchlist screening -- pair with **Global Sanctions Screener** below for full KYB coverage.

## What It Solves

Compliance teams, B2B sales ops workflows, procurement analysts, and autonomous AI agents typically have to integrate four inconsistent government APIs (REST filters, ticker-to-CIK mappings, POST award searches, and 404-as-empty recall endpoints). This Actor consolidates all four behind one clean JSON schema:

1. **GLEIF Global LEI Registry** — Legal Entity Identifier (`LEI`), legal status, registration status (`ISSUED` / `LAPSED`), jurisdiction, legal & HQ addresses, renewal date, managing LOU.
2. **SEC EDGAR** — `CIK`, tickers, exchanges, `EIN`, SIC industry code, state of incorporation, and up to 5 latest filing links (`10-K`, `10-Q`, `8-K`, `Form D`, `4`, etc.).
3. **USAspending Federal Awards** — 5-year US federal contract award footprint (`awardCount`, `totalAwardAmountUsd`, top awarding agencies, latest award date, award links).
4. **OpenFDA Enforcement Recalls** — Drug, device, and food enforcement recalls (`totalEnforcements`, `classICount`, recent recall reasons, classification, and report dates).

## Transparent Pay-Per-Event Pricing

| Event | Price (USD) | When Charged |
| :--- | :--- | :--- |
| `apify-actor-start` | `$0.00005` | Once per run start |
| `entity-dossier` (Primary) | `$0.025` | Only when at least **1** official registry matches the entity (no dossier fee for not-found or invalid input) |
| `deep-regulatory-check` | `$0.01` | Only when a matched entity returns verified SEC filings or OpenFDA recall records without source error (typical matched public-company cost: `$0.035`) |

## Copy-Paste Input Example

Typical public-company cost with `includeRecentFilings: true` or `includeRecallFlags: true` is `$0.035` per matched entity (`$0.025` `entity-dossier` + `$0.01` `deep-regulatory-check`), plus `$0.00005` run start.

```json
{
  "entityNames": ["Apple Inc", "Pfizer Inc"],
  "sources": ["gleif", "sec_edgar", "usaspending", "openfda"],
  "maxMatchesPerSource": 3,
  "includeRecentFilings": true,
  "includeRecallFlags": true,
  "maxEntities": 25
}
```

You can also query directly by `leis` (20-char LEI codes) or `ciks` (SEC Central Index Keys); when resolved to a legal name, the Actor automatically enriches USAspending and OpenFDA.

## Sample Output Dossier

```json
{
  "query": "Pfizer Inc",
  "queryType": "name",
  "matched": true,
  "canonicalName": "PFIZER INC.",
  "identifiers": {
    "lei": "765LHXWGK1KXCLTFYQ30",
    "cik": "0000078003",
    "tickers": ["PFE"],
    "ein": "135315170"
  },
  "jurisdiction": "US-DE",
  "entityStatus": "ACTIVE",
  "riskLevel": "LOW",
  "riskScore": 12,
  "completenessScore": 100,
  "federalAwardTotalUsd": 32991631033.98,
  "fdaEnforcementCount": 163,
  "sourcesChecked": ["gleif", "sec_edgar", "usaspending", "openfda"],
  "sourcesMatched": ["gleif", "sec_edgar", "usaspending", "openfda"],
  "riskFlags": ["FDA_ENFORCEMENT_HISTORY:163"],
  "citations": [
    { "source": "gleif", "url": "https://search.gleif.org/#/record/765LHXWGK1KXCLTFYQ30" },
    { "source": "sec_edgar", "url": "https://www.sec.gov/edgar/browse/?CIK=0000078003" },
    { "source": "usaspending", "url": "https://www.usaspending.gov/award/CONT_AWD_W58P0522C0001_9700_-NONE-_-NONE-" },
    { "source": "openfda", "url": "https://api.fda.gov/drug/enforcement.json?search=recalling_firm%3A%22pfizer%22&limit=5" }
  ]
}
```

## AI Agent & MCP Usage

This Actor runs with **Limited permissions**, zero browser memory bloat (`128–512 MB`), and deterministic structured output suitable for Claude, ChatGPT, n8n, Make, or the Apify MCP Server.

- Pair with `includeRecentFilings: true` and `includeRecallFlags: true` for automated vendor onboarding checks.
- Every record includes exact official `citations` URLs and an ISO `fetchedAt` timestamp so downstream LLMs can audit facts directly.

## Free-Plan Handling

Users on Apify's Free plan can test up to **5 entities per run** cleanly without errors. Runs exceeding 5 entities automatically cap at 5 with an informational log message.

## Data Sources & Disclaimer

All data is retrieved live on demand from public official endpoints:
- GLEIF Public API (`api.gleif.org`)
- U.S. SEC EDGAR (`www.sec.gov` / `data.sec.gov`)
- USAspending API (`api.usaspending.gov`)
- U.S. FDA OpenFDA API (`api.fda.gov`)

This tool provides automated public-record aggregation and deterministic flags for research and workflow enrichment only. It does not constitute legal, financial, or regulatory compliance advice.

## Apify MCP Server Config

Use this Actor directly as an MCP tool in Claude, Cursor, or any MCP client:

```json
{
  "mcpServers": {
    "apify": {
      "url": "https://mcp.apify.com/?actors=straightforward_quicklime_xfp/b2b-entity-intel",
      "headers": {
        "Authorization": "Bearer YOUR_APIFY_TOKEN"
      }
    }
  }
}
```

## Related B2B Compliance & Intelligence Actors

| Actor | Best For | Primary Price |
| :--- | :--- | :--- |
| [B2B Entity & Counterparty Intelligence](https://apify.com/straightforward_quicklime_xfp/b2b-entity-intel) | GLEIF LEI + SEC EDGAR + USAspending + OpenFDA KYB dossier | `$0.025` / entity |
| [Global Sanctions Screener](https://apify.com/straightforward_quicklime_xfp/global-sanctions-screener) | OFAC SDN, Non-SDN, UN & UK FCDO watchlist screening | `$0.015` / check |
| [US Bank Risk & Failure Intelligence](https://apify.com/straightforward_quicklime_xfp/us-bank-risk-intel) | FDIC BankFind financials, failures, GLEIF & SEC holding-co checks | `$0.02` / bank |
| [EU, UK & US Public Tenders & Federal Contracts](https://apify.com/straightforward_quicklime_xfp/eu-us-tender-intel) | EU TED v3, UK OCDS 1.1 & US federal procurement search | `$0.005` / record |
| [SEC Form D Fundraising & Form 4 Insider Leads](https://apify.com/straightforward_quicklime_xfp/sec-form-d-leads) | Live private-placement fundraising & insider transaction leads | `$0.01` / lead |
