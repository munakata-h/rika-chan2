const config = window.GALLERY_CONFIG;
const imagesPerPage = 30;
const maxUploadBytes = 4 * 1024 * 1024;
let currentPage = 1;
let allPhotos = [];
let turnstileWidgetId;
let turnstileToken = "";

const gallery = document.getElementById("gallery");
const pagination = document.getElementById("pagination");
const galleryStatus = document.getElementById("gallery-status");
const overlay = document.getElementById("overlay");
const overlayImg = overlay.querySelector("img");
const uploadForm = document.getElementById("upload-form");
const photoInput = document.getElementById("photo-file");
const uploadButton = document.getElementById("upload-button");
const uploadStatus = document.getElementById("upload-status");

async function fetchGitHubPhotos() {
  const url = `https://api.github.com/repos/${config.githubUsername}/${config.githubRepository}/contents/`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GitHubの写真一覧を取得できませんでした（${response.status}）。`);
  }

  const files = await response.json();
  if (!Array.isArray(files)) {
    throw new Error("GitHubから写真一覧を正しく取得できませんでした。");
  }

  return files
    .filter((file) => file.type === "file" && /\.jpg$/i.test(file.name))
    .map((file) => ({
      src: `https://raw.githubusercontent.com/${config.githubUsername}/${config.githubRepository}/main/${encodeURIComponent(file.name)}`,
      alt: file.name,
    }))
    .sort((a, b) => a.alt.localeCompare(b.alt));
}

async function fetchApprovedPhotos() {
  const url = new URL(`${config.supabaseUrl}/rest/v1/gallery_photos`);
  url.searchParams.set("select", "id,storage_bucket,storage_path");
  url.searchParams.set("approved", "eq.true");
  url.searchParams.set("storage_bucket", `eq.${config.approvedBucket}`);
  url.searchParams.set("order", "id.desc");
  url.searchParams.set("limit", "1000");

  const response = await fetch(url, {
    headers: { apikey: config.publishableKey },
  });
  if (!response.ok) {
    throw new Error(`Supabaseから承認済み写真を取得できませんでした（${response.status}）。`);
  }

  const records = await response.json();
  if (!Array.isArray(records)) {
    throw new Error("Supabaseから写真情報を正しく取得できませんでした。");
  }

  return records.map((record) => {
    if (typeof record.storage_path !== "string" || !record.storage_path) {
      throw new Error("写真の保存先情報が正しくありません。");
    }

    const encodedPath = record.storage_path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return {
      src: `${config.supabaseUrl}/storage/v1/object/public/${config.approvedBucket}/${encodedPath}`,
      alt: `投稿写真 ${record.id}`,
    };
  });
}

async function fetchImageList() {
  galleryStatus.textContent = "写真を準備しています...";
  const results = await Promise.allSettled([
    fetchApprovedPhotos(),
    fetchGitHubPhotos(),
  ]);
  const errors = [];
  const approvedPhotos = results[0].status === "fulfilled" ? results[0].value : [];
  const existingPhotos = results[1].status === "fulfilled" ? results[1].value : [];

  if (results[0].status === "rejected") errors.push(results[0].reason.message);
  if (results[1].status === "rejected") errors.push(results[1].reason.message);

  allPhotos = [...approvedPhotos, ...existingPhotos];
  if (errors.length > 0) {
    galleryStatus.textContent = `一部の写真を読み込めませんでした。${errors.join(" ")}`;
  } else {
    galleryStatus.textContent = "";
  }
  displayGallery(currentPage);
}

function displayGallery(page) {
  gallery.replaceChildren();
  const start = (page - 1) * imagesPerPage;
  const end = Math.min(start + imagesPerPage, allPhotos.length);

  for (let i = start; i < end; i += 1) {
    const photo = allPhotos[i];
    const img = document.createElement("img");
    img.src = photo.src;
    img.alt = photo.alt;
    img.loading = "lazy";
    img.addEventListener("click", () => {
      overlayImg.src = photo.src;
      overlayImg.alt = photo.alt;
      overlay.style.display = "flex";
    });
    gallery.appendChild(img);
  }

  setupPagination();
}

function setupPagination() {
  pagination.replaceChildren();
  const pageCount = Math.ceil(allPhotos.length / imagesPerPage);

  for (let page = 1; page <= pageCount; page += 1) {
    const button = document.createElement("button");
    button.textContent = page;
    button.setAttribute("aria-label", `${page}ページ目`);
    if (page === currentPage) {
      button.className = "active";
      button.setAttribute("aria-current", "page");
    }
    button.addEventListener("click", () => {
      currentPage = page;
      displayGallery(currentPage);
      window.scrollTo(0, 0);
    });
    pagination.appendChild(button);
  }
}

function initializeTurnstile() {
  if (!window.turnstile) {
    uploadStatus.textContent = "投稿確認機能を読み込めませんでした。ページを再読み込みしてください。";
    uploadButton.disabled = true;
    return;
  }

  turnstileWidgetId = window.turnstile.render("#turnstile-widget", {
    sitekey: config.turnstileSiteKey,
    callback: (token) => {
      turnstileToken = token;
    },
    "expired-callback": () => {
      turnstileToken = "";
    },
    "error-callback": () => {
      turnstileToken = "";
      uploadStatus.textContent = "投稿確認に失敗しました。ページを再読み込みしてください。";
    },
  });
}

async function createJpegUpload(file) {
  const isHeic = /^image\/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
  let imageBlob = file;

  if (isHeic) {
    if (typeof window.heic2any !== "function") {
      throw new Error("HEIC変換機能を読み込めませんでした。JPEG写真を選んでください。");
    }
    const converted = await window.heic2any({
      blob: file,
      toType: "image/jpeg",
      quality: 0.85,
    });
    imageBlob = Array.isArray(converted) ? converted[0] : converted;
  } else if (file.type && file.type !== "image/jpeg") {
    throw new Error("JPEGまたはHEICの写真を選んでください。");
  }

  if (!(imageBlob instanceof Blob)) {
    throw new Error("写真をJPEGに変換できませんでした。");
  }

  const bitmap = await createImageBitmap(imageBlob);
  try {
    let scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("写真を処理できませんでした。");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

      for (const quality of [0.85, 0.75, 0.65]) {
        const compressed = await new Promise((resolve, reject) => {
          canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error("写真をJPEGに変換できませんでした。"));
          }, "image/jpeg", quality);
        });
        if (compressed.size <= maxUploadBytes) {
          return new File([compressed], "photo.jpg", { type: "image/jpeg" });
        }
      }
      scale *= 0.8;
    }
  } finally {
    bitmap.close();
  }

  throw new Error("写真が大きすぎます。別の写真を選んでください。");
}

async function submitPhoto(event) {
  event.preventDefault();
  uploadStatus.textContent = "";
  const selectedFile = photoInput.files[0];
  if (!selectedFile) {
    uploadStatus.textContent = "投稿する写真を選んでください。";
    return;
  }
  if (!turnstileToken) {
    uploadStatus.textContent = "投稿確認を完了してください。";
    return;
  }

  uploadButton.disabled = true;
  uploadStatus.textContent = "写真を準備しています...";

  try {
    const jpeg = await createJpegUpload(selectedFile);
    const formData = new FormData();
    formData.append("image", jpeg, "photo.jpg");
    formData.append("turnstileToken", turnstileToken);

    uploadStatus.textContent = "写真を送信しています...";
    const response = await fetch(config.uploadFunctionUrl, {
      method: "POST",
      headers: { apikey: config.publishableKey },
      body: formData,
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `投稿に失敗しました（${response.status}）。`);
    }

    photoInput.value = "";
    uploadStatus.textContent = "投稿を受け付けました。管理者の承認後にギャラリーへ公開されます。";
  } catch (error) {
    uploadStatus.textContent = error instanceof Error
      ? error.message
      : "投稿に失敗しました。時間をおいてもう一度お試しください。";
  } finally {
    turnstileToken = "";
    if (window.turnstile && turnstileWidgetId !== undefined) {
      window.turnstile.reset(turnstileWidgetId);
    }
    uploadButton.disabled = false;
  }
}

overlay.addEventListener("click", () => {
  overlay.style.display = "none";
  overlayImg.src = "";
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    overlay.style.display = "none";
    overlayImg.src = "";
  }
});
uploadForm.addEventListener("submit", submitPhoto);

initializeTurnstile();
fetchImageList();
