// Boots the app from index.html pages that leave out parts of the loader markup.
// usage: node app.js <published wwwroot of the RayTracer sample> [port]   (the RayTracer fills #results)
const puppeteer = require("puppeteer");
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(process.argv[2]);
const port = parseInt(process.argv[3] || "8003");
const baseUrl = `http://localhost:${port}/`;
const timeoutMs = 60000;

const types = {
	".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
	".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

const removeLoader = html => html.replace(/<div class="uno-loader"[\s\S]*?<\/div>/, "");

// The loader is styled from UnoAppManifest when the app has one
const withAppManifest = html => html.replace("</head>",
	'<script>var UnoAppManifest = { splashScreenColor: "#00f", accentColor: "#f00", lightThemeBackgroundColor: "#fff", darkThemeBackgroundColor: "#000" };</script></head>');

// Each variant edits the published index.html
const variants = {
	"default page": html => html,
	"default page, UnoAppManifest": withAppManifest,
	"no loader": removeLoader,
	"no loader, UnoAppManifest": html => withAppManifest(removeLoader(html)),
	"loader without progress": html => html.replace(/<progress><\/progress>/, ""),
	"no uno-body": html => html.replace(/<div id="uno-body"[\s\S]*?<\/div>\s*<\/div>/, ""),
};

const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
let pageHtml = indexHtml;

const server = http.createServer((req, res) => {
	const urlPath = decodeURIComponent(new URL(req.url, baseUrl).pathname);
	const fileName = urlPath.endsWith("/") ? urlPath + "index.html" : urlPath;

	if (fileName === "/index.html") {
		res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
		return res.end(pageHtml);
	}

	const file = path.join(root, fileName);
	if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
		res.statusCode = 404;
		return res.end();
	}

	res.writeHead(200, { "content-type": types[path.extname(fileName)] || "application/octet-stream" });
	res.end(fs.readFileSync(file));
});

async function boot(browser, name) {
	pageHtml = variants[name](indexHtml);

	// A template change must not turn a variant into the default page
	if (name !== "default page" && pageHtml === indexHtml) {
		console.log(`FAIL: ${name}: the published index.html has no markup to remove`);
		return false;
	}

	const context = await browser.createBrowserContext();
	const page = await context.newPage();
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

	await context.close();

	const ok = started && errors.length === 0;
	console.log(ok
		? `OK: ${name}: started in ${Date.now() - start} ms`
		: `FAIL: ${name}: ${started ? "started" : `did not start within ${timeoutMs / 1000}s`}, ${errors.length} page error(s) ${errors.slice(0, 3).join(" | ")}`);
	return ok;
}

(async () => {
	await new Promise(resolve => server.listen(port, resolve));
	const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });

	let ok = true;
	for (const name of Object.keys(variants)) {
		ok = await boot(browser, name) && ok;
	}

	await browser.close();
	server.close();
	process.exit(ok ? 0 : 1);
})();
