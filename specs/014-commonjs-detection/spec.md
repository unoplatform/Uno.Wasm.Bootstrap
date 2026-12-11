# Feature Specification: CommonJS Detection for App Dependencies

**Created**: 2026-12-11
**Status**: Implemented
**Input**: Bug fix: a page whose user agent names Electron, but which has no Node integration (a VS Code webview, a sandboxed Electron renderer), failed to load the app's JavaScript dependencies.

## Overview

The bootstrapper loads the app's `uno_dependencies` with RequireJS (AMD) in a browser, and with Node's `require` (CommonJS) when Node is available: under Node.js, and in an Electron renderer with Node integration. It used to choose CommonJS whenever the user agent contained `Electron`, which is also true of Electron pages that have no Node at all. There, `require` is RequireJS's, its synchronous form throws for a module that isn't loaded yet, and the app never starts.

The choice now rests on the environment itself: CommonJS is used when the page has a Node process (`process.versions.node`).

## Functional Requirements

**FR-1**: The bootstrapper SHALL load `uno_dependencies` with CommonJS only when a Node process is present (`Bootstrapper.ENVIRONMENT_IS_NODE`) and `uno_shell_mode` is not `BrowserEmbedded`.

**FR-2**: The user agent SHALL NOT affect the choice of module system.

**FR-3**: With `uno_shell_mode` set to `BrowserEmbedded`, dependencies SHALL be loaded with RequireJS, as before.

## Non-Goals

- Changing how dependencies are loaded under Node.js or in an Electron renderer with Node integration: both have a Node process, so they keep CommonJS.
- Detecting Electron for any other purpose.

## Edge Cases

- An Electron renderer with `nodeIntegration` enabled and `contextIsolation` disabled exposes `process` (with `process.versions.node`) and Node's `require` to the page, so it keeps CommonJS.
- An Electron renderer without Node integration, or with context isolation, has no `process` in the page and now uses RequireJS like any browser page.
- In Electron 39, a renderer with Node integration and without context isolation doesn't start a .NET 10 app with or without this change: the .NET runtime itself takes the page for Node.js and fails to import `process`. The bootstrapper's choice there (CommonJS) is unchanged.
- Apps that set `uno_shell_mode` to `BrowserEmbedded` only to avoid the user agent test keep working, and no longer need to.

## Validation

`src/Uno.Wasm.Tests.ElectronUserAgent` serves the published RayTracer sample, whose `image.js` dependency fills `#results`, and checks with Puppeteer that the app starts without a page error:

- with the browser's own user agent;
- with an Electron user agent;
- with an Electron user agent and `uno_shell_mode` rewritten to `BrowserEmbedded`.
