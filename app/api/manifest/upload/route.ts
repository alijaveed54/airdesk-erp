import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILES = 20;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

// Manifest files are usually images or PDFs. Restrict to those types.
const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

function getR2Config() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucketName = process.env.R2_BUCKET_NAME;
  const publicUrl = process.env.R2_PUBLIC_URL;

  if (
    !accountId ||
    !accessKeyId ||
    !secretAccessKey ||
    !bucketName ||
    !publicUrl
  ) {
    throw new Error(
      "R2 environment variables are missing. Check Production Environment Variables.",
    );
  }

  return {
    bucketName,
    publicUrl: publicUrl.replace(/\/$/, ""),
    client: new S3Client({
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

function safeName(fileName: string) {
  const withoutExtension = fileName.replace(/\.[^.]+$/, "");
  const extension = fileName.split(".").pop()?.toLowerCase() || "bin";
  const base = withoutExtension
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);

  return `${base || "file"}.${extension}`;
}

export async function POST(request: Request) {
  try {
    const session = await getSession();

    if (!session) {
      return NextResponse.json(
        { success: false, message: "Not authenticated" },
        { status: 401 },
      );
    }

    const role = String(session.role || "")
      .trim()
      .toLowerCase();

    if (role === "supplier") {
      return NextResponse.json(
        {
          success: false,
          message: "Supplier accounts cannot upload manifest files",
        },
        { status: 403 },
      );
    }

    const formData = await request.formData();
    const candidates = [
      ...formData.getAll("files"),
      ...formData.getAll("file"),
    ];

    const files = candidates.filter(
      (value): value is File => value instanceof File && value.size > 0,
    );

    if (files.length === 0) {
      return NextResponse.json(
        { success: false, message: "At least one file is required" },
        { status: 400 },
      );
    }

    if (files.length > MAX_FILES) {
      return NextResponse.json(
        {
          success: false,
          message: `Maximum ${MAX_FILES} files are allowed per upload`,
        },
        { status: 400 },
      );
    }

    const { client, bucketName, publicUrl } = getR2Config();
    const now = new Date();
    const folder = `manifests/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1,
    ).padStart(2, "0")}`;

    const uploaded: Array<{
      url: string;
      key: string;
      name: string;
      size: number;
      type: string;
    }> = [];
    const failed: Array<{ name: string; message: string }> = [];

    for (const file of files) {
      try {
        if (!ALLOWED_TYPES.has(file.type)) {
          throw new Error(
            "Only JPG, PNG, WEBP, GIF and PDF files are allowed",
          );
        }

        if (file.size > MAX_FILE_SIZE) {
          throw new Error("File size cannot exceed 20 MB");
        }

        const key = `${folder}/${crypto.randomUUID()}-${safeName(file.name)}`;
        const buffer = Buffer.from(await file.arrayBuffer());

        await client.send(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: key,
            Body: buffer,
            ContentType: file.type,
            CacheControl: "public, max-age=31536000, immutable",
            Metadata: {
              originalname: encodeURIComponent(file.name),
              uploadedby: session.username,
              uploadedat: now.toISOString(),
              module: "manifest",
            },
          }),
        );

        uploaded.push({
          url: `${publicUrl}/${key}`,
          key,
          name: file.name,
          size: file.size,
          type: file.type,
        });
      } catch (error) {
        failed.push({
          name: file.name,
          message:
            error instanceof Error ? error.message : "File upload failed",
        });
      }
    }

    const success = uploaded.length > 0;

    return NextResponse.json(
      {
        success,
        message: success
          ? `${uploaded.length} file(s) uploaded successfully`
          : "No files were uploaded",
        uploadedCount: uploaded.length,
        failedCount: failed.length,
        uploaded,
        failed,
        urls: uploaded.map((item) => item.url),
        url: uploaded[0]?.url || "",
      },
      { status: success ? 200 : 400 },
    );
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Upload failed",
      },
      { status: 500 },
    );
  }
}
