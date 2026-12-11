// Checks when the service worker is registered, and that a failed registration leaves the app running.
// usage: node registration.js <wwwroot of the RayTracer> <wwwroot of the RayTracer published with WasmShellEnableServiceWorker=false> [port]
// (the RayTracer fills #results)
const puppeteer = require("puppeteer");
const http = require("http");
const fs = require("fs");
const path = require("path");

const roots = { default: path.resolve(process.argv[2]), optOut: path.resolve(process.argv[3]) };
const port = parseInt(process.argv[4] || "8005");
const baseUrl = `http://localhost:${port}/`;
const timeoutMs = 60000;
// The bootstrapper registers the worker 3 seconds after the app has started, when the browser is idle (at most 5 more):
// a case waits until the registration has succeeded or a failure was reported, while proving no attempt takes a fixed wait
const settleTimeoutMs = 30000;
const absenceWaitMs = 12000;

const types = {
	".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
	".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

let root = roots.default;
let missingWorker = false;

const server = http.createServer((req, res) => {
	const urlPath = decodeURIComponent(new URL(req.url, baseUrl).pathname);
	const fileName = urlPath.endsWith("/") ? urlPath + "index.html" : urlPath;
	const file = path.join(root, fileName);

	if ((missingWorker && fileName === "/service-worker.js")
		|| !file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
		res.statusCode = 404;
		return res.end();
	}

	res.writeHead(200, { "content-type": types[path.extname(fileName)] || "application/octet-stream", "cache-control": "no-store" });
	res.end(fs.readFileSync(file));
});

// Each case runs in a fresh browser context, so no worker or cache carries over
async function run(browser, name, options, check) {
	root = options.root;
	missingWorker = !!options.missingWorker;

	const context = await browser.createBrowserContext();
	const page = await context.newPage();
	const log = [];
	page.on("console", msg => { log.push(`${msg.type()}: ${msg.text()}`); console.log(`BROWSER LOG: ${msg.text()}`); });
	page.on("pageerror", err => { log.push(`pageerror: ${err}`); console.log(`BROWSER ERROR: ${err}`); });

	await page.evaluateOnNewDocument(throwOnAccess => {
		window.addEventListener("unhandledrejection", e => console.log(`unhandledrejection: ${e.reason}`));
		if (throwOnAccess) {
			// What Chrome does in an opaque origin, such as a sandboxed iframe without allow-same-origin
			Object.defineProperty(Navigator.prototype, "serviceWorker", {
				get() { throw new DOMException("Service worker is disabled because the context is sandboxed", "SecurityError"); },
			});
		}
	}, !!options.throwOnAccess);

	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

	let ok = true;
	try {
		await page.waitForFunction(() => document.querySelector("#results")?.textContent, { timeout: timeoutMs, polling: 250 });
	} catch (e) {
		ok = false;
		console.log(`FAIL: ${name}: the app did not start within ${timeoutMs / 1000}s`);
	}

	if (ok) {
		const readState = async () => ({
			...await page.evaluate(async () => {
				let registrations = null;
				try {
					registrations = (await navigator.serviceWorker.getRegistrations()).length;
				} catch (e) {
					registrations = `${e}`;
				}
				return {
					registrations,
					enablePwa: globalThis.config?.enable_pwa,
					manifestLink: !!document.querySelector('link[rel="manifest"]'),
				};
			}),
			attempted: log.some(l => l.includes("Registering service worker")),
			warned: log.some(l => l.startsWith("warn:") && l.includes("service worker could not be registered")),
			errors: log.filter(l => l.startsWith("pageerror:") || l.includes("unhandledrejection:")),
		});

		let state;
		if (options.expectNoAttempt) {
			await new Promise(r => setTimeout(r, absenceWaitMs));
			state = await readState();
		} else {
			const settled = s => s.registrations === 1 || s.warned || s.errors.length;
			const deadline = Date.now() + settleTimeoutMs;
			state = await readState();
			while (!settled(state) && Date.now() < deadline) {
				await new Promise(r => setTimeout(r, 250));
				state = await readState();
			}
		}

		const failure = check(state);
		ok = !failure;
		console.log(ok
			? `OK: ${name}: ${JSON.stringify({ ...state, errors: state.errors.length })}`
			: `FAIL: ${name}: ${failure} ${JSON.stringify(state)}`);
	}

	await context.close();
	return ok;
}

(async () => {
	await new Promise(resolve => server.listen(port, resolve));
	const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });

	let ok = await run(browser, "default", { root: roots.default }, s =>
		!s.enablePwa ? "enable_pwa is not true"
			: !s.manifestLink ? "no manifest link"
				: s.registrations !== 1 ? "the service worker is not registered"
					: s.warned || s.errors.length ? "unexpected failure report" : null);

	ok = await run(browser, "WasmShellEnableServiceWorker=false", { root: roots.optOut, expectNoAttempt: true }, s =>
		s.enablePwa !== false ? "enable_pwa is not false"
			: !s.manifestLink ? "no manifest link"
				: s.attempted || s.registrations !== 0 ? "a registration was attempted"
					: s.warned || s.errors.length ? "unexpected failure report" : null) && ok;

	ok = await run(browser, "registration rejected (worker script 404)", { root: roots.default, missingWorker: true }, s =>
		!s.attempted ? "no registration was attempted"
			: s.registrations !== 0 ? "a service worker is registered"
				: s.errors.length ? "page error or unhandled rejection"
					: !s.warned ? "the failure was not reported" : null) && ok;

	ok = await run(browser, "navigator.serviceWorker throws", { root: roots.default, throwOnAccess: true }, s =>
		s.errors.length ? "page error or unhandled rejection"
			: !s.warned ? "the failure was not reported" : null) && ok;

	await browser.close();
	server.close();
	process.exit(ok ? 0 : 1);
})();
