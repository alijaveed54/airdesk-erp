import fs from "node:fs";
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
} from "@aws-sdk/client-s3";

const env = {};
for (const line of fs.readFileSync(".env.local", "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
  const at = line.indexOf("=");
  if (at > 0) env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
}

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  },
});

const ids = [
  "2e3538a3-4870-433b-b1fd-2d023b22421f",
  "59eb2490-bbf6-42d3-af54-6ef51e2edef1",
  "f36c8b31-6b37-47e5-983c-74a73947f253",
  "fa1f6184-bcd1-4e39-a641-277ce5bcdb07",
  "dda2c42f-593b-4a17-9683-2d8e81066391",
  "5d6fe61c-2973-4fef-a518-27ee72187d22",
  "008de26b-98c9-4f78-9f2b-70e3c5893eb2",
  "f60dd494-5e39-401f-8290-3a05ca09926d",
  "ddffaf80-bfa0-4b5a-8695-584f116818fc",
  "11dd8584-43ba-4548-b9e6-46c48412ae4e",
];

let token;
const keys = [];
do {
  const result = await s3.send(new ListObjectsV2Command({
    Bucket: env.R2_BUCKET_NAME,
    Prefix: "facebook-batches/",
    ContinuationToken: token,
    MaxKeys: 1000,
  }));
  keys.push(...(result.Contents || []).filter((o) => o.Key.includes("/jobs/")).map((o) => o.Key));
  token = result.NextContinuationToken;
} while (token);

for (const id of ids) {
  const key = keys.find((k) => k.includes(`/${id}.json`));
  if (!key) {
    console.log(JSON.stringify({ id: id.slice(0, 8), error: "job key not found" }));
    continue;
  }
  const object = await s3.send(new GetObjectCommand({ Bucket: env.R2_BUCKET_NAME, Key: key }));
  const job = JSON.parse(await object.Body.transformToString());
  const urls = Array.from(new Set((job.imageUrls || []).filter((u) => /^https:\/\//i.test(u))));
  let ok = 0;
  let bad = 0;
  for (const url of urls.slice(0, 5)) {
    const response = await fetch(url, { method: "HEAD" });
    if (response.ok) ok += 1;
    else bad += 1;
  }
  console.log(JSON.stringify({
    id: id.slice(0, 8),
    page: job.pageId === "102328171164013" ? "E" : "S",
    raw: job.imageUrls?.length || 0,
    dedup: urls.length,
    headOk: ok,
    headBad: bad,
    first: urls[0]?.slice(-40) || "",
  }));
}
