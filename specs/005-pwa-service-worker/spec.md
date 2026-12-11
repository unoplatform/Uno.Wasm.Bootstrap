# Feature Specification: PWA Service Worker Caching

**Created**: 2026-10-02
**Status**: In Progress

## Overview

When a PWA manifest is set, the bootstrapper registers a service worker (`src/Uno.Wasm.Bootstrap/Embedded/service-worker.js`) so the app starts and runs offline, and survives a flaky network. User-facing documentation is in `doc/features-pwa.md`.

## Behavior

### Registration

- The worker is registered when a PWA manifest is set and `WasmShellEnableServiceWorker` is not `false` (default `true`); `uno-config.js` carries the result as `enable_pwa`. With the property `false`, the manifest, its link in `index.html` and `service-worker.js` are still published, `offline_files` is empty, and no registration is attempted.
- Registration starts 3 seconds after the app has started, when the browser is idle, and is skipped when a worker already controls the page.
- A failed registration (a rejected `register()` call, or `navigator.serviceWorker` throwing in an opaque origin) is logged as a warning naming `WasmShellEnableServiceWorker`. It never surfaces as an uncaught error or an unhandled rejection, and the app keeps running without offline support.
- A worker registered by an earlier deployment is not unregistered when the property is turned off: it keeps handling the app's requests and updating itself from each deployment until the app unregisters it (`navigator.serviceWorker.getRegistrations()`, then `unregister()`).

### Cache strategies

- **Immutable files** are served cache-first, and fetched from the network only on a miss. Immutable means everything under the `package_<hash>` folder and the fingerprinted `_framework` files (`name.<10 chars>.ext`).
- **Other app files** (`index.html`, `uno-config.js`, ...) are served network-first. The network gets 4 seconds to answer, including reading the whole body. On failure, timeout or a truncated body, the cached copy is used (ignoring the query string); if there is none, the request is retried `UNO_BOOTSTRAP_FETCH_RETRIES` times (default 1) with exponential backoff, each retry reading the whole body without a time limit, then answered with a `503`. Responses with a null-body status (`204`, `205`, ...) are passed through without a body.
- Only same-origin `GET` requests for the app's own files are handled: the app root, `index.html`, `uno-config.js`, the `offline_files`, and anything under the package folder or `_framework/`. Every other request (API calls, streams, deep-link navigations) goes to the browser untouched, so it is never cut off by the timeout, cached, or replayed for a different query.
- App files are cached as the app uses them, unless the response says `Cache-Control: no-store`. Those cache writes are kept alive with `event.waitUntil`, so the worker isn't stopped before they complete.
- When `UNO_BOOTSTRAP_DEBUGGER_ENABLED` is `True`, the worker never caches anything.

### Install and background precache

- On install, the worker caches only the files needed to start: the app root, `uno-config.js`, `dotnet.js`, the package `.js`/`.css` files and the assemblies/runtime files listed in the boot config. A boot config failure is logged and does not fail the install.
- The bootstrapper sends `uno-precache` once the app is running. The worker then caches the remaining `offline_files`, 3 at a time, skipping files already cached and files matching an exclusion. Messages from several tabs share one run.
- On activate, caches from other versions are deleted and the worker claims its clients.

### Exclusions (`WasmShellPWAPrecacheExclude`)

A `;`-separated list of globs matched against the end of the file path, case-insensitively. `*` matches within a path segment, `**` across segments. Excluded files are not background-precached but are still cached when the app fetches them.

## Validation

`src/Uno.Wasm.Tests.ServiceWorker` publishes the RayTracer sample, serves it with a switchable network and checks, with Puppeteer:

- The worker takes control and the background precache settles.
- Excluded files are not precached, and every other offline file is cached.
- An excluded file is cached when fetched, then served with the network offline.
- The app reloads with the network offline, and on a flaky network where each file's first request is reset mid-body.

`registration.js` in the same folder checks, in a fresh browser profile each time, that:

- the default publish registers the worker;
- a publish with `WasmShellEnableServiceWorker=false` keeps the manifest link and attempts no registration;
- when `service-worker.js` answers 404, or `navigator.serviceWorker` throws, the app keeps running and the failure is reported as a warning, with no page error or unhandled rejection.
