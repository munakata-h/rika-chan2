const config = window.GALLERY_CONFIG;
const maxUploadBytes = 4 * 1024 * 1024;
const maxPhotosPerUpload = 20;
let turnstileWidgetId;
let turnstileToken = "";

const uploadForm = document.getElementById("upload-form");
const photoInput = document.getElementById("photo-file");
const uploadButton = document.getElementById("upload-button");
const uploadStatus = document.getElementById("upload-status");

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
  const selectedFiles = Array.from(photoInput.files || []);
  if (selectedFiles.length === 0) {
    uploadStatus.textContent = "投稿する写真を選んでください。";
    return;
  }
  if (selectedFiles.length > maxPhotosPerUpload) {
    uploadStatus.textContent = `一度に投稿できる写真は${maxPhotosPerUpload}枚までです。`;
    return;
  }
  if (!turnstileToken) {
    uploadStatus.textContent = "投稿確認を完了してください。";
    return;
  }

  uploadButton.disabled = true;
  uploadStatus.textContent = "写真を準備しています...";

  try {
    const jpegFiles = [];
    for (let i = 0; i < selectedFiles.length; i += 1) {
      uploadStatus.textContent = `写真を準備しています... ${i + 1}/${selectedFiles.length}`;
      jpegFiles.push(await createJpegUpload(selectedFiles[i]));
    }

    const formData = new FormData();
    for (let i = 0; i < jpegFiles.length; i += 1) {
      formData.append("image", jpegFiles[i], `photo-${i + 1}.jpg`);
    }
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
    if (result.accepted !== jpegFiles.length) {
      throw new Error("投稿結果を確認できませんでした。時間をおいて投稿一覧を確認してください。");
    }

    photoInput.value = "";
    uploadStatus.textContent = `${result.accepted}枚の投稿を受け付けました。管理者の承認後にギャラリーへ公開されます。`;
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

uploadForm.addEventListener("submit", submitPhoto);
initializeTurnstile();
