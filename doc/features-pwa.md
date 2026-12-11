---
uid: UnoWasmBootstrap.Features.PWA
---

# Support for PWA Manifest File

A **Progressive Web App** manifest link definition can be added to the index.html file's head:

- Use the `WasmPWAManifestFile` property to set the file name. Projects using the Uno.Sdk pick up `Platforms/WebAssembly/manifest.webmanifest` automatically and do not need the property.
- Add a [Web App Manifest file](https://docs.microsoft.com/en-us/microsoft-edge/progressive-web-apps-chromium/get-started#step-2---create-a-web-app-manifest).
- For projects that do not use the Uno.Sdk, ensure the build action is `Content` for this file so it gets copied to the output folder. The `UnoDeploy="Package"` mode (which is the default) must be used. This file must not be put in the `wwwroot` folder. Do not set a build action in Uno.Sdk projects.
- Create a set of icons using the [App Image Generator](https://www.pwabuilder.com/imageGenerator)

## Default `start_url` and `scope`

When the manifest does not define `start_url` or `scope`, the bootstrapper sets them to the value of `WasmShellWebAppBasePath` (`/` in projects using the Uno.Sdk, `./` otherwise). An application hosted under `/app/` therefore launches at `/app/` and scopes to it without repeating the path in the manifest. Values present in the manifest are kept as written.

iOS's support for home screen icon is optionally set by searching for a 1024x1024 icon in the PWA manifest. Not providing this image will make iOS generate a scaled-down screenshot of the application.

You can validate your PWA in the [chrome audits tab](https://developers.google.com/web/updates/2017/05/devtools-release-notes#lighthouse). If your PWA has all the appropriate metadata, the PWA installer will prompt to install your app.

## Offline support

When a PWA manifest is set, a service worker is registered a few seconds after the app has started, so that its downloads don't compete with the app's own.

- On install, it caches the files the app needs to start. Most come from the browser's HTTP cache, since the app just downloaded them.
- Once active, it caches the remaining published files in the background, a few at a time, so the app also works offline after the first visit.
- Files that never change (the `package_<hash>` folder and the fingerprinted `_framework` files) are served from the cache first. A dropped connection then can't break a visit when the files are already cached.
- The app's other files, like `index.html`, go to the network first. When the network fails or takes more than 4 seconds, the cached copy is used.
- The app's files are cached as it uses them. Requests for anything else, such as API calls, are not handled by the service worker.

Large files that are not always needed, like font families, can be left out of the background caching; they are still cached when the app uses them:

```xml
<PropertyGroup>
    <WasmShellPWAPrecacheExclude>*.ttf;*.woff2</WasmShellPWAPrecacheExclude>
</PropertyGroup>
```

`*` matches within a path segment and `**` across segments.

### Turning the service worker off

Some hosts don't allow a service worker: a sandboxed iframe (without `allow-same-origin`), a page opened from a file or a custom scheme (such as a webview), or an iframe on another origin when the browser blocks third-party storage. The registration fails there, the app runs without offline support and the bootstrapper logs a warning. To keep the manifest but never register the service worker, set (the default is `true`):

```xml
<PropertyGroup>
    <WasmShellEnableServiceWorker>false</WasmShellEnableServiceWorker>
</PropertyGroup>
```

The manifest link and the manifest are still published, and so is `service-worker.js`, as in builds without a manifest; only the registration is skipped. A service worker that an earlier deployment registered in a visitor's browser stays installed until it is unregistered: it keeps handling the app's requests and updating itself from each new deployment. To remove it, unregister it from the app, for example with `navigator.serviceWorker.getRegistrations().then(r => r.forEach(x => x.unregister()))`; the page is no longer controlled by it from the next load.

## Support for Subresource Integrity

By default, the _msbuild task_ will calculate a hash for binary files in your project and will use the [Subresource Integrity](https://www.w3.org/TR/SRI/)
to validate that the right set of files are loaded at runtime.

You can deactivate this feature by setting this property in your `.csproj` file:

```xml
<WashShellUseFileIntegrity>False</WashShellUseFileIntegrity>
