import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(PROJECT_DIR, ".env.local");
const WORK_DIR = "C:/Users/ali javeed/WorkBuddy AI/2026-12-16-02-53-32";
const SOURCE_ROOT = "F:/09-12-2026/Irfan Timelines";
const STATE_PATH = path.join(WORK_DIR, "facebook-timeline-posts-state.json");
const LOG_PATH = path.join(WORK_DIR, "facebook-timeline-posts.log");
const GRAPH_VERSION = "v25.0";
const INTERVAL_MS = 2 * 60 * 1000;
const PAGES = [
  { pageId: "268113707101082", pageName: "Sooper Deals" },
  { pageId: "102328171164013", pageName: "Ethnofash" },
];
const CAPTION = "To Order, WhatsApp Us at: 050 473 3260";

function loadEnv() {
  const env = {};
  const text = readFileSync(ENV_PATH, "utf8").replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const at = clean.indexOf("=");
    if (at <= 0) continue;
    let value = clean.slice(at + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[clean.slice(0, at).trim()] = value;
  }
  return env;
}

const ENV = loadEnv();
const R2_PUBLIC_URL = String(ENV.R2_PUBLIC_URL || "").replace(/\/+$/, "");
if (!R2_PUBLIC_URL) throw new Error("R2_PUBLIC_URL missing");

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${ENV.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: envValue("R2_ACCESS_KEY_ID"),
    secretAccessKey: envValue("R2_SECRET_ACCESS_KEY"),
  },
});

function envValue(key) {
  return ENV[key];
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  mkdirSync(WORK_DIR, { recursive: true });
  appendFileSync(LOG_PATH, `${line}\n`, "utf8");
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function publicUrl(key) {
  return `${R2_PUBLIC_URL}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function seededShuffle(items, seed) {
  return [...items]
    .map((item) => ({
      item,
      hash: createHash("sha256").update(`${seed}|${item.name}|${item.path}`).digest("hex"),
    }))
    .sort((a, b) => a.hash.localeCompare(b.hash))
    .map((entry) => entry.item);
}

async function objectExists(key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: ENV.R2_BUCKET_NAME, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function uploadImage(file, folder, index) {
  const bytes = readFileSync(file.path);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const ext = path.extname(file.name).toLowerCase().replace(".", "") || "jpg";
  const key = `facebook-timelines/2026-12-16/${folder}/${String(index).padStart(3, "0")}-${hash}.${ext}`;
  if (!(await objectExists(key))) {
    const contentType = ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "png"
        ? "image/png"
        : "image/webp";
    await s3.send(new PutObjectCommand({
      Bucket: ENV.R2_BUCKET_NAME,
      Key: key,
      Body: bytes,
      ContentType: contentType,
      CacheControl: "public,max-age=31536000,immutable",
    }));
  }
  return publicUrl(key);
}

async function prepare() {
  log("Preparing timeline posts");
  const jobs = [];
  const existing = readJson(STATE_PATH, { jobs: [] });
  const existingByFolder = new Map((existing.jobs || []).map((job) => [job.folder, job]));

  for (let folder = 1; folder <= 27; folder += 1) {
    const dir = path.join(SOURCE_ROOT, String(folder));
    if (!existsSync(dir)) throw new Error(`Folder missing: ${dir}`);
    const files = readdirSync(dir)
      .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
      .map((name) => ({ name, path: path.join(dir, name) }));
    if (files.length === 0) throw new Error(`No images in folder ${folder}`);

    const previous = existingByFolder.get(folder);
    if (previous && previous.imageUrls?.length === files.length) {
      jobs.push(previous);
      log(`Reusing prepared folder ${folder}: ${previous.imageUrls.length} images`);
      continue;
    }

    const page = PAGES[(folder - 1) % 2];
    const seed = `${page.pageId}:${folder}:${Date.parse("2026-12-16T00:00:00Z")}`;
    const shuffled = seededShuffle(files, seed);

    const imageUrls = [];
    for (const [index, file] of shuffled.entries()) {
      imageUrls.push(await uploadImage(file, folder, index));
    }

    jobs.push({
      id: `timeline-${folder}`,
      folder,
      pageId: page.pageId,
      pageName: page.pageName,
      message: CAPTION,
      imageUrls,
      status: "pending",
      attempts: 0,
      publishedPostId: "",
      publishedAt: "",
      error: "",
    });
    log(`Prepared folder ${folder}: ${imageUrls.length} images -> ${page.pageName}`);
    writeJson(STATE_PATH, {
      createdAt: new Date().toISOString(),
      intervalMinutes: 2,
      jobs,
    });
  }
  log(`Prepared ${jobs.length} jobs at ${STATE_PATH}`);
}

async function loadPageTokens() {
  const response = await fetch(
    `https://api.airtable.com/v0/${ENV.AUTH_AIRTABLE_BASE_ID}/${encodeURIComponent(ENV.FACEBOOK_PAGES_TABLE || "Facebook Pages")}?pageSize=100`,
    { headers: { Authorization: `Bearer ${ENV.AUTH_AIRTABLE_TOKEN}` }, cache: "no-store" }
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.message || "Airtable page load failed");
  const tokens = {};
  for (const record of data.records || []) {
    const pageId = String(record.fields?.["Page ID"] || "");
    if (PAGES.some((p) => p.pageId === pageId)) {
      tokens[pageId] = String(record.fields?.["Page Token"] || "");
    }
  }
  return tokens;
}

async function graphPost(endpoint, token, params = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) body.set(key, String(value));
  }
  body.set("access_token", token);
  const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    throw new Error(data?.error?.message || `Graph POST ${endpoint} failed`);
  }
  return data;
}

async function saveHistory(job) {
  const response = await fetch(
    `https://api.airtable.com/v0/${ENV.AUTH_AIRTABLE_BASE_ID}/${encodeURIComponent(ENV.FACEBOOK_POST_HISTORY_TABLE || "Facebook Post History")}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENV.AUTH_AIRTABLE_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          Date: new Date().toISOString().slice(0, 10),
          User: "WorkBuddy timeline worker",
          "Page Name": job.pageName,
          "Page ID": job.pageId,
          Message: job.message,
          "Image URLs": job.imageUrls.join("\n"),
          Status: "Success",
          "Facebook Post ID": job.publishedPostId || "",
          Error: `Timeline folder ${job.folder}`,
        },
      }),
    }
  );
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    log(`History save failed for ${job.id}: ${data?.error?.message || response.status}`);
  }
}

async function publish(job, tokens) {
  const token = tokens[job.pageId];
  if (!token) throw new Error(`Token missing for ${job.pageId}`);
  const mediaIds = [];
  for (const [index, url] of job.imageUrls.entries()) {
    const uploaded = await graphPost("me/photos", token, {
      url,
      published: "false",
    });
    const id = String(uploaded?.id || "").trim();
    if (!id) throw new Error(`Upload ${index + 1} returned no id`);
    mediaIds.push({ media_fbid: id });
  }
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const result = await graphPost("me/feed", token, {
        message: job.message,
        attached_media: JSON.stringify(mediaIds),
      });
      return String(result?.post_id || result?.id || "");
    } catch (error) {
      lastError = error;
      log(`Feed attempt ${attempt}/3 failed for ${job.id}: ${error.message}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 15000));
    }
  }
  throw lastError;
}

async function run(limit = 0) {
  const state = readJson(STATE_PATH, null);
  if (!state?.jobs?.length) throw new Error("State missing. Run prepare first.");
  const tokens = await loadPageTokens();
  const pending = state.jobs.filter((job) => job.status === "pending");
  const queue = limit > 0 ? pending.slice(0, limit) : pending;
  log(`Run ${queue.length} of ${pending.length} pending`);

  for (const [index, job] of queue.entries()) {
    const live = state.jobs.find((j) => j.id === job.id);
    try {
      log(`Publishing ${live.id} folder ${live.folder} to ${live.pageName} (${live.imageUrls.length} images)`);
      live.attempts += 1;
      live.publishedPostId = await publish(live, tokens);
      live.publishedAt = new Date().toISOString();
      live.status = "posted";
      live.error = "";
      writeJson(STATE_PATH, state);
      log(`Posted ${live.id} -> ${live.publishedPostId}`);
      await saveHistory(live);
    } catch (error) {
      live.status = "failed";
      live.error = error instanceof Error ? error.message : String(error);
      writeJson(STATE_PATH, state);
      log(`FAILED ${live.id}: ${live.error}`);
    }
    if (index < queue.length - 1) await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
  }
  log("Run complete");
}

function status() {
  const state = readJson(STATE_PATH, null);
  if (!state) {
    console.log("No state file");
    return;
  }
  const counts = {};
  for (const job of state.jobs) counts[job.status] = (counts[job.status] || 0) + 1;
  console.log(JSON.stringify({
    counts,
    jobs: state.jobs.map((j) => ({
      id: j.id,
      folder: j.folder,
      page: j.pageName,
      images: j.imageUrls.length,
      status: j.status,
      publishedPostId: j.publishedPostId,
      error: j.error,
    })),
  }, null, 2));
}

const mode = process.argv[2] || "--status";
if (mode === "--prepare") await prepare();
else if (mode === "--run") await run(Number(process.argv[3] || 0));
else if (mode === "--status") status();
else throw new Error(`Unknown mode ${mode}`);
