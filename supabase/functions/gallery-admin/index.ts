import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigin = "https://munakata-h.github.io";
const pendingBucket = "gallery-pending";
const approvedBucket = "gallery-approved";
const allowedHeaders = "authorization, apikey, content-type, x-client-info";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
const adminEmail = Deno.env.get("GALLERY_ADMIN_EMAIL")?.trim().toLowerCase();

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
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

function getSecretKey(): string {
  if (!secretKeysJson) throw new Error("Supabase secret keys are not configured.");
  const keys = JSON.parse(secretKeysJson) as Record<string, unknown>;
  if (typeof keys.default !== "string" || !keys.default) {
    throw new Error("Default Supabase secret key is missing.");
  }
  return keys.default;
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  if (origin !== allowedOrigin) {
    return response({ error: "このサイトからの操作だけ受け付けています。" }, 403, null);
  }
  if (request.method === "OPTIONS") {
    return response(null, 204, origin);
  }
  if (request.method !== "GET" && request.method !== "POST") {
    return response({ error: "GETまたはPOSTリクエストのみ受け付けています。" }, 405, origin);
  }
  if (!supabaseUrl || !adminEmail) {
    console.error("Gallery admin configuration is incomplete.");
    return response({ error: "管理者機能の設定が完了していません。" }, 500, origin);
  }

  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const publishableKey = request.headers.get("apikey");
  if (!token || !publishableKey) {
    return response({ error: "管理者ログインが必要です。" }, 401, origin);
  }

  try {
    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userError } = await authClient.auth.getUser(token);
    if (userError || !userData.user?.email_confirmed_at) {
      return response({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401, origin);
    }
    if (userData.user.email?.trim().toLowerCase() !== adminEmail) {
      return response({ error: "このアカウントには管理者権限がありません。" }, 403, origin);
    }

    const serviceClient = createClient(supabaseUrl, getSecretKey(), {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    if (request.method === "GET") {
      const { data: pendingPhotos, error: pendingListError } = await serviceClient
        .from("gallery_photos")
        .select("id, storage_path")
        .eq("approved", false)
        .eq("storage_bucket", pendingBucket)
        .order("id", { ascending: true });
      if (pendingListError) {
        console.error("Could not list pending gallery photos.", pendingListError.message);
        return response({ error: "承認待ち写真を取得できませんでした。" }, 502, origin);
      }

      const { data: approvedPhotos, error: approvedListError } = await serviceClient
        .from("gallery_photos")
        .select("id, storage_path, created_at")
        .eq("approved", true)
        .eq("storage_bucket", approvedBucket)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1000);
      if (approvedListError) {
        console.error("Could not list approved gallery photos.", approvedListError.message);
        return response({ error: "公開中の写真を取得できませんでした。" }, 502, origin);
      }

      const pendingPreviews = await Promise.all((pendingPhotos || []).map(async (photo) => {
        if (typeof photo.storage_path !== "string" || !photo.storage_path) {
          throw new Error(`Photo ${photo.id} has an invalid storage path.`);
        }
        const { data, error } = await serviceClient.storage
          .from(pendingBucket)
          .createSignedUrl(photo.storage_path, 600);
        if (error || !data?.signedUrl) {
          throw new Error(`Could not create a preview for photo ${photo.id}.`);
        }
        return { id: photo.id, previewUrl: data.signedUrl };
      }));
      const approvedPreviews = await Promise.all((approvedPhotos || []).map(async (photo) => {
        if (typeof photo.storage_path !== "string" || !photo.storage_path) {
          throw new Error(`Photo ${photo.id} has an invalid storage path.`);
        }
        const { data, error } = await serviceClient.storage
          .from(approvedBucket)
          .createSignedUrl(photo.storage_path, 600);
        if (error || !data?.signedUrl) {
          throw new Error(`Could not create a preview for approved photo ${photo.id}.`);
        }
        return { id: photo.id, previewUrl: data.signedUrl };
      }));
      return response({
        photos: pendingPreviews,
        pendingPhotos: pendingPreviews,
        approvedPhotos: approvedPreviews,
      }, 200, origin);
    }

    let requestBody: unknown;
    try {
      requestBody = await request.json();
    } catch {
      return response({ error: "リクエスト内容を読み取れませんでした。" }, 400, origin);
    }
    if (
      typeof requestBody !== "object" ||
      requestBody === null ||
      !("action" in requestBody) ||
      (requestBody.action !== "approve" && requestBody.action !== "delete") ||
      !("id" in requestBody) ||
      typeof requestBody.id !== "number" ||
      !Number.isInteger(requestBody.id) ||
      requestBody.id < 1
    ) {
      return response({ error: "操作する写真を指定してください。" }, 400, origin);
    }
    const photoId = requestBody.id;

    if (requestBody.action === "delete") {
      const { data: photo, error: photoError } = await serviceClient
        .from("gallery_photos")
        .select("id, storage_path")
        .eq("id", photoId)
        .eq("approved", true)
        .eq("storage_bucket", approvedBucket)
        .single();
      if (photoError || !photo || typeof photo.storage_path !== "string") {
        return response({ error: "公開中のDB写真が見つかりません。一覧を更新してください。" }, 404, origin);
      }

      const { data: deletedPhoto, error: deleteError } = await serviceClient
        .from("gallery_photos")
        .delete()
        .eq("id", photoId)
        .eq("approved", true)
        .eq("storage_bucket", approvedBucket)
        .select("id")
        .single();
      if (deleteError || !deletedPhoto) {
        console.error("Could not delete gallery photo record.", deleteError?.message);
        return response({ error: "写真を削除できませんでした。もう一度一覧を確認してください。" }, 502, origin);
      }

      const { error: removeError } = await serviceClient.storage
        .from(approvedBucket)
        .remove([photo.storage_path]);
      if (removeError) {
        console.error("Could not remove deleted gallery photo from storage.", removeError.message);
      }
      return response({
        id: photoId,
        deleted: true,
        storageRemoved: !removeError,
      }, 200, origin);
    }

    const { data: photo, error: photoError } = await serviceClient
      .from("gallery_photos")
      .select("id, storage_path")
      .eq("id", photoId)
      .eq("approved", false)
      .eq("storage_bucket", pendingBucket)
      .single();
    if (photoError || !photo || typeof photo.storage_path !== "string") {
      return response({ error: "承認待ちの写真が見つかりません。一覧を更新してください。" }, 404, origin);
    }

    const { data: image, error: downloadError } = await serviceClient.storage
      .from(pendingBucket)
      .download(photo.storage_path);
    if (downloadError || !image) {
      console.error("Could not download pending photo.", downloadError?.message);
      return response({ error: "承認待ち写真を読み込めませんでした。" }, 502, origin);
    }

    const { error: uploadError } = await serviceClient.storage
      .from(approvedBucket)
      .upload(photo.storage_path, image, {
        contentType: "image/jpeg",
        upsert: false,
      });
    if (uploadError) {
      console.error("Could not copy photo to approved storage.", uploadError.message);
      return response({ error: "公開用の保存場所へ写真をコピーできませんでした。" }, 502, origin);
    }

    const { data: updatedPhoto, error: updateError } = await serviceClient
      .from("gallery_photos")
      .update({ storage_bucket: approvedBucket, approved: true })
      .eq("id", photoId)
      .eq("approved", false)
      .eq("storage_bucket", pendingBucket)
      .select("id")
      .single();
    if (updateError || !updatedPhoto) {
      const { error: cleanupError } = await serviceClient.storage
        .from(approvedBucket)
        .remove([photo.storage_path]);
      if (cleanupError) {
        console.error("Could not clean up unapproved copied photo.", cleanupError.message);
      }
      console.error("Could not approve gallery photo.", updateError?.message);
      return response({ error: "写真を承認できませんでした。もう一度一覧を確認してください。" }, 502, origin);
    }

    const { error: removeError } = await serviceClient.storage
      .from(pendingBucket)
      .remove([photo.storage_path]);
    if (removeError) {
      console.error("Could not remove approved photo from pending storage.", removeError.message);
    }
    return response({
      id: photoId,
      approved: true,
      pendingCopyRemoved: !removeError,
    }, 200, origin);
  } catch (error) {
    console.error("Gallery admin request failed.", error);
    return response({ error: "管理者操作に失敗しました。時間をおいて再度お試しください。" }, 500, origin);
  }
});
