# Browser and worker startup with `dotnet.create()`

Both entry points use the named `dotnet` builder instead of the legacy factory. After the SDK boot config loads, they overlay the values from Uno's `WasmShellMonoEnvironment` item. This preserves SDK-only entries, including values from `WasmEnvironmentVariable` on .NET 10 and later, while keeping Uno's value when both items set the same key.

Both hosts use the public builder method to register their config-loaded callback when available and fall back to `withModuleConfig` on older loaders. Browser startup independently selects the download-progress callback in the same way. Config loading handles both dictionary and array boot resource groups when estimating progress, detecting debugger symbols, and finding runtime modules to preload. If a runtime module's first request fails, its retry URL is passed to the runtime import.

After `create()` resolves, both entry points publish `Module` and its assembly export accessor before loading Uno JavaScript dependencies or starting managed `Main`. The worker posts `uno-worker-ready` before running managed `Main`. Mono retains its existing runtime options, profiler hooks, debugger and legacy Hot Reload behavior. VFS assembly loading still prepares `/managed` in the early `preRun` hook.

Changing who owns Hot Reload, enabling CoreCLR-specific startup behavior, and changing static asset precedence are out of scope.

The threaded sample resolves its assembly exports when its script loads and schedules JavaScript calls one at a time through the managed main thread's task scheduler. JavaScript calls back through a `Task`-returning assembly export because threaded Mono disallows synchronous exports on the browser UI thread. The sample waits for each callback before continuing the workload.

## Validation

- Publish and run the [WebWorker fixture](../../src/Uno.Wasm.Tests.WebWorker.App) and a browser fixture on .NET 9, 10, and 11 Mono. Verify that `uno-worker-ready` precedes `dotnet-ready` and that managed code reads the Uno environment variables.
- On .NET 10 and later, the [host-and-worker fixture](../../src/Uno.Wasm.Tests.WebWorker.Host) sets the same key in `WasmShellMonoEnvironment` and `WasmEnvironmentVariable` in both projects. The host's SDK initializer also sets the key after boot config loads. Verify that both managed entry points see their Uno value and that the worker also sees a key set only by the SDK.
- Run the [resilient loading harness](../../src/Uno.Wasm.Tests.ResilientLoading/run-test.sh) against the published browser fixture. Verify that a runtime module that receives a 503 is fetched successfully under a retry URL and the app starts.
- Confirm that a Debug Mono browser app initializes the existing Hot Reload bridge and that an app with VFS assembly loading enabled reaches managed `Main`.
- Run the threaded interpreter sample in a cross-origin isolated browser on .NET 9, 10, and 11 Mono. Check that the background thread completes 10,000 iterations and that all six callbacks run on the managed main thread.
