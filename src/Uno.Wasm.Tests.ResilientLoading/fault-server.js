// Serves a published app, failing the first request of every boot resource.
// usage: node fault-server.js <wwwroot> <port>
//
// Faults rotate between a connection reset mid-body, a stall (headers and part of the body, then 25 seconds of silence)
// and a 503. Retries succeed. Entry points loaded by index.html itself (index.html, require.js,
// uno-bootstrap.js, stylesheets) are not faulted: nothing can retry them.
// The browser's runtime module always gets a 503 to exercise cache-busting dynamic imports.
// /late.html is index.html with uno-bootstrap.js imported after the load event.
// With the stale=1 cookie, /uno-config.js (without a query) names another package, as a copy cached from an earlier
// deployment would.
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(process.argv[2]);
const port = parseInt(process.argv[3] || "8001");

const types = {
	".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
	".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".dat": "application/octet-stream",
};

const seen = new Set();
const faults = ["reset", "stall", "503"];
let faultIndex = 0;
const log = { requests: 0, faults: {}, runtimeModuleRetries: [] };

function isFaultable(urlPath) {
	const name = path.basename(urlPath);
	return !["index.html", "late.html", "require.js", "uno-bootstrap.js", "service-worker.js"].includes(name)
		&& !name.endsWith(".css")
		&& (urlPath.includes("/_framework/") || urlPath.includes("/package_") || name === "uno-config.js");
}

function lateHtml() {
	return fs.readFileSync(path.join(root, "index.html"), "utf8").replace(
		/<script type="module" src="([^"]+)"><\/script>/,
		(_, src) => `<script>addEventListener("load", () => { const s = document.createElement("script"); s.type = "module"; s.src = "${src}"; document.head.appendChild(s); });</script>`);
}

http.createServer((req, res) => {
	log.requests++;
	const url = new URL(req.url, "http://localhost");
	const urlPath = decodeURIComponent(url.pathname);
	const isRuntimeModule = /^\/_framework\/dotnet\.runtime(?:\.[^/]+)?\.js$/.test(urlPath);

	if (urlPath === "/__log") {
		res.setHeader("content-type", "application/json");
		return res.end(JSON.stringify(log));
	}

	let body;
	let fileName = urlPath;
	if (urlPath === "/late.html") {
		body = Buffer.from(lateHtml());
	} else {
		fileName = urlPath === "/" ? "/index.html" : urlPath;
		const file = path.join(root, fileName);
		const relative = path.relative(root, file);
		if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
			res.statusCode = 404;
			return res.end();
		}
		body = fs.readFileSync(file);

		if (urlPath === "/uno-config.js" && !url.search && /(^|;\s*)stale=1/.test(req.headers.cookie || "")) {
			body = Buffer.from(body.toString("utf8").replace(/package_[0-9a-f]+/g, "package_0000000000000000000000000000000000000000"));
		}
	}

	let fault = null;
	if (isFaultable(urlPath) && !seen.has(urlPath) && (!isRuntimeModule || !url.search)) {
		seen.add(urlPath);
		fault = isRuntimeModule ? "503" : faults[faultIndex++ % faults.length];
		log.faults[urlPath] = fault;
	}

	if (fault === "503") {
		res.statusCode = 503;
		return res.end("unavailable");
	}

	res.writeHead(200, {
		"content-type": types[path.extname(fileName)] || "application/octet-stream",
		"content-length": body.length,
		"cache-control": "no-store",
	});

	if (fault === null) {
		if (isRuntimeModule && url.search && log.faults[urlPath] === "503") {
			log.runtimeModuleRetries.push(urlPath + url.search);
		}
		return res.end(body);
	}

	// Let client timeouts fire before closing a stalled response that may be shared with a preload.
	res.write(body.subarray(0, Math.floor(body.length / 2)));
	const disconnect = setTimeout(() => res.destroy(), fault === "reset" ? 50 : 25000);
	res.once("close", () => clearTimeout(disconnect));
}).listen(port, () => console.log(`fault server on http://localhost:${port}/ serving ${root}`));
