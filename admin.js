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
      card.remove();
      adminStatus.textContent = result.pendingCopyRemoved
        ? `投稿ID ${photo.id} を承認して公開しました。`
        : `投稿ID ${photo.id} は公開されましたが、承認待ち側のコピーを削除できませんでした。`;
      if (pendingPhotos.childElementCount === 0) {
        adminStatus.textContent += " 承認待ちの写真はありません。";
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

async function loadPendingPhotos() {
  adminStatus.textContent = "承認待ちの写真を読み込んでいます...";
  pendingPhotos.replaceChildren();
  refreshButton.disabled = true;
  try {
    const session = await getSession();
    const result = await callAdminFunction(session, "GET");
    if (!Array.isArray(result.photos)) {
      throw new Error("写真一覧を正しく読み込めませんでした。");
    }

    if (result.photos.length === 0) {
      adminStatus.textContent = "承認待ちの写真はありません。";
      return;
    }

    for (const photo of result.photos) {
      if (!Number.isInteger(photo.id) || typeof photo.previewUrl !== "string") {
        throw new Error("写真一覧のデータ形式が正しくありません。");
      }
      pendingPhotos.appendChild(createPhotoCard(photo, session));
    }
    adminStatus.textContent = `${result.photos.length}枚の承認待ち写真があります。`;
  } catch (error) {
    adminStatus.textContent = error instanceof Error
      ? error.message
      : "写真一覧を読み込めませんでした。";
  } finally {
    refreshButton.disabled = false;
  }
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
    await loadPendingPhotos();
  } catch (error) {
    loginStatus.textContent = error instanceof Error
      ? error.message
      : "ログインできませんでした。メールアドレスとパスワードを確認してください。";
  } finally {
    loginButton.disabled = false;
  }
});

refreshButton.addEventListener("click", loadPendingPhotos);
logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    const { error } = await supabaseClient.auth.signOut();
    if (error) throw error;
    setAuthenticated(false);
    pendingPhotos.replaceChildren();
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
    loadPendingPhotos();
  }
}).catch((error) => {
  loginStatus.textContent = error instanceof Error
    ? error.message
    : "ログイン状態を確認できませんでした。";
});
