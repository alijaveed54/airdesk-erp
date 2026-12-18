import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(PROJECT_DIR, ".env.local");
const WORK_DIR = "C:/Users/ali javeed/WorkBuddy AI/2026-12-16-02-53-32";
const STATE_PATH = path.join(WORK_DIR, "facebook-repost-state.json");
const LOG_PATH = path.join(WORK_DIR, "facebook-repost.log");
const GRAPH_VERSION = "v25.0";
const PAGE_IDS = ["102328171164013", "268113707101082"];
const INTERVAL_MS = 10 * 60 * 1000;

function loadEnv() {
  const env = {};
  const text = readFileSync(ENV_PATH, "utf8").replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const at = clean.indexOf("=");
    if (at <= 0) continue;
    const key = clean.slice(0, at).trim();
    let value = clean.slice(at + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

const ENV = loadEnv();
const AIRTABLE_TOKEN = ENV.AUTH_AIRTABLE_TOKEN || ENV.AIRTABLE_API_KEY || "";
const AIRTABLE_BASE = ENV.ERP_ADMIN_BASE_ID || ENV.AUTH_AIRTABLE_BASE_ID || "";
const PAGES_TABLE = ENV.FACEBOOK_PAGES_TABLE || "Facebook Pages";
const HISTORY_TABLE = ENV.FACEBOOK_POST_HISTORY_TABLE || "Facebook Post History";
const R2_PUBLIC_URL = String(ENV.R2_PUBLIC_URL || "").replace(/\/+$/, "");

if (!AIRTABLE_TOKEN || !AIRTABLE_BASE) throw new Error("Airtable config missing");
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
  appendFileSync(LOG_PATH, line + "\n", "utf8");
}

function airtableUrl(table, suffix = "") {
  return `https://api.airtable.com/v0/${AIRTABLE_BASE}/${encodeURIComponent(table)}${suffix}`;
}

async function airtableFetch({ table, suffix = "", method = "GET", body }) {
  const response = await fetch(airtableUrl(table, suffix), {
    method,
    headers: {
      Authorization: `Bearer ${AIRTABLE_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || `Airtable ${method} failed`);
  return data;
}

function pktDate(input) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(input));
}

function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function loadPages() {
  const records = [];
  let offset;
  do {
    const params = new URLSearchParams({ pageSize: "100" });
    if (offset) params.set("offset", offset);
    const data = await airtableFetch({ table: PAGES_TABLE, suffix: `?${params}` });
    records.push(...(data.records || []));
    offset = data.offset;
  } while (offset);
  return records
    .filter((r) => PAGE_IDS.includes(String(r.fields?.["Page ID"] || "")))
    .map((r) => ({
      recordId: r.id,
      pageId: String(r.fields["Page ID"]),
      pageName: String(r.fields["Page Name"] || ""),
      pageToken: String(r.fields["Page Token"] || ""),
      active: r.fields.Active === true,
      defaultCaption: String(r.fields["Default Caption"] || ""),
    }));
}

async function graphGet(path, token, params = {}) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  url.searchParams.set("access_token", token);
  const response = await fetch(url, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data?.error?.message || `Graph GET ${path} failed`);
  return data;
}

async function graphPost(path, token, params = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) body.set(key, String(value));
  }
  body.set("access_token", token);
  const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) throw new Error(data?.error?.message || `Graph POST ${path} failed`);
  return data;
}

function imageUrlsFromPost(post) {
  const urls = [];
  for (const attachment of post.attachments?.data || []) {
    const src = attachment.media?.image?.src;
    if (src) urls.push(src);
    for (const sub of attachment.subattachments?.data || []) {
      const subSrc = sub.media?.image?.src;
      if (subSrc) urls.push(subSrc);
    }
  }
  return [...new Set(urls)];
}

function count(value) {
  const raw = value?.summary?.total_count ?? value;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function fetchPosts(page) {
  const fields = [
    "id",
    "message",
    "created_time",
    "reactions.limit(0).summary(true)",
    "comments.limit(0).summary(true)",
    "shares",
    "attachments{media_type,url,media,subattachments{media,url,media_type}}",
  ].join(",");
  const since = Math.floor(Date.now() / 1000) - 16 * 24 * 60 * 60;
  let url = `https://graph.facebook.com/${GRAPH_VERSION}/me/published_posts?fields=${encodeURIComponent(fields)}&since=${since}&limit=100`;
  const posts = [];
  let guard = 0;
  while (url && guard++ < 20) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${page.pageToken}` }, cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data?.error?.message || "Fetching posts failed");
    posts.push(...(data.data || []));
    url = data.paging?.next || "";
  }
  return posts;
}

async function copyImageToR2({ pageId, postId, index, sourceUrl }) {
  const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Image download ${response.status}`);
  const contentType = response.headers.get("content-type") || "image/jpeg";
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = createHash("sha1").update(sourceUrl).digest("hex").slice(0, 10);
  const key = `facebook-reposts/${pageId}/${postId}/${String(index).padStart(2, "0")}-${hash}.jpg`;
  await s3.send(new PutObjectCommand({
    Bucket: ENV.R2_BUCKET_NAME,
    Key: key,
    Body: bytes,
    ContentType: contentType,
    CacheControl: "public,max-age=31536000,immutable",
  }));
  return `${R2_PUBLIC_URL}/${key}`;
}

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

async function prepare() {
  log("Prepare: loading pages");
  const pages = await loadPages();
  if (pages.length !== 2) throw new Error(`Expected 2 pages, found ${pages.length}`);

  const today = pktDate(new Date());
  const startDate = shiftDate(today, -14);
  const endDate = shiftDate(today, -1);
  log(`Prepare: window ${startDate} to ${endDate} (PKT)`);

  const byPage = {};
  for (const page of pages) {
    const posts = await fetchPosts(page);
    const grouped = new Map();
    for (const post of posts) {
      const date = pktDate(post.created_time);
      if (date < startDate || date > endDate) continue;
      const current = grouped.get(date);
      const score = {
        reactions: count(post.reactions),
        comments: count(post.comments),
        shares: count(post.shares),
        time: new Date(post.created_time).getTime(),
      };
      if (!current || score.reactions > current.score.reactions ||
          (score.reactions === current.score.reactions && score.comments > current.score.comments) ||
          (score.reactions === current.score.reactions && score.comments === current.score.comments && score.time > current.score.time)) {
        grouped.set(date, { date, post, score });
      }
    }
    byPage[page.pageId] = [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date));
    log(`Prepare: ${page.pageName} selected ${byPage[page.pageId].length} daily posts from ${posts.length} total`);
  }

  const allDates = [...new Set([...Object.values(byPage).flat().map((x) => x.date)])].sort();
  const jobs = [];
  for (let i = 0; i < allDates.length; i++) {
    const date = allDates[i];
    const order = i % 2 === 0 ? pages.map((p) => p.pageId) : [...pages.map((p) => p.pageId)].reverse();
    for (const pageId of order) {
      const item = byPage[pageId].find((x) => x.date === date);
      if (!item) continue;
      const urls = imageUrlsFromPost(item.post);
      const copied = [];
      for (let j = 0; j < urls.length; j++) {
        try {
          copied.push(await copyImageToR2({ pageId, postId: item.post.id, index: j, sourceUrl: urls[j] }));
        } catch (error) {
          log(`Prepare: image copy failed for ${pageId} ${item.post.id} #${j}: ${error.message}`);
        }
      }
      const page = pages.find((p) => p.pageId === pageId);
      const message = String(item.post.message || page.defaultCaption || "").trim();
      jobs.push({
        id: `${pageId}:${date}`,
        date,
        pageId,
        pageName: page.pageName,
        sourcePostId: item.post.id,
        message,
        imageUrls: copied,
        sourceImageCount: urls.length,
        score: item.score,
        status: "pending",
        attempts: 0,
        publishedPostId: "",
        publishedAt: "",
        error: "",
      });
    }
  }

  const existing = readJson(STATE_PATH, { jobs: [] });
  const oldById = new Map((existing.jobs || []).map((job) => [job.id, job]));
  for (const job of jobs) {
    const old = oldById.get(job.id);
    if (old && (old.status === "posted" || old.status === "failed")) {
      job.status = old.status;
      job.attempts = old.attempts || 0;
      job.publishedPostId = old.publishedPostId || "";
      job.publishedAt = old.publishedAt || "";
      job.error = old.error || "";
    }
  }

  writeJson(STATE_PATH, {
    createdAt: new Date().toISOString(),
    intervalMinutes: 10,
    window: { startDate, endDate },
    jobs,
  });
  log(`Prepare: ${jobs.length} jobs written to ${STATE_PATH}`);
  for (const job of jobs) {
    log(`JOB ${job.date} ${job.pageName} likes=${job.score.reactions} comments=${job.score.comments} images=${job.imageUrls.length}/${job.sourceImageCount}`);
  }
}

async function saveHistory(job) {
  try {
    await airtableFetch({
      table: HISTORY_TABLE,
      method: "POST",
      body: {
        fields: {
          Date: new Date().toISOString().slice(0, 10),
          User: "WorkBuddy repost worker",
          "Page Name": job.pageName,
          "Page ID": job.pageId,
          Message: job.message,
          "Image URLs": job.imageUrls.join("\n"),
          Status: "Success",
          "Facebook Post ID": job.publishedPostId || "",
          Error: `Repost source: ${job.sourcePostId}`,
        },
      },
    });
  } catch (error) {
    log(`History save failed for ${job.id}: ${error.message}`);
  }
}

async function publishJob(job, pages) {
  const page = pages.find((p) => p.pageId === job.pageId);
  if (!page) throw new Error(`Token missing for ${job.pageId}`);
  const message = job.message;
  const urls = job.imageUrls;
  let result;
  if (urls.length === 0) {
    result = await graphPost("me/feed", page.pageToken, { message });
  } else if (urls.length === 1) {
    result = await graphPost("me/photos", page.pageToken, {
      url: urls[0],
      caption: message,
      published: "true",
    });
  } else {
    const mediaIds = [];
    for (const url of urls) {
      const uploaded = await graphPost("me/photos", page.pageToken, { url, published: "false" });
      const id = String(uploaded?.id || "").trim();
      if (!id) throw new Error("Facebook image upload ID missing");
      mediaIds.push({ media_fbid: id });
    }
    result = await graphPost("me/feed", page.pageToken, {
      message,
      attached_media: JSON.stringify(mediaIds),
    });
  }
  return String(result?.post_id || result?.id || "");
}

async function run() {
  const state = readJson(STATE_PATH, null);
  if (!state?.jobs?.length) throw new Error("State missing. Run prepare first.");
  const pages = await loadPages();
  const pending = state.jobs.filter((job) => job.status === "pending");
  const limit = Number(process.argv[3] || 0);
  const queue = limit > 0 ? pending.slice(0, limit) : pending;
  log(`Run: ${queue.length} of ${pending.length} pending (total ${state.jobs.length})`);

  for (const [index, job] of queue.entries()) {
    const live = state.jobs.find((j) => j.id === job.id);
    try {
      log(`Publishing ${live.id}`);
      live.attempts += 1;
      live.publishedPostId = await publishJob(live, pages);
      live.publishedAt = new Date().toISOString();
      live.status = "posted";
      live.error = "";
      writeJson(STATE_PATH, state);
      log(`Posted ${live.id} -> ${live.publishedPostId}`);
      await saveHistory(live);
    } catch (error) {
      live.status = "failed";
      live.error = error.message;
      writeJson(STATE_PATH, state);
      log(`FAILED ${live.id}: ${error.message}`);
    }
    if (index < queue.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    }
  }
  log("Run: queue complete");
}

function status() {
  const state = readJson(STATE_PATH, null);
  if (!state) {
    console.log("No state file");
    return;
  }
  const counts = { pending: 0, posted: 0, failed: 0 };
  for (const job of state.jobs) counts[job.status] = (counts[job.status] || 0) + 1;
  console.log(JSON.stringify({ counts, window: state.window, jobs: state.jobs.map((j) => ({ id: j.id, status: j.status, publishedAt: j.publishedAt, publishedPostId: j.publishedPostId, error: j.error })) }, null, 2));
}

const mode = process.argv[2] || "--status";
if (mode === "--prepare") await prepare();
else if (mode === "--run") await run();
else if (mode === "--status") status();
else throw new Error(`Unknown mode: ${mode}`);
