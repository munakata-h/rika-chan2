const config = window.GALLERY_CONFIG;

const loginSection = document.getElementById("login-section");
const loginForm = document.getElementById("admin-login-form");
const loginButton = document.getElementById("login-button");
const loginStatus = document.getElementById("login-status");
const adminSection = document.getElementById("admin-section");
const refreshButton = document.getElementById("refresh-button");
const logoutButton = document.getElementById("logout-button");
const adminStatus = document.getElementById("admin-status");
const pendingPhotos = document.getElementById("pending-photos");
const approvedPhotos = document.getElementById("approved-photos");

if (!window.supabase || typeof window.supabase.createClient !== "function") {
  loginStatus.textContent = "管理者ログイン機能を読み込めませんでした。ページを再読み込みしてください。";
  loginButton.disabled = true;
  throw new Error("Supabase Auth client failed to load.");
}

const supabaseClient = window.supabase.createClient(config.supabaseUrl, config.publishableKey);

function setAuthenticated(authenticated) {
  loginSection.hidden = authenticated;
  adminSection.hidden = !authenticated;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    throw new Error("サーバーから正しい応答を受け取れませんでした。");
  }
}

async function callAdminFunction(session, method, body) {
  const response = await fetch(config.adminFunctionUrl, {
    method,
    headers: {
      apikey: config.publishableKey,
      Authorization: `Bearer ${session.access_token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await readJson(response);
  if (!response.ok) {
    throw new Error(result.error || `管理者機能でエラーが発生しました（${response.status}）。`);
  }
  return result;
}

async function fetchGitHubPhotoCount() {
  const url = `https://api.github.com/repos/${config.githubUsername}/${config.githubRepository}/contents/`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GitHubの写真一覧を取得できませんでした（${response.status}）。`);
  }

  const files = await response.json();
  if (!Array.isArray(files)) {
    throw new Error("GitHubから写真一覧を正しく取得できませんでした。");
  }

  return files.filter((file) => file.type === "file" && /\.jpg$/i.test(file.name)).length;
}

async function getSession() {
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error("管理者ログインが必要です。");
  return data.session;
}

function createPhotoCard(photo, session) {
  const card = document.createElement("article");
  card.className = "admin-photo";

  const image = document.createElement("img");
  image.src = photo.previewUrl;
  image.alt = `投稿写真 ID ${photo.id}`;
  image.loading = "lazy";
  card.appendChild(image);

  const details = document.createElement("p");
  details.textContent = `投稿ID: ${photo.id}`;
  card.appendChild(details);

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "承認して公開";
  button.addEventListener("click", async () => {
    if (!window.confirm(`投稿ID ${photo.id} の写真を承認して公開しますか？`)) return;

    button.disabled = true;
    adminStatus.textContent = `投稿ID ${photo.id} を承認しています...`;
    try {
      const result = await callAdminFunction(session, "POST", {
        action: "approve",
        id: photo.id,
      });
      const loaded = await loadAdminPhotos();
      if (loaded) {
        adminStatus.textContent = result.pendingCopyRemoved
          ? `投稿ID ${photo.id} を承認して公開しました。`
          : `投稿ID ${photo.id} は公開されましたが、承認待ち側のコピーを削除できませんでした。`;
      } else {
        const refreshError = adminStatus.textContent;
        adminStatus.textContent = `投稿ID ${photo.id} は承認されましたが、一覧を更新できませんでした。${refreshError}`;
      }
    } catch (error) {
      adminStatus.textContent = error instanceof Error
        ? error.message
        : "写真を承認できませんでした。時間をおいて再度お試しください。";
      button.disabled = false;
    }
  });
  card.appendChild(button);
  return card;
}

function createApprovedPhotoCard(photo, session, galleryNumber) {
  const card = document.createElement("article");
  card.className = "admin-photo";

  const image = document.createElement("img");
  image.src = photo.previewUrl;
  image.alt = `ギャラリー番号 ${String(galleryNumber).padStart(4, "0")} の写真`;
  image.loading = "lazy";
  card.appendChild(image);

  const details = document.createElement("p");
  details.className = "gallery-number";
  details.textContent = String(galleryNumber).padStart(4, "0");
  card.appendChild(details);

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "このDB写真を削除";
  button.addEventListener("click", async () => {
    const number = String(galleryNumber).padStart(4, "0");
    if (!window.confirm(`ギャラリー番号 ${number} の写真を削除しますか？この操作は元に戻せません。`)) return;

    button.disabled = true;
    adminStatus.textContent = `ギャラリー番号 ${number} の写真を削除しています...`;
    try {
      const result = await callAdminFunction(session, "POST", {
        action: "delete",
        id: photo.id,
      });
      if (result.deleted !== true) {
        throw new Error("削除結果を確認できませんでした。写真一覧を更新してください。");
      }

      const loaded = await loadAdminPhotos();
      const deletionStatus = result.storageRemoved
        ? `ギャラリー番号 ${number} の写真を削除しました。`
        : `ギャラリー番号 ${number} の写真情報を削除しましたが、保存ファイルを削除できませんでした。`;
      if (loaded) {
        adminStatus.textContent = deletionStatus;
      } else {
        const refreshError = adminStatus.textContent;
        adminStatus.textContent = `${deletionStatus} 一覧も更新できませんでした。${refreshError}`;
      }
    } catch (error) {
      adminStatus.textContent = error instanceof Error
        ? error.message
        : "写真を削除できませんでした。時間をおいて再度お試しください。";
      button.disabled = false;
    }
  });
  card.appendChild(button);
  return card;
}

async function loadAdminPhotos() {
  adminStatus.textContent = "承認待ちの写真を読み込んでいます...";
  pendingPhotos.replaceChildren();
  approvedPhotos.replaceChildren();
  refreshButton.disabled = true;
  let loaded = false;
  try {
    const session = await getSession();
    const [result, githubPhotoCount] = await Promise.all([
      callAdminFunction(session, "GET"),
      fetchGitHubPhotoCount(),
    ]);
    if (!Array.isArray(result.pendingPhotos) || !Array.isArray(result.approvedPhotos)) {
      throw new Error("写真一覧を正しく読み込めませんでした。");
    }

    for (const photo of result.pendingPhotos) {
      if (!Number.isInteger(photo.id) || typeof photo.previewUrl !== "string") {
        throw new Error("写真一覧のデータ形式が正しくありません。");
      }
      pendingPhotos.appendChild(createPhotoCard(photo, session));
    }
    for (let i = 0; i < result.approvedPhotos.length; i += 1) {
      const photo = result.approvedPhotos[i];
      if (!Number.isInteger(photo.id) || typeof photo.previewUrl !== "string") {
        throw new Error("公開中の写真一覧のデータ形式が正しくありません。");
      }
      approvedPhotos.appendChild(
        createApprovedPhotoCard(photo, session, githubPhotoCount + i + 1),
      );
    }

    const pendingStatus = result.pendingPhotos.length === 0
      ? "承認待ちの写真はありません。"
      : `${result.pendingPhotos.length}枚の承認待ち写真があります。`;
    adminStatus.textContent = `${pendingStatus} 公開中のDB写真: ${result.approvedPhotos.length}枚。`;
    loaded = true;
  } catch (error) {
    adminStatus.textContent = error instanceof Error
      ? error.message
      : "写真一覧を読み込めませんでした。";
  } finally {
    refreshButton.disabled = false;
  }
  return loaded;
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  loginStatus.textContent = "";
  const email = document.getElementById("admin-email").value.trim();
  const password = document.getElementById("admin-password").value;
  try {
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    loginForm.reset();
    setAuthenticated(true);
    await loadAdminPhotos();
  } catch (error) {
    loginStatus.textContent = error instanceof Error
      ? error.message
      : "ログインできませんでした。メールアドレスとパスワードを確認してください。";
  } finally {
    loginButton.disabled = false;
  }
});

refreshButton.addEventListener("click", loadAdminPhotos);
logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    const { error } = await supabaseClient.auth.signOut();
    if (error) throw error;
    setAuthenticated(false);
    pendingPhotos.replaceChildren();
    approvedPhotos.replaceChildren();
    adminStatus.textContent = "";
  } catch (error) {
    adminStatus.textContent = error instanceof Error
      ? error.message
      : "ログアウトできませんでした。";
  } finally {
    logoutButton.disabled = false;
  }
});

supabaseClient.auth.getSession().then(({ data, error }) => {
  if (error) {
    loginStatus.textContent = error.message;
    return;
  }
  if (data.session) {
    setAuthenticated(true);
    loadAdminPhotos();
  }
}).catch((error) => {
  loginStatus.textContent = error instanceof Error
    ? error.message
    : "ログイン状態を確認できませんでした。";
});
