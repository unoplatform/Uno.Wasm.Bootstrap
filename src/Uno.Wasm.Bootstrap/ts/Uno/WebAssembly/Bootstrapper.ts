/// <reference path="AotProfilerSupport.ts"/>
/// <reference path="EmscriptenMemoryProfilerSupport.ts"/>
/// <reference path="HotReloadSupport.ts"/>
/// <reference path="UnoConfig.ts"/>
/// <reference path="ResourceLoader.ts"/>
/// <reference path="LoaderView.ts"/>

namespace Uno.WebAssembly.Bootstrap {

	export class Bootstrapper {
		public disableDotnet6Compatibility: boolean;
		public configSrc: string;
		public onConfigLoaded: (config: MonoConfig) => void | Promise<void>;
		public onAbort: () => void;
		public onDotnetReady: () => void;

		private _context?: DotnetPublicAPI;
		private _monoConfig: MonoConfig;
		private _unoConfig: Uno.WebAssembly.Bootstrap.UnoConfig;

		private _getAssemblyExports: any;

		private _hotReloadSupport?: HotReloadSupport;
		private _logProfiler?: LogProfilerSupport;
		private _aotProfiler?: AotProfilerSupport;

		private _runMain: (mainAssemblyName: string, args: string[]) => Promise<number>;

		private _webAppBasePath: string;
		private _appBase: string;

		private body: HTMLElement;
		private bodyObserver: MutationObserver;
		private loader: HTMLElement;
		private progress: HTMLProgressElement | null;
		private _loaderView?: LoaderView;

		private static _instance?: Bootstrapper;

		private _isUsingCommonJS: boolean;
		private _currentBrowserIsChrome: boolean;
		private _hasReferencedPdbs: boolean;
		private _previousTotalResources: number;
		private _currentTargetProgress: number;
		private _lastProgressTimestamp: number;
		private _progressHistory: Array<{ time: number; loaded: number; total: number }>;
		private _estimatedFinalTotal: number;
		private _lastReportedValue: number;

		// Progress estimation constants
		private static readonly MINIMUM_INITIAL_TARGET = 30;
		private static readonly INITIAL_TARGET_PERCENTAGE = 0.3;
		private static readonly CONVERGENCE_RATE = 0.5;           // Advance 50% of remaining on total changes
		private static readonly VELOCITY_WINDOW_MS = 500;         // 500ms window for velocity calculation
		private static readonly MIN_VELOCITY_SAMPLES = 2;         // Minimum samples before using velocity
		private static readonly VELOCITY_EXTRAPOLATION_CAP = 0.1; // Max 10% advance per velocity update
		private static readonly STALL_THRESHOLD_MS = 1000;        // 1 second before considering stalled
		private static readonly FINAL_RESERVE_PERCENTAGE = 0.95;  // Reserve 5% for completion
		private static readonly ASSEMBLY_DEPENDENCY_MULTIPLIER = 1.5; // Assemblies trigger more loads
		private static readonly PWA_REGISTRATION_DELAY_MS = 3000;

		static ENVIRONMENT_IS_WEB: boolean;
		static ENVIRONMENT_IS_WORKER: boolean;
		static ENVIRONMENT_IS_NODE: boolean;
		static ENVIRONMENT_IS_SHELL: boolean;

		constructor(unoConfig: Uno.WebAssembly.Bootstrap.UnoConfig) {
			this._unoConfig = unoConfig;
			Bootstrapper._instance = this;

			this._webAppBasePath = this._unoConfig.environmentVariables["UNO_BOOTSTRAP_WEBAPP_BASE_PATH"];
			this._appBase = this._unoConfig.environmentVariables["UNO_BOOTSTRAP_APP_BASE"];

			// Initialize progress tracking variables
			this._previousTotalResources = 0;
			this._currentTargetProgress = Bootstrapper.MINIMUM_INITIAL_TARGET;
			this._lastProgressTimestamp = 0;
			this._progressHistory = [];
			this._estimatedFinalTotal = 0;
			this._lastReportedValue = 0;

			this.disableDotnet6Compatibility = false;
			this.onConfigLoaded = config => this.configLoaded(config);
			this.onDotnetReady = () => this.RuntimeReady();

			// Register this instance of the Uno namespace globally
			globalThis.Uno = Uno;
		}

		public static invokeJS(value: string) {
			return eval(value);
		}

		public static async bootstrap(): Promise<void> {

			try {

				// Extract of https://github.com/emscripten-core/emscripten/blob/2.0.23/src/shell.js#L99-L104
				Bootstrapper.ENVIRONMENT_IS_WEB = typeof window === 'object';
				Bootstrapper.ENVIRONMENT_IS_WORKER = typeof (<any>globalThis).importScripts === 'function';
				// N.b. Electron.js environment is simultaneously a NODE-environment, but
				// also a web environment.
				Bootstrapper.ENVIRONMENT_IS_NODE = typeof (<any>globalThis).process === 'object' && typeof (<any>globalThis).process.versions === 'object' && typeof (<any>globalThis).process.versions.node === 'string';
				Bootstrapper.ENVIRONMENT_IS_SHELL = !Bootstrapper.ENVIRONMENT_IS_WEB && !Bootstrapper.ENVIRONMENT_IS_NODE && !Bootstrapper.ENVIRONMENT_IS_WORKER;

				let bootstrapper: Bootstrapper = null;

				// uno-bootstrap.js can be imported after the document finished parsing (by a custom
				// host page, or when retried), in which case DOMContentLoaded has already fired.
				let DOMContentLoaded = typeof document === 'object' && document.readyState !== 'loading';

				if (typeof window === 'object' /* ENVIRONMENT_IS_WEB */) {
					globalThis.document.addEventListener("DOMContentLoaded", () => {
						DOMContentLoaded = true;
						bootstrapper?.preInit();
					});
				}

				// uno-config.js is next to index.html, one level above the hashed package folder
				var config = (await ResourceLoader.importModule('../uno-config.js')).module;

				// It isn't in the hashed folder, so it can be cached apart from this script: a copy from an earlier
				// deployment names another package. Fetch the one matching this package, past the HTTP cache.
				const ownPackage = Bootstrapper.getOwnPackage();
				if (ownPackage && config.config.uno_app_base.split("/").pop() !== ownPackage) {
					console.warn(`[Bootstrap] uno-config.js is from another deployment (${config.config.uno_app_base}), reloading it`);
					config = (await ResourceLoader.importModule(`../uno-config.js?v=${ownPackage}`)).module;
				}

				ResourceLoader.configure(config.config.environmentVariables);

				if (document && (document as any).uno_app_base_override) {
					config.config.uno_app_base = (document as any).uno_app_base_override;
				}

				bootstrapper = new Bootstrapper(config.config);

				if (DOMContentLoaded) {
					bootstrapper.preInit();
				}

				var m = (await ResourceLoader.importModule(`../_framework/${config.config.dotnet_js_filename}`)).module;

				// When the log profiler is enabled, wrap Emscripten's Module.out to
			// suppress "log-profiler not called (0x...)" printf spam from Mono's
			// prof_jit_done (log.c). In interpreter mode, the take-heapshot-method
			// is never JIT-compiled, so every interpreted method triggers this
			// debug printf — thousands per second, enough to overwhelm test runners.
			const logProfilerEnabled = config.config.environmentVariables?.["UNO_BOOTSTRAP_LOG_PROFILER_OPTIONS"];
			const moduleConfig: any = {
				preRun: [(module: any) => bootstrapper.wasmRuntimePreRun(module)],
			};
			if (logProfilerEnabled) {
				const defaultOut = console.log.bind(console);
				moduleConfig.out = (message: string) => {
					if (typeof message === "string" && (
						message.startsWith("log-profiler not called") ||
						message.startsWith("log-profiler | taking heapshot") ||
						message.startsWith("take-heapshot-method:"))) {
						return;
					}
					defaultOut(message);
				};
			}

			m.dotnet
				.withModuleConfig(moduleConfig)
					.withRuntimeOptions(config.config.uno_runtime_options)
					.withConfig({ loadAllSatelliteResources: config.config.uno_load_all_satellite_resources })
					.withResourceLoader((type: WebAssemblyBootResourceType, name: string, defaultUri: string, integrity: string) =>
						ResourceLoader.loadBootResource(type, name, defaultUri, integrity));

				const dotnetRuntime = await m.default(
					(context: DotnetPublicAPI) => {
						bootstrapper.configure(context);
						return bootstrapper.asDotnetConfig();
					}
				);

				// Capture the module instance and publish to globalThis.
				bootstrapper._context.Module = dotnetRuntime.Module;
				(<any>globalThis).Module = bootstrapper._context.Module;

				bootstrapper._runMain = dotnetRuntime.runMain;
				bootstrapper.setupExports(dotnetRuntime);
			}
			catch (e) {
				Bootstrapper.showFailure();
				throw `.NET runtime initialization failed (${e})`
			}
		}

		private setupExports(dotnetRuntime: any) {
			this._getAssemblyExports = dotnetRuntime.getAssemblyExports;
			(<any>this._context.Module).getAssemblyExports = dotnetRuntime.getAssemblyExports;
			(<any>globalThis.Module).getAssemblyExports = dotnetRuntime.getAssemblyExports;
		}

		public asDotnetConfig(): DotnetModuleConfig {
			return <DotnetModuleConfig>{
				disableDotnet6Compatibility: this.disableDotnet6Compatibility,
				configSrc: this.configSrc,
				baseUrl: this._unoConfig.uno_app_base,
				mainScriptPath: `_framework/${this._unoConfig.dotnet_js_filename}`,
				onConfigLoaded: this.onConfigLoaded,
				onDotnetReady: this.onDotnetReady,
				onAbort: this.onAbort,
				exports: ["IDBFS", "FS"].concat(this._unoConfig.emcc_exported_runtime_methods),
				onDownloadResourceProgress: (resourcesLoaded: number, totalResources: number) => this.reportDownloadResourceProgress(resourcesLoaded, totalResources),
			};
		}

		public configure(context: DotnetPublicAPI) {
			this._context = context;

			// Required for hot reload (browser-link provided javascript file)
			(<any>globalThis).BINDING = this._context.BINDING;
		}

		private async setupHotReload() {
			if (Bootstrapper.ENVIRONMENT_IS_WEB && this.hasDebuggingEnabled()) {
				await HotReloadSupport.tryInitializeExports(this._getAssemblyExports);

				this._hotReloadSupport = new HotReloadSupport(this._context, this._unoConfig);
			}
		}

		/**
		 * Setup the global require.js library
		 *
		 * This setup is needed as .NET 7 sets up its own require function
		 * if none is present, and the bootstrapper uses a global require.js.
		 * */
		private setupRequire() {
			const anyModule = <any>this._context.Module;
			anyModule.imports = anyModule.imports || {};
			anyModule.imports.require = (<any>globalThis).require;
		}

		private wasmRuntimePreRun(module?: any) {
			// Pre-create VFS directories that MONO_PATH references so that the
			// path validation in mono_set_assemblies_path (assembly.c) succeeds
			// during mono_init. Without this, a g_warning fires because the
			// directory does not yet exist when the runtime validates MONO_PATH.
			if (this._unoConfig.uno_vfs_framework_assembly_load && module?.FS) {
				try {
					module.FS.mkdir("/managed");
				} catch (e) {
					// Directory may already exist
				}

				// When enabled, intercept FS.close so that assembly files are
				// removed from the Emscripten VFS after the Mono runtime reads
				// them. The runtime's in-memory image cache retains the
				// MonoImage, so the VFS copy is redundant after the first load
				// and can be freed to reduce memory pressure.
				//
				// We wrap FS.close directly instead of using the
				// FS.trackingDelegate['onCloseFile'] callback, which is not
				// reliably invoked in all Emscripten builds.
				if (this._unoConfig.uno_vfs_framework_assembly_load_cleanup) {
					this.setupVfsCleanupOnClose(module.FS);
				}
			}

			if (LogProfilerSupport.initializeLogProfiler(this._unoConfig)) {
				this._logProfiler = new LogProfilerSupport(this._context, this._unoConfig);
			}
		}

		/**
		 * Wraps Emscripten's FS.close so that assembly files under /managed
		 * are unlinked after the runtime closes them. This is more reliable
		 * than FS.trackingDelegate['onCloseFile'] which is not always called.
		 */
		private setupVfsCleanupOnClose(fs: any) {
			const vfsPrefix = "/managed/";
			const originalClose = fs.close.bind(fs);

			fs.close = (stream: any) => {
				const path: string | undefined = stream?.path;
				const flags: number = stream?.flags ?? -1;

				// Call the original close first so the fd is released.
				originalClose(stream);

				// Only unlink after read-only close operations.
				// The VFS resource loader writes files using O_WRONLY|O_CREAT
				// (FS.writeFile), and we must not delete during that phase.
				// The Mono runtime reads assemblies with O_RDONLY (0).
				// O_ACCMODE (lowest 2 bits) == 0 means O_RDONLY.
				const isReadOnly = flags >= 0 && (flags & 3) === 0;

				if (isReadOnly && path && path.startsWith(vfsPrefix)) {
					try {
						fs.unlink(path);

						if (this._monoConfig?.debugLevel && this._monoConfig.debugLevel > 0) {
							console.log(`[Bootstrap] VFS cleanup: deleted ${path}`);
						}
					} catch (_e) {
						// File may already have been deleted.
					}
				}
			};
		}

		private RuntimeReady() {
			// Downloads are done, the app is initializing
			this._loaderView?.setPhase("starting");

			this.configureGlobal();
			this.setupRequire();

			this.initializeRequire();
			this._aotProfiler = AotProfilerSupport.initialize(this._context, this._unoConfig);
			EmscriptenMemoryProfilerSupport.initialize(this._unoConfig);
		}

		private configureGlobal() {
			var thatGlobal = (<any>globalThis);

			thatGlobal.config = this._unoConfig;

			// The module instance is modified by the runtime, merge the changes
			thatGlobal.Module = this._context.Module;

			// global exports from emscripten that are not exposed
			// as .NET is initialized in a module
			// List of possible exports: https://github.com/emscripten-core/emscripten/blob/c834ef7d69ccb4100239eeba0b0f6573fed063bc/src/modules.js#L391
			// Needs to be aligned with exports in https://github.com/unoplatform/Uno.DotnetRuntime.WebAssembly/blob/f7294fe410705bc220e63fc51d44bdffe4093a5d/patches/fix-additional-emscripten-exports.patch#L19
			// And in the packager's list of exports.
			let anyModule = <any>this._context.Module;
			thatGlobal.lengthBytesUTF8 = anyModule.lengthBytesUTF8;
			thatGlobal.UTF8ToString = anyModule.UTF8ToString;
			thatGlobal.UTF8ArrayToString = anyModule.UTF8ArrayToString;

			thatGlobal.IDBFS = anyModule.IDBFS;
			thatGlobal.FS = anyModule.FS;

			// copy properties from this._unoConfig.emcc_exported_runtime_methods into globalThis
			if (this._unoConfig.emcc_exported_runtime_methods) {
				this._unoConfig.emcc_exported_runtime_methods.forEach((name: string) => {
					thatGlobal[name] = anyModule[name];
				});
			}
		}

		// This is called during emscripten `preInit` event, after we fetched config.
		private configLoaded(config: MonoConfig) {
			this._monoConfig = config;

			if (this._unoConfig.environmentVariables) {
				for (let key in this._unoConfig.environmentVariables) {
					if (this._unoConfig.environmentVariables.hasOwnProperty(key)) {
						if (this._monoConfig.debugLevel) console.log(`Setting ${key}=${this._unoConfig.environmentVariables[key]}`);
						this._monoConfig.environmentVariables[key] = this._unoConfig.environmentVariables[key];
					}
				}
			}

			if (this._unoConfig.generate_aot_profile) {
				this._monoConfig.aotProfilerOptions = <AOTProfilerOptions>{
					writeAt: "Uno.AotProfilerSupport::StopProfile",
					sendTo: "System.Runtime.InteropServices.JavaScript.JavaScriptExports::DumpAotProfileData"
				};
			}

			var logProfilerConfig = this._unoConfig.environmentVariables["UNO_BOOTSTRAP_LOG_PROFILER_OPTIONS"];
			if (logProfilerConfig) {
				this._monoConfig.logProfilerOptions = <LogProfilerOptions>{
					configuration: logProfilerConfig,
					// takeHeapshot is required by the .NET runtime assert in profiler.ts.
					// The method name registers a JIT-done callback that triggers
					// proflog_trigger_heapshot() when the named method is JIT-compiled.
					// In interpreter mode this never fires (methods aren't JIT'd), and
					// every other method logs "log-profiler not called" — we suppress
					// that noise below via the Module.out filter.
					takeHeapshot: "Uno.LogProfilerSupport:FlushProfile"
				};

			}

			var browserProfilerInterval = this._unoConfig.environmentVariables["UNO_BOOTSTRAP_BROWSER_PROFILER_SAMPLE_INTERVAL"];
			if (browserProfilerInterval) {
				this._monoConfig.browserProfilerOptions = <BrowserProfilerOptions>{
					sampleIntervalMs: parseInt(browserProfilerInterval)
				};
			}

			// When enabled, redirect assemblies to the Emscripten VFS instead of
			// loading them as in-memory bundled resources. This allows the .NET
			// runtime's image-level cache (mono_image_open_a_lot) to deduplicate
			// assembly images loaded from separate AssemblyLoadContexts.
			if (this._unoConfig.uno_vfs_framework_assembly_load) {
				this.redirectAssembliesToVfs(config);
			}

			// Fix satellite resource VFS entries: include culture prefix in name so download URL
			// resolves to _framework/{culture}/{fingerprinted}.wasm instead of _framework/{fingerprinted}.wasm
			const res = config.resources as any;
			if (res?.satelliteResources) {
				const vfsManagedDir = "/managed";

				const moveArrayToVfs = (source: any[], vfsDir: string, namePrefix: string | undefined) => {
					if (!source) return;
					for (const entry of source) {
						const vfsEntry = { ...entry };
						if (namePrefix) {
							vfsEntry.name = namePrefix + "/" + vfsEntry.name;
						}
						vfsEntry.virtualPath = vfsDir + "/" + (entry.virtualPath || entry.name);
						res.vfs = res.vfs || [];
						res.vfs.push(vfsEntry);
					}
				};

				for (const culture in res.satelliteResources) {
					moveArrayToVfs(res.satelliteResources[culture], vfsManagedDir + "/" + culture, culture);
				}
			}

			// Initialize progress tracking with best-guess estimation
			this.initializeProgressEstimation();

			// The runtime awaits this before it imports its JS modules
			return ResourceLoader.preloadModules(
				Bootstrapper.getRuntimeModuleNames(config).map(name => `../_framework/${name}`));
		}

		private static getRuntimeModuleNames(config: MonoConfig): string[] {
			const resources = config.resources as any;
			const names = (entries: any): string[] =>
				!entries ? []
					: Array.isArray(entries) ? entries.map((e: any) => e.name) // .NET 10+
						: Object.keys(entries).map(key => entries[key]?.name ?? key);

			return [...names(resources?.jsModuleRuntime), ...names(resources?.jsModuleNative)];
		}

		/**
		 * Redirects assembly/pdb/resource assets from in-memory bundled resource
		 * loading ("assembly" behavior) to Emscripten VFS placement ("vfs" behavior).
		 *
		 * When assemblies are loaded as bundled resources, each AssemblyLoadContext
		 * creates its own MonoImage copy. By placing them in the VFS, the runtime's
		 * filename-based image cache can deduplicate across ALCs.
		 *
		 * This operates on config.resources which uses the .NET 10+ array-based
		 * format (arrays of {virtualPath, name, integrity, cache} objects).
		 */
		private redirectAssembliesToVfs(config: MonoConfig) {
			const vfsManagedDir = "/managed";

			if (!config.resources) {
				return;
			}

			// Cast to any because the .NET 10+ runtime uses an array-based
			// resource format ({virtualPath, name, integrity, cache}[]) while
			// the local TypeScript definitions still declare the older
			// dictionary-based ResourceList / ResourceGroups shapes.
			const res: any = config.resources;

			if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
				console.log("[Bootstrap] Redirecting assembly loading to VFS-based loading for image cache deduplication");
			}

			// Set MONO_PATH so the runtime probes this directory for assemblies
			config.environmentVariables = config.environmentVariables || {};
			config.environmentVariables["MONO_PATH"] = vfsManagedDir;

			const usesArrayResources =
				Array.isArray(res.assembly) ||
				Array.isArray(res.coreAssembly);

			// Only coerce resources.vfs to an array when we are processing the
			// .NET 10+ array-based resource shape. Preserve legacy dictionary
			// resource shapes untouched.
			if (usesArrayResources && !Array.isArray(res.vfs)) {
				res.vfs = [];
			}

			const mainAssemblyName = config.mainAssemblyName;

			// Log pre-processing state for diagnostics (debug only)
			if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
				const asmBefore = Array.isArray(res.assembly) ? res.assembly.length : typeof res.assembly;
				const coreBefore = Array.isArray(res.coreAssembly) ? res.coreAssembly.length : typeof res.coreAssembly;
				console.log(
					`[Bootstrap] VFS redirect: pre-processing state` +
					` (assembly: ${asmBefore}` +
					`, coreAssembly: ${coreBefore}` +
					`, mainAssemblyName: ${mainAssemblyName}` +
					`, resourceKeys: ${Object.keys(res).join(",")})`);
			}

			// System.Runtime.InteropServices.JavaScript must stay as a bundled
			// resource because mono_wasm_bind_assembly_exports (corebindings.c)
			// requires it loaded before VFS probing is available.
			const bundledAssemblies = new Set([
				"System.Runtime.InteropServices.JavaScript",
				"System.Private.CoreLib",
			]);

			// Helper: strip file extension from a virtualPath to get the
			// assembly name for comparison.
			const assemblyNameOf = (entry: any): string => {
				const vp: string = entry.virtualPath || entry.name || "";
				return vp.replace(/\.(wasm|dll)$/, "");
			};

			// Returns true when an entry must remain as a bundled resource.
			const mustKeepBundled = (entry: any): boolean => {
				const name = assemblyNameOf(entry);
				return name === mainAssemblyName || bundledAssemblies.has(name);
			};

			// Helper: move array entries to VFS, returning only entries that
			// should remain as bundled resources. Returns undefined when the
			// source is not an array (e.g. older dictionary format) so the
			// caller can leave the original value untouched.
			const moveArrayToVfs = (
				source: any,
				vfsDir: string,
				keepPredicate?: (entry: any) => boolean,
				namePrefix?: string
			): any[] | undefined => {
				if (!Array.isArray(res.vfs)) {
					if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
						console.warn(
							`[Bootstrap] VFS redirect: skipping transformation because resources.vfs is not array-based`);
					}
					return undefined;
				}

				if (!Array.isArray(source)) {
					if (source && this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
						console.warn(
							`[Bootstrap] VFS redirect: skipping non-array resource section` +
							` (type: ${typeof source})`);
					}
					return undefined;
				}

				const kept: any[] = [];
				for (const entry of source) {
					if (keepPredicate && keepPredicate(entry)) {
						kept.push(entry);
					} else {
						const vfsEntry = { ...entry };
						if (namePrefix) {
							// For satellite resources: download URL is _framework/{culture}/{fingerprinted}.wasm,
							// so the name must carry the culture prefix for the runtime's URL resolver.
							vfsEntry.name = namePrefix + "/" + vfsEntry.name;
						}
						const originalVirtualPath = entry.virtualPath || entry.name;
						// MONO_PATH probing (assembly.c) looks for .dll and .exe
						// extensions only, but .NET 10+ uses .wasm (WebCIL).
						// Rename the VFS path so the runtime can find the file.
						const vfsFileName = originalVirtualPath.replace(/\.wasm$/, ".dll");
						vfsEntry.virtualPath = vfsDir + "/" + vfsFileName;
						res.vfs.push(vfsEntry);
					}
				}
				return kept;
			};

			// Move regular assemblies to VFS (keep main assembly and
			// runtime-critical assemblies as bundled resources).
			// Only transform array-format sections; leave dictionary-format
			// sections (older tooling) unchanged.
			const newAssembly = moveArrayToVfs(res.assembly, vfsManagedDir, mustKeepBundled);
			if (newAssembly !== undefined) {
				res.assembly = newAssembly;
			}

			// The SDK may place all assemblies in coreAssembly (with an empty
			// assembly section). Redirect those to VFS as well, keeping only
			// the main assembly and runtime-critical assemblies that
			// mono_wasm_bind_assembly_exports needs before VFS probing is
			// available (System.Runtime.InteropServices.JavaScript,
			// System.Private.CoreLib).
			const newCoreAssembly = moveArrayToVfs(res.coreAssembly, vfsManagedDir, mustKeepBundled);
			if (newCoreAssembly !== undefined) {
				res.coreAssembly = newCoreAssembly;
			}

			// Move PDBs to VFS at /managed
			const newPdb = moveArrayToVfs(res.pdb, vfsManagedDir);
			if (newPdb !== undefined) {
				res.pdb = newPdb;
			}

			// Move core PDBs to VFS at /managed
			const newCorePdb = moveArrayToVfs(res.corePdb, vfsManagedDir);
			if (newCorePdb !== undefined) {
				res.corePdb = newCorePdb;
			}

			// Move satellite resource assemblies to VFS at /managed/<culture>
			if (res.satelliteResources) {
				for (const culture in res.satelliteResources) {
					if (res.satelliteResources.hasOwnProperty(culture)) {
						const newSat = moveArrayToVfs(
							res.satelliteResources[culture],
							vfsManagedDir + "/" + culture,
							undefined,
							culture
						);
						if (newSat !== undefined) {
							res.satelliteResources[culture] = newSat;
						}
					}
				}
			}

			if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
				const vfsCount = Array.isArray(res.vfs) ? res.vfs.length : 0;
				const asmIsArray = Array.isArray(res.assembly);
				const coreIsArray = Array.isArray(res.coreAssembly);
				console.log(
					`[Bootstrap] VFS redirect: ${vfsCount} entries moved to ${vfsManagedDir}` +
					` (assembly: ${asmIsArray ? res.assembly.length : typeof res.assembly}` +
					`, coreAssembly: ${coreIsArray ? res.coreAssembly.length : typeof res.coreAssembly}` +
					`, vfs: ${Array.isArray(res.vfs) ? "array" : typeof res.vfs}` +
					`, mainAssemblyName: ${config.mainAssemblyName})`);
			}
		}

		/** The package folder uno-bootstrap.js was loaded from, when index.html loads it with a script element. */
		private static getOwnPackage(): string | null {
			const script = typeof document === "object"
				? document.querySelector<HTMLScriptElement>('script[type="module"][src*="uno-bootstrap.js"]')
				: null;
			return script ? new URL(".", script.src).pathname.split("/").filter(s => s).pop() ?? null : null;
		}

		public preInit() {
			this.body = document.getElementById("uno-body");

			// Stylesheets are loaded as media="print" so that one stalling can't block this script (see ShellTask)
			document.querySelectorAll<HTMLLinkElement>("link[data-uno-stylesheet]").forEach(link => link.media = "all");

			// A Content-Security-Policy sent by the server can block the inlined loader styles: load the file instead
			const inlined = <HTMLStyleElement | null>document.getElementById("uno-bootstrap-css");
			if (inlined && !inlined.sheet && inlined.dataset.href) {
				const link = document.createElement("link");
				link.rel = "stylesheet";
				link.href = inlined.dataset.href;
				inlined.replaceWith(link);
			}

			this.initProgress();
		}

		/** The app replaced the built-in loader with its own markup and styles. */
		private static isCustomLoader(loader: Element | null) {
			return loader?.getAttribute("data-uno-loader") === "custom";
		}

		/** Shows the failed state, also when the failure happened before the loader view was set up. */
		private static showFailure() {
			const bootstrapper = Bootstrapper._instance;
			if (bootstrapper?._loaderView) {
				bootstrapper._loaderView.setPhase("failed");
				return;
			}

			const loader = document.querySelector<HTMLElement>(".uno-loader");
			if (loader) {
				// Keep the layout index.html was built with, so the logo and bar don't move
				const view = new LoaderView(loader, {
					format: <LoaderProgressFormat>loader.getAttribute("data-progress-format") ?? "none",
					statusText: loader.getAttribute("data-status-text") === "on",
					logoAnimation: loader.getAttribute("data-logo-animation") !== "off",
					custom: Bootstrapper.isCustomLoader(loader),
				});
				view.setPhase("failed");
				if (bootstrapper) {
					bootstrapper._loaderView = view;
				}
			}
		}

		/**
		 * Fades the loader out, then removes it. Meant for the app to call once its first frame is shown,
		 * instead of removing the .uno-loader element itself.
		 */
		public static dismissLoader() {
			const bootstrapper = Bootstrapper._instance;
			if (bootstrapper?._loaderView) {
				bootstrapper._loaderView.leave({ appShown: true });
			} else {
				document.querySelector(".uno-loader")?.remove();
			}
		}

		private async mainInit(): Promise<void> {
			try {
				this.attachDebuggerHotkey();

				await this.setupHotReload();

				if (this._hotReloadSupport) {
					await this._hotReloadSupport.initializeHotReload();
				}

				if (this._logProfiler) {
					await this._logProfiler.postInitializeLogProfiler();
				}

				// Not awaited: it settles when Main exits, which must not delay dismissing the loader
				this._runMain(this._unoConfig.uno_main, []).catch(e => {
					console.error(e);
					this._loaderView?.setPhase("failed");
				});

				this.scheduleInitializePWA();

			} catch (e) {
				console.error(e);
				if (this._loaderView) {
					this._loaderView.setPhase("failed");
					return;
				}
			}

			this.cleanupInit();
		}

		private cleanupInit() {
			if (this.progress) {
				this.progress.value = this.progress.max;
			}
			// Remove loader node if observer will not handle it, unless the app keeps it until its first frame
			if (!this.bodyObserver && this.loader && this.loader.parentNode && !this.loader.classList.contains("uno-keep-loader")) {
				this.removeLoader();
			}
		}

		private removeLoader() {
			if (this._loaderView) {
				this._loaderView.leave();
			} else {
				this.loader.remove();
			}
		}

		private initializeProgressEstimation() {
			if (this._monoConfig && this._monoConfig.assets && Array.isArray(this._monoConfig.assets)) {
				const assets = this._monoConfig.assets;

				// Analyze asset types to better estimate final total
				let assemblyCount = 0;
				let resourceCount = 0;
				let pdbCount = 0;
				let otherCount = 0;

				for (const asset of assets) {
					switch (asset.behavior) {
						case 'assembly':
							assemblyCount++;
							break;
						case 'resource':
							resourceCount++;
							break;
						case 'pdb':
							pdbCount++;
							break;
						default:
							otherCount++;
					}
				}

				// Estimate final total based on asset analysis
				// Assemblies often trigger dependency loading, so multiply by dependency factor
				this._estimatedFinalTotal = Math.floor(
					assemblyCount * Bootstrapper.ASSEMBLY_DEPENDENCY_MULTIPLIER +
					resourceCount +
					pdbCount +
					otherCount
				);

				// Set initial target conservatively - start at 20% of estimated final
				const initialTargetFromEstimate = this._estimatedFinalTotal * 0.2;
				this._currentTargetProgress = Math.max(
					Bootstrapper.MINIMUM_INITIAL_TARGET,
					Math.min(initialTargetFromEstimate, 50) // Cap at 50% to avoid overcommitting
				);

				if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
					console.log(`Progress estimation: ${assets.length} initial assets ` +
						`(assemblies: ${assemblyCount}, resources: ${resourceCount}), ` +
						`estimated final: ${this._estimatedFinalTotal}, ` +
						`initial target: ${this._currentTargetProgress.toFixed(1)}%`);
				}
			} else {
				this._estimatedFinalTotal = 100;
				this._currentTargetProgress = Bootstrapper.MINIMUM_INITIAL_TARGET;
			}

			this._previousTotalResources = 0;
			this._lastProgressTimestamp = Date.now();
			this._progressHistory = [];
			this._lastReportedValue = 0;
		}

		private reportDownloadResourceProgress(resourcesLoaded: number, totalResources: number) {
			if (this.progress) {
				this.progress.max = 100;
			}
			const now = Date.now();

			// Record progress in history for velocity calculation
			this._progressHistory.push({
				time: now,
				loaded: resourcesLoaded,
				total: totalResources
			});

			// Keep only recent history (last VELOCITY_WINDOW_MS * 3 for smoothing)
			const historyWindow = Bootstrapper.VELOCITY_WINDOW_MS * 3;
			this._progressHistory = this._progressHistory.filter(
				entry => now - entry.time < historyWindow
			);

			// 1. Handle totalResources changes (new dependencies discovered)
			if (this._previousTotalResources !== totalResources) {
				// Update estimated final total if seeing more than expected
				if (totalResources > this._estimatedFinalTotal) {
					this._estimatedFinalTotal = totalResources * 1.1; // Add 10% buffer
				}

				// Advance target using convergence rate
				const remainingToReserve = Bootstrapper.FINAL_RESERVE_PERCENTAGE * 100 - this._currentTargetProgress;
				this._currentTargetProgress = this._currentTargetProgress +
					remainingToReserve * Bootstrapper.CONVERGENCE_RATE;

				this._previousTotalResources = totalResources;

				if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
					console.log(`Total increased to ${totalResources}, ` +
						`target advanced to ${this._currentTargetProgress.toFixed(1)}%`);
				}
			}

			// 2. Calculate velocity-based adjustment
			let velocityAdjustment = 0;
			if (this._progressHistory.length >= Bootstrapper.MIN_VELOCITY_SAMPLES) {
				const oldest = this._progressHistory[0];
				const timeDelta = now - oldest.time;
				const loadedDelta = resourcesLoaded - oldest.loaded;

				if (timeDelta > 0 && loadedDelta > 0) {
					// Calculate load rate (resources per second)
					const loadRate = (loadedDelta / timeDelta) * 1000;

					// Calculate current completion ratio
					const currentCompletionRatio = resourcesLoaded / Math.max(totalResources, 1);
					const targetCompletionRatio = this._currentTargetProgress / 100;

					// If we're approaching the target (within 90%), advance it smoothly
					if (currentCompletionRatio >= targetCompletionRatio * 0.9) {
						const advanceAmount = Math.min(
							Bootstrapper.VELOCITY_EXTRAPOLATION_CAP * 100,
							(100 - this._currentTargetProgress) * 0.1
						);
						velocityAdjustment = advanceAmount;

						if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0 && velocityAdjustment > 0) {
							console.log(`Velocity adjustment: +${velocityAdjustment.toFixed(1)}%, ` +
								`load rate: ${loadRate.toFixed(2)} res/s`);
						}
					}
				}
			}

			// 3. Check for stall (no progress in STALL_THRESHOLD_MS)
			const timeSinceLastUpdate = now - this._lastProgressTimestamp;
			if (timeSinceLastUpdate > Bootstrapper.STALL_THRESHOLD_MS) {
				// Progress has stalled, gently advance target
				const stallAdvancement = Math.min(
					2, // Max 2% per stall check
					(Bootstrapper.FINAL_RESERVE_PERCENTAGE * 100 - this._currentTargetProgress) * 0.05
				);
				velocityAdjustment = Math.max(velocityAdjustment, stallAdvancement);
			}

			// Apply velocity adjustment
			if (velocityAdjustment > 0) {
				this._currentTargetProgress = Math.min(
					this._currentTargetProgress + velocityAdjustment,
					Bootstrapper.FINAL_RESERVE_PERCENTAGE * 100
				);
			}

			// 4. Calculate actual progress value to display
			// Use the ratio of loaded/total scaled to current target
			const completionRatio = resourcesLoaded / Math.max(totalResources, 1);
			const scaledProgress = completionRatio * this._currentTargetProgress;

			// Ensure progress never goes backward
			const newValue = Math.max(
				this._lastReportedValue,
				Math.min(scaledProgress, this._currentTargetProgress)
			);

			if (this.progress) {
				this.progress.value = newValue;
			}
			this._loaderView?.setProgress(newValue);
			this._lastReportedValue = newValue;
			this._lastProgressTimestamp = now;

			if (this._monoConfig.debugLevel && this._monoConfig.debugLevel > 0) {
				console.log(`Progress: ${newValue.toFixed(1)}% ` +
					`(${resourcesLoaded}/${totalResources} resources, ` +
					`target: ${this._currentTargetProgress.toFixed(1)}%)`);
			}
		}

		private initProgress() {
			this.loader = this.body.querySelector(".uno-loader");

			const custom = Bootstrapper.isCustomLoader(this.loader);

			if (this.loader) {
				this.loader.id = "loading";

				// A custom loader's content is the app's: it follows data-phase and --uno-loader-progress instead
				const progress = custom ? null : this.loader.querySelector("progress");
				if (progress) {
					(<any>progress).value = ""; // indeterminate
				}
				this.progress = progress;

				// Already set when startup failed before this point
				this._loaderView ??= new LoaderView(this.loader, {
					format: this._unoConfig.uno_loader_progress_format ?? "none",
					statusText: this._unoConfig.uno_loader_status_text ?? false,
					logoAnimation: this._unoConfig.uno_loader_logo_animation ?? true,
					custom,
				});

				this.bodyObserver = new MutationObserver(() => {
					if (!this.loader.classList.contains("uno-keep-loader")) {
						// This version of Uno Platform cannot remove
						// bootstrapper's loader, so we must do it.
						this.removeLoader();
					}

					if (this.bodyObserver) {
						this.bodyObserver.disconnect();
						this.bodyObserver = null;
					}
				});

				this.bodyObserver.observe(this.body, { childList: true });

				// Used by Uno Platform to detect this bootstrapper version
				// can keep the loader displayed when requested
				this.loader.classList.add("uno-persistent-loader");
			}

			const configLoader = () => {
				if (manifest && manifest.lightThemeBackgroundColor) {
					this.loader.style.setProperty("--light-theme-bg-color", manifest.lightThemeBackgroundColor);
				}
				if (manifest && manifest.darkThemeBackgroundColor) {
					this.loader.style.setProperty("--dark-theme-bg-color", manifest.darkThemeBackgroundColor);
				}

				// The single-theme splashScreenColor applies to both themes, so per-theme values win.
				// It goes through the theme variables so the text colors can be derived from it.
				const hasPerThemeBackground =
					manifest && (manifest.lightThemeBackgroundColor || manifest.darkThemeBackgroundColor);
				if (manifest && !hasPerThemeBackground && manifest.splashScreenColor && manifest.splashScreenColor != "transparent") {
					this.loader.style.setProperty("--light-theme-bg-color", manifest.splashScreenColor);
					this.loader.style.setProperty("--dark-theme-bg-color", manifest.splashScreenColor);
				}

				if (manifest && manifest.accentColor) {
					this.loader.style.setProperty("--accent-color", manifest.accentColor);
				}
				if (manifest && manifest.lightThemeAccentColor) {
					this.loader.style.setProperty("--accent-color", manifest.lightThemeAccentColor);
				}
				if (manifest && manifest.darkThemeAccentColor) {
					this.loader.style.setProperty("--dark-theme-accent-color", manifest.darkThemeAccentColor);
				}
				if (manifest && (manifest.lightThemeForegroundColor || manifest.foregroundColor)) {
					this.loader.style.setProperty("--foreground-color", manifest.lightThemeForegroundColor || manifest.foregroundColor);
				}
				if (manifest && manifest.darkThemeForegroundColor) {
					this.loader.style.setProperty("--dark-theme-foreground-color", manifest.darkThemeForegroundColor);
				}
				const img = this.loader.querySelector("img");
				if (img) {
					// Local images are in the package folder; data: and other URLs with a scheme are used as they are
					const rewriteLocal = (src: string) =>
						/^[a-z][a-z0-9+.-]*:/i.test(src)
							? src
							: `${this._unoConfig.uno_app_base}/${src}`;

					// An SVG stays sharp at any scale; splashScreenImage stays a bitmap for the app's own splash screen
					const lightImage = manifest && (manifest.splashScreenVectorImage || manifest.splashScreenImage);
					const darkImage = manifest && (manifest.splashScreenVectorImageDark || manifest.splashScreenImageDark);

					// Only when index.html doesn't set its own logo
					const lightSrc = lightImage
						? rewriteLocal(lightImage)
						: img.getAttribute("src") || "https://uno-assets.platform.uno/logos/uno-splashscreen-light.png";
					const darkSrc = darkImage
						? rewriteLocal(darkImage)
						: null;

					// The baked src may spell the same URL differently
					if (img.src !== new URL(lightSrc, document.baseURI).href) {
						img.setAttribute("src", lightSrc);
					}

					// Like the markup the build bakes, so the logo follows theme changes
					if (darkSrc && darkSrc !== lightSrc) {
						let source = img.parentElement?.tagName === "PICTURE"
							? img.parentElement.querySelector("source")
							: null;
						if (!source) {
							const picture = document.createElement("picture");
							source = document.createElement("source");
							source.media = "(prefers-color-scheme: dark)";
							img.replaceWith(picture);
							picture.append(source, img);
						}
						if (source.getAttribute("srcset") !== darkSrc) {
							source.setAttribute("srcset", darkSrc);
						}
					}
				}
			};

			// Also when the build baked the manifest into index.html: that only makes the first paint right, and the
			// runtime accepts values the build skips, such as any CSS color
			let manifest = (<any>window)["UnoAppManifest"];
			if (!this.loader || custom) {
				// No loader, or the app owns it
			} else if (manifest) {
				configLoader();
			} else {

				for (var i = 0; i < this._unoConfig.uno_dependencies.length; i++) {
					if (this._unoConfig.uno_dependencies[i].endsWith('AppManifest')
						|| this._unoConfig.uno_dependencies[i].endsWith('AppManifest.js')) {
						ResourceLoader.require([this._unoConfig.uno_dependencies[i]], function () {
							manifest = (<any>window)["UnoAppManifest"];
							configLoader();
						});
						break;
					}
				}
			}
		}

		private isElectron() {
			return navigator.userAgent.indexOf('Electron') !== -1;
		}

		private initializeRequire() {

			// Uno.Wasm.Bootstrap is using "requirejs" by default, which is an AMD implementation
			// But when run with NodeJS or Electron, it's using CommonJS instead of AMD
			this._isUsingCommonJS = this._unoConfig.uno_shell_mode !== "BrowserEmbedded" && (Bootstrapper.ENVIRONMENT_IS_NODE || this.isElectron());

			if (this._unoConfig.uno_enable_tracing) console.log("Done loading the BCL");

			if (this._unoConfig.uno_dependencies && this._unoConfig.uno_dependencies.length !== 0) {
				let pending = this._unoConfig.uno_dependencies.length;

				const checkDone = (dependency: string) => {
					--pending;
					if (this._unoConfig.uno_enable_tracing) console.log(`Loaded dependency (${dependency}) - remains ${pending} other(s).`);
					if (pending === 0) {
						this.mainInit();
					}
				};

				this._unoConfig.uno_dependencies.forEach((dependency) => {
					if (this._unoConfig.uno_enable_tracing) console.log(`Loading dependency (${dependency})`);

					let processDependency = (instance: any) => {

						// If the module is built on emscripten, intercept its loading.
						if (instance && instance.HEAP8 !== undefined) {

							const existingInitializer = instance.onRuntimeInitialized;

							if (this._unoConfig.uno_enable_tracing) console.log(`Waiting for dependency (${dependency}) initialization`);

							instance.onRuntimeInitialized = () => {
								checkDone(dependency);

								if (existingInitializer)
									existingInitializer();
							};
						}
						else {
							checkDone(dependency);
						}
					};

					this.require([dependency], processDependency);
				});
			}
			else {
				// Reschedule the intialization to that the runtime can
				// properly initialize and exit `m.default` to provide dotnetRuntime.runMain
				setTimeout(() => {
					this.mainInit();
				}, 0);
			}
		}

		private require(modules: string[], callback: Function) {
			if (this._isUsingCommonJS) {
				modules.forEach(id => {
					// Emulate asynchronous process of AMD
					setTimeout(() => {
						const d = require('./' + id);
						callback(d);
					}, 0);
				});
			} else {
				if (typeof require === undefined) {
					throw `Require.js has not been loaded yet. If you have customized your index.html file, make sure that <script src="./require.js"></script> does not contain the defer directive.`;
				}

				ResourceLoader.require(modules, callback);
			}
		}

		private hasDebuggingEnabled() {
			return this._unoConfig.uno_debugging_enabled && this._currentBrowserIsChrome;
		}

		private attachDebuggerHotkey() {
			if (Bootstrapper.ENVIRONMENT_IS_WEB) {

				let loadAssemblyUrls = this._monoConfig.assets.map(a => a.name);

				//
				// Imported from https://github.com/aspnet/Blazor/tree/release/0.7.0
				//
				// History:
				//  2019-01-14: Adjustments to make the debugger helper compatible with Uno.Bootstrap.
				//

				this._currentBrowserIsChrome = (<any>window).chrome
					&& navigator.userAgent.indexOf("Edge") < 0; // Edge pretends to be Chrome

				this._hasReferencedPdbs = loadAssemblyUrls
					.some(function (url) { return /\.pdb$/.test(url); });

				// Use the combination shift+alt+D because it isn't used by the major browsers
				// for anything else by default
				const altKeyName = navigator.platform.match(/^Mac/i) ? "Cmd" : "Alt";

				if (this.hasDebuggingEnabled()) {
					console.info(`Debugging hotkey: Shift+${altKeyName}+D (when application has focus)`);
				}

				// Even if debugging isn't enabled, we register the hotkey so we can report why it's not enabled
				document.addEventListener("keydown", (evt) => {
					if (evt.shiftKey && (evt.metaKey || evt.altKey) && evt.code === "KeyD") {
						if (!this._hasReferencedPdbs) {
							console.error("Cannot start debugging, because the application was not compiled with debugging enabled.");
						}
						else if (!this._currentBrowserIsChrome) {
							console.error("Currently, only Chrome is supported for debugging.");
						}
						else {
							this.launchDebugger();
						}
					}
				});
			}
		}

		private launchDebugger() {

			//
			// Imported from https://github.com/aspnet/Blazor/tree/release/0.7.0
			//
			// History:
			//  2019-01-14: Adjustments to make the debugger helper compatible with Uno.Bootstrap.
			//

			// The noopener flag is essential, because otherwise Chrome tracks the association with the
			// parent tab, and then when the parent tab pauses in the debugger, the child tab does so
			// too (even if it's since navigated to a different page). This means that the debugger
			// itself freezes, and not just the page being debugged.
			//
			// We have to construct a link element and simulate a click on it, because the more obvious
			// window.open(..., 'noopener') always opens a new window instead of a new tab.
			const link = document.createElement("a");
			link.href = `_framework/debug?url=${encodeURIComponent(location.href)}`;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			link.click();
		}

		/**
		 * Registers the service worker once the app is up: its install downloads the boot files again (mostly
		 * from the HTTP cache) and then the offline files, which would otherwise compete with the first render.
		 */
		private scheduleInitializePWA() {
			if (typeof window !== "object" || !this._unoConfig.enable_pwa) {
				return;
			}

			const register = () => setTimeout(() => {
				const idle = (<any>globalThis).requestIdleCallback ?? ((callback: Function) => setTimeout(callback, 0));
				idle(() => this.initializePWA(), { timeout: 5000 });
			}, Bootstrapper.PWA_REGISTRATION_DELAY_MS);

			if (document.readyState === "complete") {
				register();
			} else {
				window.addEventListener("load", register, { once: true });
			}
		}

		private initializePWA() {

			if (typeof window === 'object' /* ENVIRONMENT_IS_WEB */) {

				if (this._unoConfig.enable_pwa && 'serviceWorker' in navigator) {
					if (navigator.serviceWorker.controller) {
						console.debug("Active service worker found, skipping register");
					} else {
						const _webAppBasePath = this._unoConfig.environmentVariables["UNO_BOOTSTRAP_WEBAPP_BASE_PATH"];

						console.debug(`Registering service worker for ${_webAppBasePath}`);

						navigator.serviceWorker
							.register(
								`${_webAppBasePath}service-worker.js`, {
								scope: _webAppBasePath,
								type: 'module',
								// The worker imports the root uno-config.js, whose URL doesn't change between deployments
								updateViaCache: 'none'
							})
							.then(function () {
								console.debug('Service Worker Registered');
							});
					}

					// Lets the worker cache the remaining offline files, or resume when a previous visit was cut short
					navigator.serviceWorker.ready.then(registration => registration.active?.postMessage("uno-precache"));
				}
			}
		}
	}
}
