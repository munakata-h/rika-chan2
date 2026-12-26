const config = window.GALLERY_CONFIG;
const imagesPerPage = 30;
let currentPage = 1;
let allPhotos = [];

const gallery = document.getElementById("gallery");
const pagination = document.getElementById("pagination");
const galleryStatus = document.getElementById("gallery-status");
const overlay = document.getElementById("overlay");
const overlayImg = overlay.querySelector("img");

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
  url.searchParams.set("select", "id,storage_bucket,storage_path,created_at");
  url.searchParams.set("approved", "eq.true");
  url.searchParams.set("storage_bucket", `eq.${config.approvedBucket}`);
  url.searchParams.set("order", "created_at.desc,id.desc");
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

  allPhotos = [...existingPhotos, ...approvedPhotos];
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
    const item = document.createElement("figure");
    item.className = "gallery-item";

    const img = document.createElement("img");
    img.src = photo.src;
    img.alt = photo.alt;
    img.loading = "lazy";
    img.addEventListener("click", () => {
      overlayImg.src = photo.src;
      overlayImg.alt = photo.alt;
      overlay.style.display = "flex";
    });
    item.appendChild(img);

    const number = document.createElement("figcaption");
    number.className = "gallery-number";
    number.textContent = String(i + 1).padStart(4, "0");
    item.appendChild(number);
    gallery.appendChild(item);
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
fetchImageList();
