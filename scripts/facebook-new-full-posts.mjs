import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  S3Client,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(PROJECT_DIR, ".env.local");
const WORK_DIR = "C:/Users/ali javeed/WorkBuddy AI/2026-12-16-02-53-32";
const STATE_PATH = path.join(WORK_DIR, "facebook-new-full-posts-state.json");
const LOG_PATH = path.join(WORK_DIR, "facebook-new-full-posts.log");
const GRAPH_VERSION = "v25.0";
const INTERVAL_MS = 10 * 60 * 1000;
const PAGES = [
  { pageId: "268113707101082", pageName: "Sooper Deals" },
  { pageId: "102328171164013", pageName: "Ethnofash" },
];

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
    accessKeyId: ENV.R2_ACCESS_KEY_ID,
    secretAccessKey: ENV.R2_SECRET_ACCESS_KEY,
  },
});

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

async function listProductKeys() {
  const keys = [];
  let token;
  do {
    const result = await s3.send(new ListObjectsV2Command({
      Bucket: ENV.R2_BUCKET_NAME,
      Prefix: "products/",
      ContinuationToken: token,
      MaxKeys: 1000,
    }));
    for (const object of result.Contents || []) {
      if (/\.(webp|jpe?g|png)$/i.test(object.Key || "")) keys.push(object.Key);
    }
    token = result.NextContinuationToken;
  } while (token);
  return keys;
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

function graphPostUrl(endpoint) {
  return `https://graph.facebook.com/${GRAPH_VERSION}/${endpoint}`;
}

async function graphPost(endpoint, token, params = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) body.set(key, String(value));
  }
  body.set("access_token", token);
  const response = await fetch(graphPostUrl(endpoint), {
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
          User: "WorkBuddy full-image worker",
          "Page Name": job.pageName,
          "Page ID": job.pageId,
          Message: job.message,
          "Image URLs": job.imageUrls.join("\n"),
          Status: "Success",
          "Facebook Post ID": job.publishedPostId || "",
          Error: `Full image repost job: ${job.id}`,
        },
      }),
    }
  );
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    log(`History save failed for ${job.id}: ${data?.error?.message || response.status}`);
  }
}

async function prepare() {
  log("Preparing 10 full-image posts");
  const keys = await listProductKeys();
  log(`Found ${keys.length} product images in R2`);
  if (keys.length < 800) throw new Error("Not enough product images");

  const selectedKeys = keys.slice(0, 700);
  const jobs = [];
  for (let i = 0; i < 10; i += 1) {
    const page = PAGES[i % 2];
    const slice = selectedKeys.slice(i * 70, (i + 1) * 70);
    jobs.push({
      id: `full-${i + 1}`,
      pageId: page.pageId,
      pageName: page.pageName,
      message: "To Order, WhatsApp Us at: 050 473 3260",
      imageUrls: slice.map(publicUrl),
      imageKeys: slice,
      status: "pending",
      attempts: 0,
      publishedPostId: "",
      publishedAt: "",
      error: "",
    });
  }

  writeJson(STATE_PATH, {
    createdAt: new Date().toISOString(),
    intervalMinutes: 10,
    imagesPerPost: 70,
    jobs,
  });
  log(`Prepared ${jobs.length} jobs at ${STATE_PATH}`);
  for (const job of jobs) log(`JOB ${job.id} ${job.pageName} images=${job.imageUrls.length}`);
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
  const result = await graphPost("me/feed", token, {
    message: job.message,
    attached_media: JSON.stringify(mediaIds),
  });
  return String(result?.post_id || result?.id || "");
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
      log(`Publishing ${live.id} (${live.pageName}, ${live.imageUrls.length} images)`);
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
