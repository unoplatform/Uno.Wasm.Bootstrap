// Boots the app in pages whose user agent names Electron but that have no Node integration, like a VS Code webview.
// usage: node app.js <published wwwroot of the RayTracer sample> [port]   (the RayTracer fills #results)
const puppeteer = require("puppeteer");
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(process.argv[2]);
const port = parseInt(process.argv[3] || "8004");
const baseUrl = `http://localhost:${port}/`;
const timeoutMs = 60000;

const types = {
	".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
	".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

const electronUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Code/1.136.0 Chrome/142.0.7444.175 Electron/39.2.3 Safari/537.36";

// The app loads modules through uno_dependencies, which is where the module system matters
const unoConfig = fs.readFileSync(path.join(root, "uno-config.js"), "utf8");
if (!/config\.uno_dependencies = \[\s*"/.test(unoConfig)) {
	console.log("FAIL: the published uno-config.js has no uno_dependencies to load");
	process.exit(1);
}

let shellMode = null;

const server = http.createServer((req, res) => {
	const urlPath = decodeURIComponent(new URL(req.url, baseUrl).pathname);
	const fileName = urlPath.endsWith("/") ? urlPath + "index.html" : urlPath;

	// Apps work around the user agent test today by setting the shell mode to BrowserEmbedded
	if (fileName === "/uno-config.js" && shellMode) {
		res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
		return res.end(unoConfig.replace(/config\.uno_shell_mode = "[^"]*";/, `config.uno_shell_mode = "${shellMode}";`));
	}

	const file = path.join(root, fileName);
	if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
		res.statusCode = 404;
		return res.end();
	}

	res.writeHead(200, { "content-type": types[path.extname(fileName)] || "application/octet-stream", "cache-control": "no-store" });
	res.end(fs.readFileSync(file));
});

async function boot(browser, name, userAgent, mode) {
	shellMode = mode;

	const context = await browser.createBrowserContext();
	const page = await context.newPage();
	if (userAgent) {
		await page.setUserAgent(userAgent);
	}

	const errors = [];
	page.on("console", msg => console.log(`BROWSER LOG: ${msg.text()}`));
	page.on("pageerror", err => { errors.push(String(err)); console.log(`BROWSER ERROR: ${err}`); });

	const start = Date.now();
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

	let started = true;
	try {
		await page.waitForFunction(() => document.querySelector("#results")?.textContent, { timeout: timeoutMs, polling: 250 });
	} catch (e) {
		started = false;
	}

	const seen = await page.evaluate(() => ({ userAgent: navigator.userAgent, shellMode: globalThis.config?.uno_shell_mode }));
	await context.close();

	const ok = started && errors.length === 0 && (!userAgent || seen.userAgent === userAgent) && (!mode || seen.shellMode === mode);
	console.log(ok
		? `OK: ${name}: started in ${Date.now() - start} ms (shell mode ${seen.shellMode})`
		: `FAIL: ${name}: ${started ? "started" : `did not start within ${timeoutMs / 1000}s`}, ${errors.length} page error(s) ${errors.slice(0, 3).join(" | ")} (user agent ${seen.userAgent}, shell mode ${seen.shellMode})`);
	return ok;
}

(async () => {
	await new Promise(resolve => server.listen(port, resolve));
	const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });

	let ok = await boot(browser, "browser user agent", null, null);
	ok = await boot(browser, "Electron user agent", electronUserAgent, null) && ok;
	ok = await boot(browser, "Electron user agent, BrowserEmbedded shell mode", electronUserAgent, "BrowserEmbedded") && ok;

	await browser.close();
	server.close();
	process.exit(ok ? 0 : 1);
})();
