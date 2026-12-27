"use strict";

const express = require("express");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_TOKEN = (process.env.TMDB_READ_ACCESS_TOKEN || "").trim();
const REQUEST_TIMEOUT_MS = 15000;

const ALLOWED_TRENDING_TYPES = new Set(["all", "movie", "tv"]);
const ALLOWED_TRENDING_WINDOWS = new Set(["day", "week"]);
const ALLOWED_MOVIE_CATEGORIES = new Set(["popular", "now_playing", "top_rated", "upcoming"]);
const ALLOWED_TV_CATEGORIES = new Set(["popular", "on_the_air", "top_rated", "airing_today"]);
const ALLOWED_GENRE_TYPES = new Set(["movie", "tv"]);

// Basic security & CORS headers
app.disable("x-powered-by");
app.use((req, res, next) => {
res.setHeader("Access-Control-Allow-Origin", "*");
res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
res.setHeader("Access-Control-Allow-Headers", "Accept, Content-Type, X-Client-App");
res.setHeader("X-Content-Type-Options", "nosniff");
if (req.method === "OPTIONS") {
return res.sendStatus(204);
}
return next();
});

function parsePage(rawPage) {
const num = Number.parseInt(String(rawPage || "1"), 10);
if (Number.isNaN(num) || num < 1) return 1;
return Math.min(num, 500);
}

function isPositiveInt(value) {
return /^\d+$/.test(value) && Number.parseInt(value, 10) > 0;
}

async function tmdbFetch(path, params = {}) {
if (!TMDB_TOKEN) {
const err = new Error("Server misconfigured: TMDB_READ_ACCESS_TOKEN environment variable is missing.");
err.statusCode = 500;
throw err;
}

const url = new URL(${TMDB_BASE}${path});
for (const [key, value] of Object.entries(params)) {
if (value !== undefined && value !== null && String(value).length > 0) {
url.searchParams.set(key, String(value));
}
}

const controller = new AbortController();
const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

try {
const response = await fetch(url.toString(), {
method: "GET",
headers: {
Authorization: Bearer ${TMDB_TOKEN},
Accept: "application/json"
},
signal: controller.signal
});

const data = await response.json().catch(() => null);  

if (!response.ok) {  
  const message =  
    (data && data.status_message) || `TMDB upstream returned HTTP ${response.status}`;  
  const err = new Error(message);  
  err.statusCode = response.status === 404 ? 404 : response.status === 429 ? 429 : 502;  
  throw err;  
}  

return data;

} catch (err) {
if (err && err.name === "AbortError") {
const timeoutErr = new Error("TMDB upstream request timed out.");
timeoutErr.statusCode = 504;
throw timeoutErr;
}
throw err;
} finally {
clearTimeout(timeoutId);
}
}

function asyncHandler(fn) {
return (req, res) => {
Promise.resolve(fn(req, res)).catch((err) => {
const status = Number.isInteger(err && err.statusCode) ? err.statusCode : 502;
res.status(status).json({
error: (err && err.message) || "Unexpected backend proxy error."
});
});
};
}

// Optional root ping for Render default health check
app.get("/", (_req, res) => {
res.json({
status: "ok",
service: "zovix-play-proxy",
apiBase: "/api/v1/"
});
});

// 1. GET /api/v1/health
app.get("/api/v1/health", (_req, res) => {
res.json({
status: TMDB_TOKEN ? "ok" : "missing_token",
service: "zovix-play-proxy"
});
});

// 2. GET /api/v1/trending/:mediaType/:timeWindow?page=1
app.get(
"/api/v1/trending/:mediaType/:timeWindow",
asyncHandler(async (req, res) => {
const mediaType = String(req.params.mediaType || "").toLowerCase();
const timeWindow = String(req.params.timeWindow || "").toLowerCase();

if (!ALLOWED_TRENDING_TYPES.has(mediaType)) {  
  return res.status(400).json({ error: "Invalid mediaType. Use all, movie, or tv." });  
}  
if (!ALLOWED_TRENDING_WINDOWS.has(timeWindow)) {  
  return res.status(400).json({ error: "Invalid timeWindow. Use day or week." });  
}  

const page = parsePage(req.query.page);  
const data = await tmdbFetch(`/trending/${mediaType}/${timeWindow}`, {  
  page,  
  language: "en-US"  
});  
return res.json(data);

})
);

// 3. GET /api/v1/movies/:category?page=1
app.get(
"/api/v1/movies/:category",
asyncHandler(async (req, res) => {
const category = String(req.params.category || "").toLowerCase();
if (!ALLOWED_MOVIE_CATEGORIES.has(category)) {
return res.status(400).json({
error: "Invalid movie category. Use popular, now_playing, top_rated, or upcoming."
});
}

const page = parsePage(req.query.page);  
const data = await tmdbFetch(`/movie/${category}`, {  
  page,  
  language: "en-US"  
});  
return res.json(data);

})
);

// 4. GET /api/v1/tv/:category?page=1  AND  7. GET /api/v1/tv/:id
// Combined into one route to avoid Express 4/5 parameter collision between category and numeric ID.
app.get(
"/api/v1/tv/:param",
asyncHandler(async (req, res) => {
const param = String(req.params.param || "").trim().toLowerCase();

// Numeric -> TV Series Detail (GET /api/v1/tv/{id})  
if (isPositiveInt(param)) {  
  const data = await tmdbFetch(`/tv/${param}`, {  
    append_to_response: "credits,videos,similar",  
    language: "en-US"  
  });  
  return res.json(data);  
}  

// Category -> TV Series List (GET /api/v1/tv/{category}?page=1)  
if (ALLOWED_TV_CATEGORIES.has(param)) {  
  const page = parsePage(req.query.page);  
  const data = await tmdbFetch(`/tv/${param}`, {  
    page,  
    language: "en-US"  
  });  
  return res.json(data);  
}  

return res.status(400).json({  
  error: "Invalid TV parameter. Use a numeric TV ID or popular, on_the_air, top_rated, airing_today."  
});

})
);

// 5. GET /api/v1/search/multi?query=...&page=1
app.get(
"/api/v1/search/multi",
asyncHandler(async (req, res) => {
const query = String(req.query.query || "").trim();
const page = parsePage(req.query.page);

if (!query) {  
  return res.json({  
    page: 1,  
    total_pages: 1,  
    total_results: 0,  
    results: []  
  });  
}  

const data = await tmdbFetch("/search/multi", {  
  query,  
  page,  
  include_adult: "false",  
  language: "en-US"  
});  
return res.json(data);

})
);

// 6. GET /api/v1/movie/:id
app.get(
"/api/v1/movie/:id",
asyncHandler(async (req, res) => {
const id = String(req.params.id || "").trim();
if (!isPositiveInt(id)) {
return res.status(400).json({ error: "Invalid movie ID. Expected a positive integer." });
}

const data = await tmdbFetch(`/movie/${id}`, {  
  append_to_response: "credits,videos,similar",  
  language: "en-US"  
});  
return res.json(data);

})
);

// 8. GET /api/v1/genres/:mediaType
app.get(
"/api/v1/genres/:mediaType",
asyncHandler(async (req, res) => {
const mediaType = String(req.params.mediaType || "").toLowerCase();
if (!ALLOWED_GENRE_TYPES.has(mediaType)) {
return res.status(400).json({ error: "Invalid mediaType. Use movie or tv." });
}

const data = await tmdbFetch(`/genre/${mediaType}/list`, {  
  language: "en-US"  
});  
return res.json(data);

})
);

// 404 fallback (Express 4 & 5 safe)
app.use((req, res) => {
res.status(404).json({
error: Route not found: ${req.method} ${req.originalUrl}
});
});

// Start server bound to 0.0.0.0 for Render compatibility
const server = app.listen(PORT, "0.0.0.0", () => {
console.log(Zovix Play proxy listening on port ${PORT});
if (!TMDB_TOKEN) {
console.warn("WARNING: TMDB_READ_ACCESS_TOKEN is not set. API calls will return HTTP 500.");
}
});

// Graceful shutdown on Render redeploy/sleep
process.on("SIGTERM", () => {
server.close(() => process.exit(0));
});
