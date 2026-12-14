(() => {
  const state = {
    mode: "local", // "local" | "vercel" | "browser"
    uploadType: "video", // "video" | "photo" | "music"
    isAdmin: sessionStorage.getItem("bloodline_admin") === "1",
    canUpload: sessionStorage.getItem("bloodline_upload_ok") === "1",
    videos: [],
    category: "All",
    search: "",
    generatedThumbBlob: null,
    activeVideo: null,
  };

  const $ = (id) => document.getElementById(id);

  // --- IndexedDB Fallback (for zero-config Vercel deploy without Cloudinary) ---
  const IDB_NAME = "streamhub_videos_db";
  const IDB_STORE = "videos";

  function openIDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "id", autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGetAll() {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result || []).reverse());
      req.onerror = () => reject(req.error);
    });
  }

  async function idbAdd(record) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const req = tx.objectStore(IDB_STORE).add(record);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(id) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const req = tx.objectStore(IDB_STORE).delete(Number(id));
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function showToast(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.remove("hidden");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.add("hidden"), 3200);
  }

  function openModal(id) {
    $(id).classList.remove("hidden");
  }

  function closeModal(id) {
    $(id).classList.add("hidden");
    if (id === "playerModal") {
      const player = $("videoPlayer");
      player.pause();
      player.removeAttribute("src");
      player.load();
      const audio = $("audioPlayer");
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
  }

  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => closeModal(el.getAttribute("data-close")));
  });

  $("menuToggleBtn").addEventListener("click", () => {
    $("sidebar").classList.toggle("collapsed");
  });

  async function openUploadModal(type) {
    if (!state.canUpload && !state.isAdmin) {
      const pwd = prompt("Enter Upload Password:");
      if (!pwd) return;
      try {
        const res = await fetch("/api/check_upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: pwd }),
        });
        if (!res.ok && !(res.status === 404 && pwd === "Upload@123")) {
          showToast("Wrong Upload Password!");
          return;
        }
      } catch {
        if (pwd !== "Upload@123") {
          showToast("Wrong Upload Password!");
          return;
        }
      }
      state.canUpload = true;
      sessionStorage.setItem("bloodline_upload_ok", "1");
    }
    state.uploadType = type;
    const isPhoto = type === "photo";
    const isMusic = type === "music";
    $("uploadModalTitle").textContent = isPhoto
      ? "Upload New Photo"
      : isMusic
      ? "Upload New Music"
      : "Upload New Video";
    $("fileInputLabel").innerHTML = isPhoto
      ? "Photo File (JPG, PNG, WebP, GIF)"
      : isMusic
      ? "Music File (MP3, WAV, OGG, M4A)"
      : `Video File (MP4, WebM, MOV — Max <span id="maxSizeLabel">200</span> MB)`;
    $("videoFile").accept = isPhoto
      ? "image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
      : isMusic
      ? "audio/mpeg,audio/wav,audio/ogg,audio/mp4,.mp3,.wav,.ogg,.m4a"
      : "video/mp4,video/webm,video/quicktime,video/ogg,.mp4,.webm,.mov,.m4v";
    $("submitUploadBtn").textContent = isPhoto
      ? "Publish Photo"
      : isMusic
      ? "Publish Music"
      : "Publish Video";
    if (isMusic) $("videoCategory").value = "Music";
    $("uploadDate").value = new Date().toISOString().split("T")[0];
    $("uploadError").classList.add("hidden");
    openModal("uploadModal");
  }

  $("openUploadBtn").addEventListener("click", () => openUploadModal("video"));
  $("openUploadPhotoBtn").addEventListener("click", () => openUploadModal("photo"));
  $("openUploadMusicBtn").addEventListener("click", () => openUploadModal("music"));

  // Auto-generate thumbnail preview from selected video frame
  $("videoFile").addEventListener("change", () => {
    const file = $("videoFile").files[0];
    state.generatedThumbBlob = null;
    if (!file) return;

    const url = URL.createObjectURL(file);
    const tempVid = document.createElement("video");
    tempVid.muted = true;
    tempVid.playsInline = true;
    tempVid.src = url;

    tempVid.addEventListener("loadeddata", () => {
      tempVid.currentTime = Math.min(1.5, (tempVid.duration || 2) / 2);
    });

    tempVid.addEventListener("seeked", () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(tempVid, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (blob) {
            state.generatedThumbBlob = blob;
            if (!$("customThumbFile").files.length) {
              $("thumbPreviewImg").src = URL.createObjectURL(blob);
              $("thumbPreviewImg").classList.remove("hidden");
              $("thumbPlaceholder").classList.add("hidden");
            }
          }
          URL.revokeObjectURL(url);
        },
        "image/jpeg",
        0.82
      );
    });
  });

  $("customThumbFile").addEventListener("change", () => {
    const file = $("customThumbFile").files[0];
    if (file) {
      $("thumbPreviewImg").src = URL.createObjectURL(file);
      $("thumbPreviewImg").classList.remove("hidden");
      $("thumbPlaceholder").classList.add("hidden");
    }
  });

  $("uploadForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("uploadError");
    errEl.classList.add("hidden");

    const videoFile = $("videoFile").files[0];
    if (!videoFile) {
      errEl.textContent = "Please choose a video file.";
      errEl.classList.remove("hidden");
      return;
    }

    const title = $("videoTitle").value.trim();
    const ownerName = $("ownerName").value.trim();
    const uploadDate = $("uploadDate").value;
    const category = $("videoCategory").value;

    const progressWrap = $("uploadProgressWrap");
    const progressBar = $("uploadProgressBar");
    progressWrap.classList.remove("hidden");
    progressBar.style.width = "0%";
    $("submitUploadBtn").disabled = true;

    try {
      if (state.mode === "browser") {
        const thumbBlob = state.uploadType === "photo"
          ? videoFile
          : ($("customThumbFile").files[0] || state.generatedThumbBlob || null);
        await idbAdd({
          media_type: state.uploadType,
          title,
          owner_name: ownerName,
          upload_date: uploadDate,
          category,
          video_blob: videoFile,
          thumb_blob: thumbBlob,
          views: 0,
        });
        progressBar.style.width = "100%";
      } else {
        let uploadUrl = "/api/videos/upload";
        const formData = new FormData();

        if (state.mode === "vercel") {
          const signRes = await fetch("/api/sign", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title, owner_name: ownerName, upload_date: uploadDate, category }),
          });
          const signData = await signRes.json();
          if (!signRes.ok) {
            throw new Error(signData.error || "Failed to initialize upload");
          }
          const resourceType = state.uploadType === "photo" ? "image" : "video";
          uploadUrl = `https://api.cloudinary.com/v1_1/${signData.cloud_name}/${resourceType}/upload`;
          formData.append("file", videoFile);
          formData.append("api_key", signData.api_key);
          formData.append("timestamp", signData.timestamp);
          formData.append("signature", signData.signature);
          formData.append("tags", signData.tags);
          formData.append("context", signData.context);
        } else {
          formData.append("video", videoFile);
          formData.append("title", title);
          formData.append("owner_name", ownerName);
          formData.append("upload_date", uploadDate);
          formData.append("category", category);

          const customThumb = $("customThumbFile").files[0];
          if (customThumb) {
            formData.append("thumbnail", customThumb, customThumb.name);
          } else if (state.generatedThumbBlob) {
            formData.append("thumbnail", state.generatedThumbBlob, "auto_thumb.jpg");
          }
        }

        await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", uploadUrl);
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable) {
              progressBar.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`;
            }
          };
          xhr.onload = () => {
            let data = {};
            try { data = JSON.parse(xhr.responseText); } catch {}
            if (xhr.status >= 200 && xhr.status < 300) resolve(data);
            else reject(new Error(data.error?.message || data.error || `Upload failed (${xhr.status})`));
          };
          xhr.onerror = () => reject(new Error("Network error while uploading."));
          xhr.send(formData);
        });
      }

      closeModal("uploadModal");
      $("uploadForm").reset();
      $("thumbPreviewImg").classList.add("hidden");
      $("thumbPlaceholder").classList.remove("hidden");
      state.generatedThumbBlob = null;
      showToast("Video uploaded successfully!");
      fetchVideos();
    } catch (err) {
      errEl.textContent = err.message || "Upload failed.";
      errEl.classList.remove("hidden");
    } finally {
      $("submitUploadBtn").disabled = false;
      progressWrap.classList.add("hidden");
    }
  });

  // Search & Category filtering
  let searchTimer = null;
  $("searchInput").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = $("searchInput").value.trim();
      fetchVideos();
    }, 250);
  });

  $("searchBtn").addEventListener("click", () => {
    state.search = $("searchInput").value.trim();
    fetchVideos();
  });

  function setCategory(cat) {
    state.category = cat;
    document.querySelectorAll(".chip, .side-link").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-category") === cat);
    });
    const nextPath = cat && cat !== "All" ? `/${cat.toLowerCase()}` : "/";
    window.history.replaceState({}, "", nextPath);
    fetchVideos();
  }

  document.querySelectorAll(".chip, .side-link").forEach((el) => {
    el.addEventListener("click", () => setCategory(el.getAttribute("data-category")));
  });

  async function fetchVideos() {
    if (state.mode === "browser") {
      const all = await idbGetAll();
      const q = state.search.toLowerCase();
      state.videos = all
        .filter((v) => (state.category === "All" || v.category === state.category))
        .filter((v) => !q || v.title.toLowerCase().includes(q) || v.owner_name.toLowerCase().includes(q))
        .map((v) => ({
          id: v.id,
          title: v.title,
          owner_name: v.owner_name,
          upload_date: v.upload_date,
          category: v.category,
          stream_url: URL.createObjectURL(v.video_blob),
          thumbnail_url: v.thumb_blob ? URL.createObjectURL(v.thumb_blob) : null,
          views: v.views || 0,
        }));
      renderVideos();
      return;
    }

    const params = new URLSearchParams();
    if (state.search) params.set("q", state.search);
    if (state.category && state.category !== "All") params.set("category", state.category);

    const res = await fetch(`/api/videos?${params.toString()}`);
    const data = await res.json();
    state.videos = data.videos || [];
    renderVideos();
    openSharedVideoFromUrl();
  }

  function openSharedVideoFromUrl() {
    const vidParam = new URLSearchParams(window.location.search).get("v");
    if (!vidParam || state.activeVideo) return;
    const match = state.videos.find((x) => String(x.id) === String(vidParam));
    if (match) openPlayer(match);
  }

  function renderVideos() {
    const grid = $("videoGrid");
    const banner = $("statusBanner");

    if (!state.videos.length) {
      grid.innerHTML = "";
      banner.textContent = "No videos found. Click '+ Upload Video' to publish the first one!";
      banner.classList.remove("hidden");
      return;
    }

    banner.classList.add("hidden");
    updateAdminPanel();
    const sortBy = $("sortSelect") ? $("sortSelect").value : "newest";
    const sorted = [...state.videos].sort((a, b) => {
      if (sortBy === "oldest") return String(a.upload_date).localeCompare(String(b.upload_date));
      if (sortBy === "az") return String(a.title).localeCompare(String(b.title));
      return String(b.upload_date).localeCompare(String(a.upload_date));
    });
    grid.innerHTML = sorted
      .map((v) => {
        const initial = (v.owner_name || "U").charAt(0).toUpperCase();
        const thumbHtml = v.thumbnail_url
          ? `<img src="${v.thumbnail_url}" alt="${escapeHtml(v.title)}" loading="lazy" />`
          : `<div class="thumb-fallback">▶</div>`;
        const viewsText = state.mode === "local" ? `${v.views} views • ` : "";
        const adminDelBtn = state.isAdmin
          ? `<button class="card-admin-del" data-del-id="${escapeHtml(String(v.id))}" title="Delete">🗑 Delete</button>`
          : "";

        return `
          <article class="video-card" data-id="${escapeHtml(String(v.id))}">
            <div class="thumb-wrap">
              ${adminDelBtn}
              ${thumbHtml}
              <span class="cat-badge">${escapeHtml(v.category)}</span>
            </div>
            <div class="card-body">
              <div class="avatar">${escapeHtml(initial)}</div>
              <div class="card-meta">
                <h3 class="card-title">${escapeHtml(v.title)}</h3>
                <div class="card-sub">${escapeHtml(v.owner_name)}</div>
                <div class="card-sub">${viewsText}${escapeHtml(v.upload_date)}</div>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll(".card-admin-del").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute("data-del-id");
        const video = state.videos.find((x) => String(x.id) === String(id));
        if (!video || !confirm(`Delete "${video.title}" permanently?`)) return;
        state.activeVideo = video;
        $("playerDeleteBtn").click();
      });
    });

    grid.querySelectorAll(".video-card").forEach((card) => {
      card.addEventListener("click", () => {
        const id = card.getAttribute("data-id");
        const video = state.videos.find((x) => String(x.id) === String(id));
        if (video) openPlayer(video);
      });
    });
  }

  async function openPlayer(video) {
    state.activeVideo = video;
    $("playerTitle").textContent = video.title;
    $("playerOwner").textContent = `By ${video.owner_name}`;
    $("playerDate").textContent = `Uploaded: ${video.upload_date}`;
    $("playerCategory").textContent = video.category;
    $("playerViews").textContent = state.mode === "local" ? `${video.views + 1} views` : "";

    const player = $("videoPlayer");
    const photoViewer = $("photoViewer");
    const audioPlayer = $("audioPlayer");
    const controlsBar = $("playerControlsBar");
    const qualityWrap = $("qualityControlWrap");
    const isAudio =
      video.media_type === "music" ||
      /\.(mp3|wav|ogg|m4a)(\?|$)/i.test(video.stream_url || "");

    $("playbackSpeedSelect").value = "1";
    $("videoQualitySelect").value = "auto";
    $("playerDownloadBtn").href = video.stream_url || "#";
    $("playerLikeCount").textContent = localStorage.getItem(`bloodline_likes_${video.id}`) || "0";
    $("playerPipBtn").classList.toggle(
      "hidden",
      video.media_type === "image" || video.media_type === "photo" || isAudio
    );
    $("playerEditBtn").classList.toggle("hidden", !state.isAdmin);
    $("playerDeleteBtn").classList.toggle("hidden", !state.isAdmin);

    if (video.media_type === "image" || video.media_type === "photo") {
      player.classList.add("hidden");
      player.pause();
      audioPlayer.classList.add("hidden");
      audioPlayer.pause();
      controlsBar.classList.add("hidden");
      photoViewer.src = video.stream_url;
      photoViewer.classList.remove("hidden");
    } else if (isAudio) {
      player.classList.add("hidden");
      player.pause();
      photoViewer.classList.add("hidden");
      controlsBar.classList.remove("hidden");
      qualityWrap.classList.add("hidden");
      audioPlayer.src = video.stream_url;
      audioPlayer.playbackRate = 1;
      audioPlayer.classList.remove("hidden");
      audioPlayer.play().catch(() => {});
    } else {
      photoViewer.classList.add("hidden");
      audioPlayer.classList.add("hidden");
      audioPlayer.pause();
      controlsBar.classList.remove("hidden");
      qualityWrap.classList.toggle("hidden", !(video.stream_url || "").includes("res.cloudinary.com"));
      player.classList.remove("hidden");
      player.src = video.stream_url;
      player.playbackRate = 1;
      player.play().catch(() => {});
    }
    renderComments(video.id);
    openModal("playerModal");

    if (state.mode === "local") {
      fetch(`/api/videos/${video.id}/view`, { method: "POST" }).catch(() => {});
    }
  }

  $("playbackSpeedSelect").addEventListener("change", (e) => {
    const rate = parseFloat(e.target.value) || 1;
    $("videoPlayer").playbackRate = rate;
    $("audioPlayer").playbackRate = rate;
  });

  $("videoQualitySelect").addEventListener("change", (e) => {
    if (!state.activeVideo) return;
    const baseUrl = state.activeVideo.stream_url || "";
    if (!baseUrl.includes("res.cloudinary.com")) return;
    const q = e.target.value;
    const nextUrl =
      q === "auto"
        ? baseUrl
        : baseUrl.replace("/video/upload/", `/video/upload/h_${q},q_auto/`);
    const player = $("videoPlayer");
    const t = player.currentTime || 0;
    const wasPlaying = !player.paused;
    player.src = nextUrl;
    player.playbackRate = parseFloat($("playbackSpeedSelect").value) || 1;
    player.addEventListener(
      "loadedmetadata",
      () => {
        player.currentTime = t;
        if (wasPlaying) player.play().catch(() => {});
      },
      { once: true }
    );
  });

  $("playerLikeBtn").addEventListener("click", () => {
    if (!state.activeVideo) return;
    const key = `bloodline_likes_${state.activeVideo.id}`;
    const count = parseInt(localStorage.getItem(key) || "0", 10) + 1;
    localStorage.setItem(key, String(count));
    $("playerLikeCount").textContent = String(count);
    showToast("Liked! ❤️");
  });

  $("playerPipBtn").addEventListener("click", async () => {
    const player = $("videoPlayer");
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (player.requestPictureInPicture) {
        await player.requestPictureInPicture();
      }
    } catch {
      showToast("Mini Player not supported in this browser");
    }
  });

  $("playerShareBtn").addEventListener("click", async () => {
    if (!state.activeVideo) return;
    const shareUrl = `${window.location.origin}/?v=${encodeURIComponent(state.activeVideo.id)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast("Share link copied!");
    } catch {
      prompt("Copy this shareable video link:", shareUrl);
    }
  });

  $("playerEditBtn").addEventListener("click", async () => {
    if (!state.activeVideo || !state.isAdmin) return;
    const newTitle = prompt("Edit Title:", state.activeVideo.title);
    if (newTitle === null || !newTitle.trim()) return;
    const newDate = prompt("Edit Upload Date (YYYY-MM-DD):", state.activeVideo.upload_date);
    if (newDate === null || !newDate.trim()) return;

    if (state.mode === "vercel") {
      const resourceType =
        state.activeVideo.media_type === "image" || state.activeVideo.media_type === "photo"
          ? "image"
          : "video";
      const res = await fetch("/api/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: state.activeVideo.id,
          resource_type: resourceType,
          title: newTitle.trim(),
          owner_name: state.activeVideo.owner_name,
          upload_date: newDate.trim(),
          category: state.activeVideo.category,
        }),
      });
      if (!res.ok) {
        showToast("Failed to update post");
        return;
      }
    }
    state.activeVideo.title = newTitle.trim();
    state.activeVideo.upload_date = newDate.trim();
    $("playerTitle").textContent = state.activeVideo.title;
    $("playerDate").textContent = `Uploaded: ${state.activeVideo.upload_date}`;
    showToast("Post updated!");
    fetchVideos();
  });

  $("playerDeleteBtn").addEventListener("click", async () => {
    if (!state.activeVideo) return;
    if (!confirm(`Delete "${state.activeVideo.title}" permanently?`)) return;

    if (state.mode === "browser") {
      await idbDelete(state.activeVideo.id);
      closeModal("playerModal");
      showToast("Deleted!");
      fetchVideos();
      return;
    }

    let res;
    if (state.mode === "vercel") {
      const resourceType =
        state.activeVideo.media_type === "image" || state.activeVideo.media_type === "photo"
          ? "image"
          : "video";
      res = await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: state.activeVideo.id, resource_type: resourceType }),
      });
    } else {
      res = await fetch(`/api/videos/${state.activeVideo.id}`, { method: "DELETE" });
    }

    if (res.ok) {
      closeModal("playerModal");
      showToast("Deleted!");
      fetchVideos();
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.error || "Failed to delete");
    }
  });

  function getComments(videoId) {
    try {
      return JSON.parse(localStorage.getItem(`bloodline_comments_${videoId}`) || "[]");
    } catch {
      return [];
    }
  }

  function renderComments(videoId) {
    const list = $("commentsList");
    const items = getComments(videoId);
    if (!items.length) {
      list.innerHTML = `<div style="color:var(--text-muted);font-size:0.86rem;">No comments yet. Be the first!</div>`;
      return;
    }
    list.innerHTML = items
      .map(
        (c) => `
        <div class="comment-item">
          <div class="comment-head">
            <strong>${escapeHtml(c.name)}</strong>
            <span>${escapeHtml(c.date)}</span>
          </div>
          <div class="comment-body">${escapeHtml(c.text)}</div>
        </div>
      `
      )
      .join("");
  }

  $("commentForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.activeVideo) return;
    const name = $("commentName").value.trim();
    const text = $("commentText").value.trim();
    if (!name || !text) return;
    const items = getComments(state.activeVideo.id);
    items.unshift({ name, text, date: new Date().toLocaleDateString() });
    localStorage.setItem(`bloodline_comments_${state.activeVideo.id}`, JSON.stringify(items));
    $("commentText").value = "";
    renderComments(state.activeVideo.id);
    showToast("Comment posted!");
  });

  $("sortSelect").addEventListener("change", renderVideos);

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateAdminPanel() {
    const panel = $("adminPanel");
    if (!panel) return;
    panel.classList.toggle("hidden", !state.isAdmin);
    if (state.isAdmin) {
      const vids = state.videos.filter((v) => v.media_type !== "image" && v.media_type !== "photo").length;
      const imgs = state.videos.length - vids;
      $("adminStatsText").textContent = `Total: ${state.videos.length} (${vids} Videos/Music, ${imgs} Photos)`;
    }
  }

  $("adminRefreshBtn").addEventListener("click", () => {
    fetchVideos();
    showToast("Feed refreshed!");
  });

  function updateAdminBtn() {
    $("adminAccessBtn").textContent = state.isAdmin ? "🔓 Admin On" : "🔐 Admin";
    updateAdminPanel();
    renderVideos();
  }
  updateAdminBtn();

  $("adminAccessBtn").addEventListener("click", async () => {
    if (state.isAdmin) {
      state.isAdmin = false;
      sessionStorage.removeItem("bloodline_admin");
      updateAdminBtn();
      showToast("Admin mode turned off");
      return;
    }
    const pwd = prompt("Enter Admin Password:");
    if (!pwd) return;
    try {
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pwd }),
      });
      if (res.ok || (res.status === 404 && pwd === "Admin@123456")) {
        state.isAdmin = true;
        sessionStorage.setItem("bloodline_admin", "1");
        updateAdminBtn();
        showToast("Admin Access Unlocked!");
      } else {
        showToast("Wrong Admin Password!");
      }
    } catch {
      if (pwd === "Admin@123456") {
        state.isAdmin = true;
        sessionStorage.setItem("bloodline_admin", "1");
        updateAdminBtn();
        showToast("Admin Access Unlocked!");
      } else {
        showToast("Wrong Admin Password!");
      }
    }
  });

  // Non-stop blood flow background
  setInterval(() => {
    const rain = document.createElement("span");
    rain.className = "blood-rain";
    rain.style.left = `${Math.random() * 100}vw`;
    const dur = 2.2 + Math.random() * 2.5;
    rain.style.animationDuration = `${dur}s`;
    document.body.appendChild(rain);
    setTimeout(() => rain.remove(), dur * 1000);
  }, 180);

  document.addEventListener("click", (e) => {
    for (let i = 0; i < 7; i++) {
      const drop = document.createElement("span");
      drop.className = "blood-drop";
      const dx = (Math.random() - 0.5) * 60;
      const dy = 25 + Math.random() * 65;
      drop.style.left = `${e.clientX}px`;
      drop.style.top = `${e.clientY}px`;
      drop.style.setProperty("--dx", `${dx}px`);
      drop.style.setProperty("--dy", `${dy}px`);
      document.body.appendChild(drop);
      setTimeout(() => drop.remove(), 750);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      ["playerModal", "uploadModal"].forEach((id) => {
        if (!$(id).classList.contains("hidden")) closeModal(id);
      });
    }
  });

  // Init: restore category tab from URL path (/tech) or query (?category=Tech)
  const pathSlug = window.location.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  const slugMap = {
    tech: "Tech",
    gaming: "Gaming",
    music: "Music",
    education: "Education",
    vlog: "Vlog",
    entertainment: "Entertainment",
    other: "Other",
  };
  const initialCat = slugMap[pathSlug] || new URLSearchParams(window.location.search).get("category");
  if (initialCat) {
    state.category = initialCat;
    document.querySelectorAll(".chip, .side-link").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-category") === initialCat);
    });
  }

  fetch("/api/health")
    .then((r) => r.json())
    .then((d) => {
      if (d.mode === "vercel") {
        state.mode = d.cloudinary_configured ? "vercel" : "browser";
      } else if (d.mode === "local") {
        state.mode = "local";
      }
      if (d.max_video_mb) $("maxSizeLabel").textContent = d.max_video_mb;
    })
    .catch(() => {
      state.mode = "browser";
    })
    .finally(fetchVideos);
})();
