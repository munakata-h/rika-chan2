import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigin = "https://munakata-h.github.io";
const pendingBucket = "gallery-pending";
const maxFileBytes = 4 * 1024 * 1024;
const maxPhotosPerRequest = 20;
const maxRequestBytes = maxFileBytes * maxPhotosPerRequest + 64 * 1024;
const allowedHeaders = "authorization, apikey, content-type, x-client-info";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const turnstileSecret = Deno.env.get("TURNSTILE_SECRET_KEY");
const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");

function response(
  body: Record<string, unknown> | null,
  status: number,
  origin: string | null,
): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Vary": "Origin",
  });
  if (origin === allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Headers", allowedHeaders);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  if (origin !== allowedOrigin) {
    return response({ error: "このサイトからの投稿だけ受け付けています。" }, 403, null);
  }

  if (request.method === "OPTIONS") {
    return response(null, 204, origin);
  }
  if (request.method !== "POST") {
    return response({ error: "POSTリクエストのみ受け付けています。" }, 405, origin);
  }

  if (!supabaseUrl || !turnstileSecret || !secretKeysJson) {
    console.error("Required gallery upload secrets are not configured.");
    return response({ error: "投稿機能の設定が完了していません。" }, 500, origin);
  }

  let secretKey: string;
  try {
    const secretKeys = JSON.parse(secretKeysJson) as Record<string, string>;
    secretKey = secretKeys.default;
    if (!secretKey) throw new Error("Default Supabase secret key is missing.");
  } catch (error) {
    console.error("Supabase secret key configuration is invalid.", error);
    return response({ error: "投稿機能の設定を確認できませんでした。" }, 500, origin);
  }

  const supabase = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > maxRequestBytes) {
      return response({ error: "一度に投稿できる写真は20枚までで、各写真は4MB以下にしてください。" }, 413, origin);
    }

    const formData = await request.formData();
    const token = formData.get("turnstileToken");
    const images: File[] = [];
    for (const value of formData.getAll("image")) {
      if (!(value instanceof File)) {
        return response({ error: "投稿する写真を正しく読み取れませんでした。" }, 400, origin);
      }
      images.push(value);
    }
    if (typeof token !== "string" || !token || images.length === 0) {
      return response({ error: "写真と投稿確認情報を送信してください。" }, 400, origin);
    }
    if (images.length > maxPhotosPerRequest) {
      return response({ error: "一度に投稿できる写真は20枚までです。" }, 413, origin);
    }

    for (let i = 0; i < images.length; i += 1) {
      const image = images[i];
      if (image.size < 3 || image.size > maxFileBytes || image.type !== "image/jpeg") {
        return response({ error: `写真${i + 1}はJPEG形式で4MB以下にしてください。` }, 400, origin);
      }

      const signature = new Uint8Array(await image.slice(0, 3).arrayBuffer());
      if (signature[0] !== 0xff || signature[1] !== 0xd8 || signature[2] !== 0xff) {
        return response({ error: `写真${i + 1}をJPEGとして読み取れませんでした。` }, 400, origin);
      }
    }

    const verificationBody = new URLSearchParams({
      secret: turnstileSecret,
      response: token,
    });
    const verificationResponse = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: verificationBody },
    );
    if (!verificationResponse.ok) {
      console.error("Turnstile verification request failed.", verificationResponse.status);
      return response({ error: "投稿確認に失敗しました。もう一度お試しください。" }, 502, origin);
    }

    const verification = await verificationResponse.json();
    if (verification.success !== true || verification.hostname !== "munakata-h.github.io") {
      return response({ error: "投稿確認に失敗しました。もう一度お試しください。" }, 403, origin);
    }

    const storagePaths: string[] = [];
    for (const image of images) {
      const storagePath = `${crypto.randomUUID()}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from(pendingBucket)
        .upload(storagePath, image, { contentType: "image/jpeg", upsert: false });
      if (uploadError) {
        console.error("Pending photo upload failed.", uploadError.message);
        if (storagePaths.length > 0) {
          const { error: cleanupError } = await supabase.storage
            .from(pendingBucket)
            .remove(storagePaths);
          if (cleanupError) {
            console.error("Could not remove partially uploaded pending photos.", cleanupError.message);
          }
        }
        return response({ error: "写真を保存できませんでした。時間をおいて再度お試しください。" }, 502, origin);
      }
      storagePaths.push(storagePath);
    }

    const { data, error: insertError } = await supabase
      .from("gallery_photos")
      .insert(storagePaths.map((storagePath) => ({
        storage_bucket: pendingBucket,
        storage_path: storagePath,
        content_type: "image/jpeg",
        approved: false,
      })))
      .select("id");
    if (insertError || !data || data.length !== storagePaths.length) {
      const { error: cleanupError } = await supabase.storage
        .from(pendingBucket)
        .remove(storagePaths);
      if (cleanupError) {
        console.error("Could not remove orphaned pending photos.", cleanupError.message);
      }
      console.error(
        "Pending photo record creation failed.",
        insertError?.message || "Unexpected number of inserted gallery photos.",
      );
      return response({ error: "投稿を記録できませんでした。時間をおいて再度お試しください。" }, 502, origin);
    }

    return response({
      ids: data.map((photo) => photo.id),
      status: "pending",
      accepted: data.length,
    }, 201, origin);
  } catch (error) {
    console.error("Gallery upload request failed.", error);
    return response({ error: "投稿に失敗しました。時間をおいて再度お試しください。" }, 500, origin);
  }
});
